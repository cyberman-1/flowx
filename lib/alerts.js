import { createHmac, createDecipheriv, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { transaction } from './db.js';
import { inMaintenance } from './incidents.js';
import { profileEndpoint } from './network.js';
import { ProbeError, encryptionKey } from './security.js';

// Preserve the original per-check API separately from threshold-based incidents.
export function checkIncidentStatus(monitor, run) {
  return { previousStatus: monitor.status, currentStatus: run.status, statusChanged: monitor.status !== run.status };
}

function format(type, payload) {
  if (type === 'webhook') return payload;
  const { event, monitor, incident, timestamp } = payload;
  const details = event === 'TLS_EXPIRING'
    ? 'Certificate expires in ' + monitor.tls_days_remaining + ' days'
    : incident?.failure_reason ?? 'Test notification';
  const text = [event.replaceAll('_', ' '), monitor.name, monitor.status, details, timestamp]
    .join(' | ').replaceAll('@', '@\u200b').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return type === 'slack' ? { text, mrkdwn: false } : { content: text, allowed_mentions: { parse: [] } };
}

async function send(channel, payload, options) {
  const body = JSON.stringify(format(channel.type, payload));
  const headers = { 'content-type': 'application/json' };
  if (channel.type === 'webhook' && channel.secret) {
    try {
      if (!channel.secret.startsWith('v1.')) throw new Error();
      const data = Buffer.from(channel.secret.slice(3), 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), data.subarray(0, 12));
      decipher.setAAD(Buffer.from(channel.workspace_id + '/' + channel.id));
      decipher.setAuthTag(data.subarray(12, 28));
      const key = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
      headers['X-FlowX-Signature'] = 'sha256=' + createHmac('sha256', key).update(body).digest('hex');
      key.fill(0);
    } catch {
      return { status: 'FAILED', httpStatus: null, error: 'Unable to sign webhook' };
    }
  }
  try {
    const { statusCode } = await profileEndpoint(channel.url, {
      ...options, method: 'POST', body, headers, rejectRedirects: true
    });
    const ok = statusCode >= 200 && statusCode < 300;
    return { status: ok ? 'SENT' : 'FAILED', httpStatus: statusCode,
      error: ok ? null : 'Webhook returned HTTP ' + statusCode,
      retry: [408, 429].includes(statusCode) || statusCode >= 500 };
  } catch (error) {
    const timeout = error.code === 'ETIMEDOUT';
    return { status: 'FAILED', httpStatus: null, error: timeout ? 'Webhook deadline exceeded' : 'Webhook request failed',
      retry: timeout || !(error instanceof ProbeError) };
  }
}

export function createDispatcher(db, {
  now = Date.now, allowPrivateNetwork = false, webhookTimeoutMs = 5000, webhookBackoffMs = 250
} = {}) {
  const options = { allowPrivateNetwork, timeoutMs: webhookTimeoutMs };
  const pending = new Set();
  // One active worker per channel preserves opening/recovery order across processes.
  const claim = db.prepare(`UPDATE alert_outbox SET locked_until = ?, lock_token = ?
    WHERE id = (SELECT q.id FROM alert_outbox q
      WHERE (q.locked_until IS NULL OR q.locked_until <= ?)
      AND NOT EXISTS (SELECT 1 FROM alert_outbox prior WHERE prior.channel_id = q.channel_id AND prior.id < q.id)
      ORDER BY q.id LIMIT 1) RETURNING *`);
  const channelById = db.prepare('SELECT * FROM alert_channels WHERE id = ? AND workspace_id=(SELECT workspace_id FROM monitors WHERE id=?)');
  const record = db.prepare(`INSERT INTO alert_deliveries
    (id,incident_id,monitor_id,channel_id,event_type,status,http_status,error_message,attempted_at)
    VALUES (?,?,?,?,?,?,?,?,?)`);

  async function deliver(job) {
    const payload = JSON.parse(job.payload_json);
    for (let attempt = job.attempts; attempt < 3; attempt++) {
      const channel = channelById.get(job.channel_id, job.monitor_id);
      if (!channel) return;
      const at = now();
      const suppressed = !channel.enabled || inMaintenance(db, job.monitor_id, at);
      const result = suppressed ? { status: 'SUPPRESSED', httpStatus: null, error: null }
        : await send(channel, payload, options);
      const retry = result.retry && attempt < 2;
      const owned = transaction(db, () => {
        const update = retry
          ? 'UPDATE alert_outbox SET attempts = attempts + 1'
          : 'DELETE FROM alert_outbox';
        const changed = db.prepare(update + ' WHERE id = ? AND lock_token = ?').run(job.id, job.lock_token);
        if (!changed.changes) return false;
        record.run(randomUUID(), job.incident_id, job.monitor_id, job.channel_id, job.event_type,
          result.status, result.httpStatus, result.error, at);
        return true;
      });
      if (!owned || !retry) return;
      await wait(webhookBackoffMs * 2 ** attempt);
    }
  }

  function kick() {
    try {
      while (pending.size < 4) {
        const at = now();
        const job = claim.get(at + 3 * (webhookTimeoutMs + webhookBackoffMs) + 10000, randomUUID(), at);
        if (!job) break;
        const task = Promise.resolve().then(() => deliver(job))
          .catch(() => console.error('Alert delivery interrupted'))
          .finally(() => { pending.delete(task); kick(); });
        pending.add(task);
      }
    } catch {
      console.error('Alert queue unavailable');
    }
  }

  async function drain() {
    kick();
    while (pending.size) await Promise.all([...pending]);
  }

  async function test(channel) {
    const { status, httpStatus, error } = await send(channel, {
      event: 'TEST', incident: null, timestamp: new Date(now()).toISOString(),
      monitor: { name: 'FlowX', status: 'TEST' }
    }, options);
    return { status, httpStatus, error };
  }
  return { kick, drain, test };
}
