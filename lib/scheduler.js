import { setTimeout as delay } from 'node:timers/promises';
import { claimMonitors, getRun, saveExecution } from './db.js';
import { runTransaction } from './runner.js';
import { createDispatcher } from './alerts.js';

export function createScheduler(db, {
  now = Date.now, tickMs = 250, staleMs = 60000, concurrency = 5,
  webhookTimeoutMs, webhookBackoffMs, retries = 2, backoffMs = 250, sleep = delay, allowPrivateNetwork = false
} = {}) {
  const alerts = createDispatcher(db, { now, allowPrivateNetwork, webhookTimeoutMs, webhookBackoffMs });
  const pending = new Set();
  let timer;
  let stopping = false;
  const renew = db.prepare('UPDATE monitors SET locked_at = ? WHERE id = ? AND lock_token = ?');

  async function execute(monitor) {
    const startedAt = monitor.locked_at;
    const heartbeat = setInterval(() => {
      try {
        renew.run(now(), monitor.id, monitor.lock_token);
      } catch {
        console.error('Could not renew monitor lease', monitor.id);
      }
    }, Math.max(1, Math.floor(staleMs / 3)));
    try {
      const { steps } = JSON.parse(monitor.config_json);
      // A retry replays the workflow. Never duplicate a write after an ambiguous timeout.
      const safe = steps.every(step => ['GET', 'HEAD', 'OPTIONS'].includes(step.method ?? 'GET'));
      let result;
      for (let attempt = 0; ; attempt++) {
        result = await runTransaction(steps, { allowPrivateNetwork });
        if (!safe || !result.retryable || attempt >= retries) break;
        await sleep(Math.min(5000, backoffMs * 2 ** attempt));
      }
      const saved = saveExecution(db, monitor, result, startedAt, now());
      const run = getRun(db, monitor.active_run_id);
      if (saved) alerts.kick();
      return run;
    } finally {
      clearInterval(heartbeat);
    }
  }

  function launch(row) {
    const job = execute(row).finally(() => pending.delete(job));
    pending.add(job);
    return job;
  }

  function tick() {
    if (stopping || pending.size >= concurrency) return Promise.resolve([]);
    const rows = claimMonitors(db, { now: now(), staleMs, limit: concurrency - pending.size });
    return Promise.all(rows.map(launch));
  }

  function run(id, runId, workspaceId) {
    if (stopping) return null;
    const [row] = claimMonitors(db, { now: now(), staleMs, id, runId, workspaceId });
    return row ? launch(row) : null;
  }

  function start() {
    if (timer || stopping) return;
    let lastSweep;
    const poll = async () => {
      if (lastSweep == null || now() - lastSweep >= 10000) {
        alerts.kick();
        lastSweep = now();
      }
      try {
        await tick();
      } catch {
        console.error('Scheduled execution failed');
      }
    };
    timer = setInterval(poll, tickMs);
    return poll(); // Includes expired leases on the first pass.
  }

  async function stop() {
    stopping = true;
    clearInterval(timer);
    await Promise.allSettled([...pending]);
    await alerts.drain();
  }

  return { tick, run, start, stop, alerts };
}
