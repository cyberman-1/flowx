import express from 'express';
import http from 'node:http';
import { registerAuth, requireSession } from './lib/auth.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { externalRunId } from './lib/incidents.js';
import { assertionsFor } from './lib/assertions.js';
import { diagnostics, publicHistory, recentStatuses, scopedKey, openDatabase, createMonitor, getMonitor, history } from './lib/db.js';
import { registerManagement, timestamp } from './lib/management.js';
import { compareRuns, detectRegression, calculateAnalytics, fleetAnalytics, fleetStatus, freshness, latencyTrend } from './lib/analytics.js';
import { checkIncidentStatus } from './lib/alerts.js';
import { createScheduler } from './lib/scheduler.js';
import { httpSecurity, parseTarget, requestHeaders } from './lib/security.js';

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const validStatus = value => Number.isInteger(value) && value >= 100 && value <= 599;
function normalizeMonitor(input) {
  const { name, intervalSeconds = 30, isPaused = false, steps = [input] } = input;
  const isPublic = input.is_public ?? input.isPublic ?? false;
  if (![true,false,0,1].includes(isPublic)) throw new Error('Invalid visibility');
  const failureThreshold = input.failure_threshold ?? input.failureThreshold ?? 1;
  if (!Number.isSafeInteger(failureThreshold) || failureThreshold < 1 || typeof name !== 'string' || !name.trim() || name.length > 200 ||
      !Number.isSafeInteger(intervalSeconds) || intervalSeconds < 1 || intervalSeconds > 31536000 ||
      typeof isPaused !== 'boolean' || !Array.isArray(steps) || !steps.length || steps.length > 20) {
    throw new Error('Invalid monitor');
  }
  return { name: name.trim(), is_public: Boolean(isPublic), failure_threshold: failureThreshold, intervalSeconds, isPaused, steps: steps.map((step, index) => {
    const stepName = steps[0] === input ? 'Step 1' : (step.name ?? 'Step ' + (index + 1));
    if (typeof stepName !== 'string' || !stepName.trim() || stepName.length > 200) throw new Error('Invalid step name');
    assertionsFor(step);
    const { url, headers = {}, body, extract = {}, assertions = {}, expectedStatus = 200,
      timeoutMs = 10000, maxTotalMs = 5000 } = step;
    const method = (step.method ?? 'GET').toUpperCase();
    if (typeof url !== 'string' || !['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(method) ||
        !object(headers) || !Object.values(headers).every(v => typeof v === 'string') ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000 ||
        !Number.isFinite(maxTotalMs) || maxTotalMs <= 0 || !validStatus(expectedStatus) ||
        !object(extract) || !Object.entries(extract).every(([name, v]) => name.trim() &&
          (typeof v === 'string' ? v.trim() : object(v) && typeof v.path === 'string' && v.path.trim() &&
            [v.required, v.secret].every(flag => flag === undefined || typeof flag === 'boolean')))) {
      throw new Error('Invalid step');
    }
    for (const [key, value] of Object.entries(headers)) {
      http.validateHeaderName(key);
      http.validateHeaderValue(key, value);
    }
    parseTarget(url);
    return { name: stepName.trim(), url, method, headers: requestHeaders(headers), body, extract, assertions,
      expectedStatus, timeoutMs, maxTotalMs };
  }) };
}

// The editor can replace stored inputs without disclosing literal credentials.
// Keep placeholders bound to the original step even when cards are reordered.
const hidden = '[redacted]';
function editableStep(step, sourceIndex) {
  const headers = Object.fromEntries(Object.keys(step.headers ?? {}).map(key => [key, hidden]));
  const url = step.url.replace(/[?#].*$/, '?' + hidden);
  return { sourceIndex, name: step.name ?? 'Step ' + (sourceIndex + 1), method: step.method ?? 'GET',
    url, headers, body: step.body == null ? undefined : hidden, timeoutMs: step.timeoutMs,
    extract: step.extract ?? {}, assertions: assertionsFor(step) };
}

function restoreStep(step, stored) {
  if (!Number.isInteger(step.sourceIndex)) return step;
  const original = stored[step.sourceIndex];
  if (!original) throw new Error('Invalid source step');
  if (step.url === editableStep(original, step.sourceIndex).url) step.url = original.url;
  if (step.url.includes('?' + hidden)) throw new Error('Replace the stored query');
  const retained = step.body === hidden || Object.values(step.headers ?? {}).includes(hidden);
  if (retained && parseTarget(step.url).origin !== parseTarget(original.url).origin) {
    throw new Error('Replace masked inputs before changing origin');
  }
  if (step.body === hidden) step.body = original.body;
  for (const [key, value] of Object.entries(step.headers ?? {})) {
    if (value === hidden && Object.hasOwn(original.headers ?? {}, key)) step.headers[key] = original.headers[key];
  }
  return step;
}

function publicRun(row) {
  return {
    id: externalRunId(row.run_id), run_id: externalRunId(row.run_id), timestamp: new Date(row.started_at).toISOString(),
    status: row.status, success: row.status === 'UP', httpStatus: row.http_status,
    tls_days_remaining: row.tls_days_remaining, tls_valid_to: row.tls_valid_to,
    error: row.error_message, totalMs: row.total_ms, steps: JSON.parse(row.step_results_json)
  };
}

export function createFlowX({ path, now = Date.now, ...options } = {}) {
  const db = openDatabase(path);
  const scheduler = createScheduler(db, { now, ...options });
  const app = express();
  const server = http.createServer(app);
  app.disable('x-powered-by');
  app.use(httpSecurity);
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use(express.json());
  const assets = fileURLToPath(new URL('./frontend/dist/', import.meta.url));
  const staticOptions = { index: false, redirect: false, dotfiles: 'deny' };
  const page = (req, res, next) => {
    if (!req.accepts('html')) return next();
    res.sendFile('index.html', { root: assets });
  };
  // Only the known navigation paths receive an HTML document.
  app.get(['/', '/signin', '/register', '/sample', /^\/status\/[a-z0-9-]+\/?$/], page);
  app.use('/assets/fonts', express.static(assets + 'fonts', staticOptions));
  const serveStatic = express.static(assets, staticOptions);
  app.use((req, res, next) => {
    if (/^\/api(?:\/|$)/i.test(req.path)) return next();
    return serveStatic(req, res, next);
  });

  app.get('/api/public/status/:slug', (req, res) => {
    const workspace = db.prepare('SELECT id,name,slug FROM workspaces WHERE slug=?').get(req.params.slug);
    if (!workspace) return res.status(404).json({ error: 'Status page not found.' });
    const end = now();
    const displayName = name => name.replace(/(?:https?:\/\/|www\.)\S+/gi, '[redacted]');
    const monitors = db.prepare(`SELECT id,name,status,workspace_id,is_paused,created_at,interval_seconds,
      (SELECT finished_at FROM execution_runs WHERE monitor_id=m.id ORDER BY started_at DESC,rowid DESC LIMIT 1) AS checked
      FROM monitors m WHERE workspace_id=? AND is_public=1 ORDER BY name`).all(workspace.id)
      .map(row => {
        const { current, references } = diagnostics(db, row, { to: end });
        const { count, successes } = db.prepare(`SELECT count(*) AS count,sum(r.status='UP') AS successes
          FROM execution_runs r JOIN monitors m ON m.id=r.monitor_id
          WHERE m.workspace_id=? AND m.id=? AND m.is_public=1 AND r.started_at BETWEEN ? AND ?`)
          .get(workspace.id, row.id, end - 86400000, end);
        return { id: row.id, name: displayName(row.name), status: row.status, isPaused: Boolean(row.is_paused),
          ...(req.query.history === '30d' ? {dailyHistory:publicHistory(db, row, end)} : {}),
          uptimePercent: count ? Number((100 * successes / count).toFixed(2)) : null,
          recentRuns: recentStatuses(db, row, end), regression: { detected: detectRegression(current, references).detected },
          ...freshness(row, row.checked, end) };
      });
    const incidents = db.prepare(`SELECT m.name AS service,i.status,i.opened_at,i.resolved_at FROM incidents i
      JOIN monitors m ON m.id=i.monitor_id WHERE m.workspace_id=? AND m.is_public=1
      ORDER BY COALESCE(i.resolved_at,i.opened_at) DESC LIMIT 20`).all(workspace.id);
    const lastUpdatedAt = monitors.reduce((last, m) => m.lastCheckedAt != null && (last == null || m.lastCheckedAt > last)
      ? m.lastCheckedAt : last, null);
    for (const incident of incidents) incident.service = displayName(incident.service);
    res.json({ name: displayName(workspace.name), slug: workspace.slug, status: fleetStatus(monitors), lastUpdatedAt, monitors, incidents });
  });

  registerAuth(app, db, now);
  app.get(['/console', '/console/monitors/:id'], (req, res, next) => {
    if (req.params.id?.includes('.')) return next();
    res.set('Cache-Control', 'no-store');
    if (!req.identity) return res.redirect('/signin');
    if (req.params.id && !getMonitor(db, req.params.id, req.workspaceId)) return res.sendStatus(404);
    page(req, res, next);
  });
  // Authenticate each registered private route. An unknown API path is a
  // genuine 404 even before sign-in, and never falls through to the SPA.
  const privateApi = {
    get: (path, handler) => app.get(path, requireSession, handler),
    post: (path, handler) => app.post(path, requireSession, handler),
    route: path => app.route(path).all(requireSession)
  };
  registerManagement(privateApi, db, scheduler.alerts, { now, allowPrivateNetwork: options.allowPrivateNetwork });

  function selection(req, defaultStart) {
    const { windowStart, windowEnd, from = windowStart, to = windowEnd, range } = req.query;
    const end = to == null ? now() : timestamp(to);
    if (range != null) {
      const days = { '24h': 1, '7d': 7, '30d': 30 };
      if (typeof range !== 'string' || !Object.hasOwn(days, range) || from != null) {
        throw Object.assign(new Error('Invalid range'), { status: 400 });
      }
      return { from: end - days[range] * 86400000, to: end };
    }
    const start = from == null ? Math.min(defaultStart, end) : timestamp(from);
    if (start > end) throw Object.assign(new Error('Invalid window'), { status: 400 });
    return { from: start, to: end };
  }

  function report(row, window = { from: row.created_at, to: now() }) {
    const runs = history(db, row, window, { metricsOnly: true });
    const last = db.prepare(`SELECT r.finished_at,r.tls_days_remaining,r.tls_valid_to FROM execution_runs r
      JOIN monitors m ON m.id=r.monitor_id WHERE r.monitor_id=? AND m.workspace_id=?
      ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1`).get(row.id, row.workspace_id);
    const current = freshness(row, last?.finished_at ?? null, now());
    const snapshot = diagnostics(db, row, { to: window.to });
    const analytics = { ...calculateAnalytics(runs, window), ...current,
      latestMs: runs[0]?.total_ms ?? null, regression: detectRegression(snapshot.current, snapshot.references) };
    return { runs, analytics, current, last };
  }

  function summary(row, window, snapshot = report(row, window)) {
    const url = new URL(row.url);
    const { analytics, current, last } = snapshot;
    return {
      id: row.id, name: row.name, is_public: Boolean(row.is_public), stepCount: JSON.parse(row.config_json).steps.length, targetUrl: url.origin + url.pathname, method: row.method,
      intervalSeconds: row.interval_seconds, isPaused: Boolean(row.is_paused),
      failure_threshold: row.failure_threshold, consecutive_failures: row.consecutive_failures,
      tls_days_remaining: last?.tls_days_remaining ?? null, tls_valid_to: last?.tls_valid_to ?? null,
      status: row.status, lastStatus: row.status, nextDueAt: row.next_due_at,
      regression: analytics.regression, recentRuns: recentStatuses(db, row, analytics.window.to),
      createdAt: new Date(row.created_at).toISOString(), analytics, ...current
    };
  }

  const rows = req => db.prepare('SELECT * FROM monitors WHERE workspace_id=? ORDER BY created_at').all(req.workspaceId);
  privateApi.get('/api/monitors', (req, res) => {
    if (req.query.fields === 'names') {
      return res.json(db.prepare('SELECT id,name FROM monitors WHERE workspace_id=? ORDER BY name').all(req.workspaceId));
    }
    const all = rows(req);
    const window = selection(req, all[0]?.created_at ?? now());
    const monitors = all.map(row => summary(row, {
      ...window, from: req.query.range == null && req.query.from == null && req.query.windowStart == null
        ? Math.min(row.created_at, window.to) : window.from
    }));
    if (req.query.summary !== 'true') return res.json(monitors);
    const runs = db.prepare(`SELECT status, total_ms FROM execution_runs
      WHERE monitor_id IN (SELECT id FROM monitors WHERE workspace_id=?) AND started_at BETWEEN ? AND ?`).all(req.workspaceId, window.from, window.to);
    res.json({ monitors, status: fleetStatus(monitors), ...fleetAnalytics(runs, window) });
  });

  privateApi.post('/api/monitors', async (req, res) => {
    let config;
    try {
      config = normalizeMonitor(req.body);
    } catch {
      return res.status(400).json({ error: 'Invalid monitor configuration' });
    }
    const row = createMonitor(db, { ...config, workspaceId: req.workspaceId }, now());
    if (!config.isPaused) await scheduler.run(row.id, undefined, req.workspaceId);
    res.status(201).json(summary(getMonitor(db, row.id, req.workspaceId)));
  });

  privateApi.get('/api/monitors/:id', (req, res) => {
    const row = getMonitor(db, req.params.id, req.workspaceId);
    if (!row) return res.status(404).json({ error: 'Monitor not found' });
    const window = selection(req, row.created_at);
    const snapshot = report(row, window);
    const trend = latencyTrend(snapshot.runs);
    const logs = req.query.includeLogs === 'true' ? history(db, row, window, { limit: 20 }).map(publicRun) : undefined;
    res.json({ ...summary(row, window, snapshot), trend, logs });
  });

  privateApi.get('/api/monitors/:id/analytics', (req, res) => {
    const row = getMonitor(db, req.params.id, req.workspaceId);
    if (!row) return res.status(404).json({ error: 'Monitor not found' });
    res.json(report(row, selection(req, row.created_at)).analytics);
  });

  privateApi.get('/api/monitors/:id/compare', (req, res) => {
    const row = getMonitor(db, req.params.id, req.workspaceId);
    if (!row) return res.status(404).json({ error: 'Monitor not found' });
    const { runId, against = 'previous' } = req.query;
    if (!['previous', 'baseline'].includes(against) ||
        (runId !== undefined && (typeof runId !== 'string' || !/^[\w.-]{1,128}$/.test(runId)))) {
      return res.status(400).json({ error: 'Invalid comparison' });
    }
    const { current, references } = diagnostics(db, row, { to: now(), runId, against, steps: true });
    if (!current) return res.status(404).json({ error: 'Run not found' });
    const insufficientBaseline = against === 'baseline' && references.length < 5;
    res.json({ runId: externalRunId(current.run_id), against, referenceCount: references.length,
      referenceRunId: against === 'previous' && references.length ? externalRunId(references[0].run_id) : null,
      insufficientBaseline, ...compareRuns(current, insufficientBaseline ? [] : references) });
  });

  privateApi.get('/api/monitors/:id/workflow', (req, res) => {
    const row = getMonitor(db, req.params.id, req.workspaceId);
    if (!row) return res.status(404).json({ error: 'Monitor not found' });
    res.json({ steps: JSON.parse(row.config_json).steps.map(editableStep) });
  });

  function edit(req, res) {
    const row = getMonitor(db, req.params.id, req.workspaceId);
    if (!row) return res.status(404).json({ error: 'Monitor not found' });
    const patch = req.body ?? {};
    let config;
    try {
      const { steps } = JSON.parse(row.config_json);
      for (const field of ['url', 'method', 'expectedStatus', 'headers', 'body', 'assertions', 'extract']) {
        if (Object.hasOwn(patch, field)) steps[0][field] = patch[field];
      }
      config = normalizeMonitor({
        name: patch.name ?? row.name, steps: patch.steps?.map(step => restoreStep(step, steps)) ?? steps,
        failure_threshold: patch.failure_threshold ?? patch.failureThreshold ?? row.failure_threshold,
        intervalSeconds: patch.intervalSeconds ?? patch.interval_seconds ?? row.interval_seconds,
        isPaused: req.path.endsWith('/pause') ? true : req.path.endsWith('/resume') ? false
          : patch.isPaused ?? patch.is_paused ?? Boolean(row.is_paused),
        is_public: patch.is_public ?? patch.isPublic ?? row.is_public
      });
    } catch {
      return res.status(400).json({ error: 'Invalid monitor configuration' });
    }
    const first = config.steps[0];
    const due = !config.isPaused && (row.is_paused || row.interval_seconds !== config.intervalSeconds)
      ? now() : row.next_due_at;
    const updated = db.prepare(`UPDATE monitors SET name=?,url=?,method=?,config_json=?,interval_seconds=?,
      is_paused=?,is_public=?,failure_threshold=?,updated_at=?,next_due_at=?
      WHERE id=? AND workspace_id=? AND locked_at IS NULL RETURNING *`)
      .get(config.name, first.url, first.method, JSON.stringify({ steps: config.steps }), config.intervalSeconds,
        Number(config.isPaused), Number(config.is_public), config.failure_threshold, now(), due, row.id, req.workspaceId);
    if (!updated) return res.status(409).json({ error: 'A check is running. Try again when it finishes.' });
    res.json(summary(updated));
  }
  privateApi.route('/api/monitors/:id').patch(edit).put(edit).delete((req, res) => {
    const removed = db.prepare('DELETE FROM monitors WHERE id=? AND workspace_id=? AND locked_at IS NULL')
      .run(req.params.id, req.workspaceId);
    if (removed.changes) return res.status(204).end();
    const busy = getMonitor(db, req.params.id, req.workspaceId);
    res.status(busy ? 409 : 404).json({ error: busy ? 'Check in progress.' : 'Monitor not found' });
  });
  privateApi.post(['/api/monitors/:id/pause','/api/monitors/:id/resume'], edit);

  privateApi.post('/api/monitors/:id/run', async (req, res) => {
    const row = getMonitor(db, req.params.id, req.workspaceId);
    if (!row) return res.status(404).json({ error: 'Monitor not found' });
    const key = req.get('Idempotency-Key') ?? req.body?.run_id;
    if (key !== undefined && (typeof key !== 'string' || !/^[\w.-]{1,128}$/.test(key))) {
      return res.status(400).json({ error: 'Invalid run ID' });
    }
    const previous = key && db.prepare(`SELECT r.* FROM execution_runs r JOIN monitors m ON m.id=r.monitor_id
      WHERE run_id=? AND m.workspace_id=?`).get(scopedKey(req.workspaceId, key), req.workspaceId);
    if (previous && previous.monitor_id !== row.id) return res.sendStatus(409);
    const run = previous || await scheduler.run(row.id, key, req.workspaceId);
    if (!run) return res.status(409).json({ error: 'Monitor busy or shutting down' });
    const incidentInfo = checkIncidentStatus(row, run);
    if (previous) incidentInfo.statusChanged = false;
    res.json({ log: publicRun(run), analytics: report(row).analytics, incidentInfo });
  });

  privateApi.get('/api/monitors/:id/logs', (req, res) => {
    const row = getMonitor(db, req.params.id, req.workspaceId);
    if (!row) return res.status(404).json({ error: 'Monitor not found' });
    const window = selection(req, row.created_at);
    const { analytics } = report(row, window);
    res.json({ analytics, logs: history(db, row, window, { limit: 20 }).map(publicRun) });
  });

  privateApi.get('/api/status/:tenant', (req, res) => {
    const monitors = rows(req).map(row => summary(row)).map(
      ({ id, name, status, lastStatus, analytics, isPaused, isStale, lastCheckedAt }) =>
        ({ id, name, status, lastStatus, analytics, isPaused, isStale, lastCheckedAt }));
    const systemStatus = monitors.some(m => ['DOWN', 'ERROR'].includes(m.status))
      ? 'DEGRADED_PERFORMANCE' : monitors.length && monitors.every(m => m.status === 'UP')
        ? 'ALL_SYSTEMS_OPERATIONAL' : 'NO_DATA';
    res.json({ tenant: req.params.tenant, systemStatus, status: fleetStatus(monitors), monitors });
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((_req, res) => res.sendStatus(404));

  app.use((error, _req, res, _next) => {
    res.status(error.status ?? 500).json({ error: 'Request failed' });
  });

  async function close() {
    const drained = scheduler.stop();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await drained;
    db.close();
  }
  return { app, db, server, scheduler, close };
}

export function handleShutdown(service, signals = process) {
  let closing;
  function shutdown() {
    closing ??= service.close();
    return closing;
  }
  signals.once('SIGTERM', shutdown);
  signals.once('SIGINT', shutdown);
  return shutdown;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const service = createFlowX();
  service.server.listen(Number(process.env.PORT ?? 3000), () => {
    console.log('FlowX listening on port', service.server.address().port);
    service.scheduler.start();
  });
  handleShutdown(service);
}
