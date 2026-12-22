import { incidentView } from './incidents.js';
import { randomUUID } from 'node:crypto';
import { encryptSecret, parseTarget, resolveTarget } from './security.js';

export function timestamp(value) {
  const ms = typeof value === 'string' && /^\d+$/.test(value) ? Number(value)
    : typeof value === 'string' ? Date.parse(value) : value;
  if (!Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime())) {
    throw Object.assign(new Error('Invalid timestamp'), { status: 400 });
  }
  return ms;
}

const invalid = res => res.status(400).json({ error: 'Invalid configuration' });
const missing = res => res.status(404).json({ error: 'Not found' });

function publicChannel({ id, name, type, url, enabled, created_at, secret }) {
  // Slack and Discord URLs can themselves contain credentials.
  return { id, name, type, origin: new URL(url).origin, enabled: Boolean(enabled),
    created_at, hasSecret: Boolean(secret) };
}

export function registerManagement(app, db, alerts, { now, allowPrivateNetwork }) {
  function incidents(req, res) {
    const status = req.query.status?.toUpperCase?.() ?? null;
    const monitor = req.params.id ?? req.query.monitor_id ?? null;
    if ((status !== null && !['OPEN', 'RESOLVED'].includes(status)) ||
        (monitor !== null && typeof monitor !== 'string')) return invalid(res);
    if (req.params.id && !db.prepare('SELECT 1 FROM monitors WHERE id = ? AND workspace_id=?').get(monitor, req.workspaceId)) return missing(res);
    res.json(db.prepare(`SELECT * FROM incidents WHERE monitor_id IN (SELECT id FROM monitors WHERE workspace_id=?) AND (? IS NULL OR status = ?)
      AND (? IS NULL OR monitor_id = ?) ORDER BY opened_at DESC, rowid DESC`)
      .all(req.workspaceId, status, status, monitor, monitor).map(incidentView));
  }
  app.get('/api/incidents', incidents);
  app.get('/api/monitors/:id/incidents', incidents);
  app.get('/api/alert-deliveries', (req, res) => res.json(db.prepare(
    'SELECT * FROM alert_deliveries WHERE monitor_id IN (SELECT id FROM monitors WHERE workspace_id=?) ORDER BY attempted_at DESC, rowid DESC LIMIT 200').all(req.workspaceId)));

  const channels = '/api/alert-channels';
  const channel = (id, ws) => db.prepare('SELECT * FROM alert_channels WHERE id=? AND workspace_id=?').get(id, ws);
  app.get(channels, (req, res) => res.json(db.prepare('SELECT * FROM alert_channels WHERE workspace_id=?').all(req.workspaceId).map(publicChannel)));
  app.get(channels + '/:id', (req, res) => {
    const row = channel(req.params.id, req.workspaceId);
    return row ? res.json(publicChannel(row)) : missing(res);
  });
  async function saveChannel(req, res) {
    const old = req.params.id && channel(req.params.id, req.workspaceId);
    if (req.params.id && !old) return missing(res);
    const { name, type, url, secret = null, enabled = true } =
      { ...old, ...(old && { enabled: Boolean(old.enabled) }), ...req.body };
    if (typeof name !== 'string' || !name.trim() || name.length > 200 ||
        !['webhook','slack','discord'].includes(type) || typeof enabled !== 'boolean' ||
        typeof url !== 'string' || (secret !== null && typeof secret !== 'string')) return invalid(res);
    let target, timer;
    try {
      target = parseTarget(url);
      await Promise.race([resolveTarget(target, allowPrivateNetwork),
        new Promise((_, reject) => { timer = setTimeout(reject, 5000); })]);
    } catch {
      return invalid(res);
    } finally {
      clearTimeout(timer);
    }
    const id = old?.id ?? randomUUID();
    const sealed = Object.hasOwn(req.body ?? {}, 'secret')
      ? encryptSecret(secret, req.workspaceId, id) : old?.secret ?? null;
    const fields = [name.trim(), type, target.href, sealed, Number(enabled)];
    if (old) {
      const updated = db.prepare('UPDATE alert_channels SET name=?,type=?,url=?,secret=?,enabled=? WHERE id=? AND workspace_id=?')
        .run(...fields, id, req.workspaceId);
      if (!updated.changes) return missing(res);
    } else {
      db.prepare('INSERT INTO alert_channels (name,type,url,secret,enabled,id,created_at,workspace_id) VALUES (?,?,?,?,?,?,?,?)')
        .run(...fields, id, now(), req.workspaceId);
    }
    res.status(old ? 200 : 201).json(publicChannel(channel(id, req.workspaceId)));
  }
  app.post(channels, saveChannel);
  app.route(channels + '/:id').put(saveChannel).patch(saveChannel).delete((req, res) => {
    const deleted = db.prepare('DELETE FROM alert_channels WHERE id = ? AND workspace_id=?').run(req.params.id, req.workspaceId);
    return deleted.changes ? res.status(204).end() : missing(res);
  });
  app.post(channels + '/:id/test', async (req, res) => {
    const row = channel(req.params.id, req.workspaceId);
    if (!row) return missing(res);
    const result = await alerts.test(row);
    res.status(result.status === 'SENT' ? 200 : 502).json(result);
  });

  const windows = '/api/maintenance-windows';
  const windowById = (id, ws) => db.prepare('SELECT * FROM maintenance_windows WHERE id=? AND workspace_id=?').get(id, ws);
  app.get(windows, (req, res) => res.json(db.prepare('SELECT * FROM maintenance_windows WHERE workspace_id=? ORDER BY starts_at').all(req.workspaceId)));
  app.get(windows + '/:id', (req, res) => {
    const row = windowById(req.params.id, req.workspaceId);
    return row ? res.json(row) : missing(res);
  });
  function saveWindow(req, res) {
    const old = req.params.id && windowById(req.params.id, req.workspaceId);
    if (req.params.id && !old) return missing(res);
    const { monitor_id = null, starts_at, ends_at, reason = null } = { ...old, ...req.body };
    const start = timestamp(starts_at);
    const end = timestamp(ends_at);
    if (start >= end || (reason !== null && typeof reason !== 'string') ||
        (monitor_id !== null && (typeof monitor_id !== 'string' ||
          !db.prepare('SELECT 1 FROM monitors WHERE id = ? AND workspace_id=?').get(monitor_id, req.workspaceId)))) return invalid(res);
    const id = old?.id ?? randomUUID();
    db.prepare(`INSERT INTO maintenance_windows (id,monitor_id,starts_at,ends_at,reason,created_at,workspace_id)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET monitor_id=excluded.monitor_id,
      starts_at=excluded.starts_at,ends_at=excluded.ends_at,reason=excluded.reason WHERE maintenance_windows.workspace_id=excluded.workspace_id`)
      .run(id, monitor_id, start, end, reason, now(), req.workspaceId);
    res.status(old ? 200 : 201).json(windowById(id, req.workspaceId));
  }
  app.post(windows, saveWindow);
  app.route(windows + '/:id').put(saveWindow).patch(saveWindow).delete((req, res) => {
    const deleted = db.prepare('DELETE FROM maintenance_windows WHERE id = ? AND workspace_id=?').run(req.params.id, req.workspaceId);
    return deleted.changes ? res.status(204).end() : missing(res);
  });
}
