import { encryptSecret, encryptionKey } from './security.js';
import { recordTransitions } from './incidents.js';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function sqliteDriver() {
  // Only use the built-in SQLite engine when the package is absent. A broken
  // native binding or any database error must surface instead of being retried.
  try {
    require.resolve('better-sqlite3');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    process.emitWarning('better-sqlite3 unavailable. Using the node:sqlite driver.');
    return require('node:sqlite').DatabaseSync;
  }
  return require('better-sqlite3');
}

const Database = sqliteDriver();

export function openDatabase(path = process.env.FLOWX_DB_PATH || './data/flowx.db') {
  encryptionKey();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path);
  db.exec(`
    PRAGMA secure_delete = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS monitors (
      id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL,
      method TEXT NOT NULL, interval_seconds INTEGER NOT NULL CHECK(interval_seconds > 0),
      status TEXT NOT NULL DEFAULT 'NO_DATA' CHECK(status IN ('NO_DATA','UP','DOWN','ERROR')),
      next_due_at INTEGER NOT NULL, locked_at INTEGER, lock_token TEXT, active_run_id TEXT UNIQUE,
      is_paused INTEGER NOT NULL DEFAULT 0 CHECK(is_paused IN (0,1)),
      config_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS due_monitors ON monitors(is_paused, next_due_at);
    CREATE TABLE IF NOT EXISTS execution_runs (
      run_id TEXT PRIMARY KEY NOT NULL,
      monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('UP','DOWN','ERROR')),
      http_status INTEGER, error_message TEXT,
      dns_ms REAL, tcp_ms REAL, tls_ms REAL, ttfb_ms REAL, download_ms REAL, total_ms REAL,
      step_results_json TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS monitor_history ON execution_runs(monitor_id, started_at DESC);
  `);
  const migrated = transaction(db, () => {
    // Upgrade Phase 1 files in place, including databases with existing history.
    function addColumn(table, name, definition) {
      if (!db.prepare(`PRAGMA table_info(${table})`).all().some(col => col.name === name)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
      }
    }
    addColumn('monitors', 'failure_threshold', 'INTEGER NOT NULL DEFAULT 1 CHECK(failure_threshold >= 1)');
    addColumn('monitors', 'consecutive_failures', 'INTEGER NOT NULL DEFAULT 0');
    addColumn('monitors', 'last_tls_alert_day', 'TEXT');
    addColumn('execution_runs', 'tls_valid_to', 'INTEGER');
    addColumn('execution_runs', 'tls_days_remaining', 'INTEGER');
    db.exec(`
      CREATE TABLE IF NOT EXISTS incidents (
        id TEXT PRIMARY KEY NOT NULL, monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('OPEN','RESOLVED')), opened_at INTEGER NOT NULL,
        resolved_at INTEGER, trigger_run_id TEXT NOT NULL REFERENCES execution_runs(run_id),
        recovery_run_id TEXT REFERENCES execution_runs(run_id), failure_reason TEXT NOT NULL,
        consecutive_failures INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_open ON incidents(monitor_id) WHERE status = 'OPEN';
      CREATE INDEX IF NOT EXISTS incident_status ON incidents(monitor_id, status);
      CREATE INDEX IF NOT EXISTS incident_history ON incidents(opened_at DESC);

      CREATE TABLE IF NOT EXISTS alert_channels (
        id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('webhook','slack','discord')),
        url TEXT NOT NULL, secret TEXT, enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS alert_deliveries (
        id TEXT PRIMARY KEY NOT NULL, incident_id TEXT REFERENCES incidents(id) ON DELETE CASCADE,
        monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
        channel_id TEXT REFERENCES alert_channels(id) ON DELETE SET NULL,
        event_type TEXT NOT NULL CHECK(event_type IN ('INCIDENT_OPENED','INCIDENT_RESOLVED','TLS_EXPIRING')),
        status TEXT NOT NULL CHECK(status IN ('SENT','FAILED','SUPPRESSED')),
        http_status INTEGER, error_message TEXT, attempted_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS delivery_history ON alert_deliveries(incident_id, attempted_at DESC);
      CREATE TABLE IF NOT EXISTS alert_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT, incident_id TEXT REFERENCES incidents(id) ON DELETE CASCADE,
        monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL REFERENCES alert_channels(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL, payload_json TEXT NOT NULL, locked_until INTEGER, lock_token TEXT,
        attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS channel_queue ON alert_outbox(channel_id, id);
      CREATE TABLE IF NOT EXISTS maintenance_windows (
        id TEXT PRIMARY KEY NOT NULL, monitor_id TEXT REFERENCES monitors(id) ON DELETE CASCADE,
        starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, reason TEXT, created_at INTEGER NOT NULL,
        CHECK(ends_at > starts_at)
      );
      CREATE INDEX IF NOT EXISTS maintenance_by_monitor ON maintenance_windows(monitor_id, starts_at, ends_at);
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL UNIQUE CHECK(email=lower(email)),
        password_hash TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
        owner_user_id TEXT REFERENCES users(id), created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
    `);
    // Never transfer existing private resources to the first person to register.
    db.prepare(`INSERT OR IGNORE INTO workspaces VALUES ('legacy','Default workspace','default',NULL,?)`).run(Date.now());
    for (const table of ['monitors','alert_channels','maintenance_windows']) {
      addColumn(table, 'workspace_id', 'TEXT REFERENCES workspaces(id)');
      db.exec(`UPDATE ${table} SET workspace_id='legacy' WHERE workspace_id IS NULL;
        CREATE INDEX IF NOT EXISTS ${table}_workspace ON ${table}(workspace_id);`);
    }
    addColumn('monitors', 'is_public', 'INTEGER NOT NULL DEFAULT 0 CHECK(is_public IN (0,1))');
    if (db.prepare('PRAGMA user_version').get().user_version < 3) {
      const seal = db.prepare('UPDATE alert_channels SET secret=? WHERE id=?');
      for (const row of db.prepare('SELECT id,workspace_id,secret FROM alert_channels WHERE secret IS NOT NULL').all()) {
        seal.run(encryptSecret(row.secret, row.workspace_id, row.id), row.id);
      }
      db.exec('PRAGMA user_version=3');
      return true;
    }
    return false;
  });
  if (migrated) db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  return db;
}

// Transactions are synchronous. Network I/O always happens outside a write lock.
export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function createMonitor(db, { name, steps, intervalSeconds = 30, isPaused = false, failure_threshold = 1, workspaceId = 'legacy', is_public = false }, now = Date.now()) {
  const id = randomUUID();
  db.prepare(`INSERT INTO monitors
    (id,name,url,method,interval_seconds,next_due_at,is_paused,config_json,created_at,updated_at,failure_threshold,workspace_id,is_public)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, name, steps[0].url, steps[0].method ?? 'GET',
    intervalSeconds, now, Number(isPaused), JSON.stringify({ steps }), now, now, failure_threshold, workspaceId, Number(is_public));
  return getMonitor(db, id, workspaceId);
}

export function getMonitor(db, id, workspaceId) {
  if (workspaceId !== undefined) return db.prepare('SELECT * FROM monitors WHERE id=? AND workspace_id=?').get(id, workspaceId);
  return db.prepare('SELECT * FROM monitors WHERE id = ?').get(id);
}

// Caller-provided keys cannot contain ':'. Keep the global SQLite primary key
// unique without letting a different workspace reserve a caller's key.
export function scopedKey(workspace, key) {
  if (!key || !workspace || workspace === 'legacy' || key.startsWith(workspace + ':')) return key;
  return workspace + ':' + key;
}

export function claimMonitors(db, { now, staleMs, limit, id, runId, workspaceId }) {
  return transaction(db, () => {
    // Reserve a caller-supplied idempotency key under the same write lock as the claim.
    runId = scopedKey(workspaceId, runId);
    if (runId && (getRun(db, runId) ||
        db.prepare('SELECT 1 FROM monitors WHERE active_run_id = ? AND (id != ? OR locked_at > ?)')
          .get(runId, id, now - staleMs))) return [];
    const rows = id
      ? db.prepare('SELECT * FROM monitors WHERE id = ? AND (locked_at IS NULL OR locked_at <= ?) AND (? IS NULL OR workspace_id=?)')
        .all(id, now - staleMs, workspaceId ?? null, workspaceId ?? null)
      : db.prepare(`SELECT * FROM monitors WHERE is_paused = 0 AND next_due_at <= ?
          AND (locked_at IS NULL OR locked_at <= ?) ORDER BY next_due_at LIMIT ?`)
        .all(now, now - staleMs, limit);
    const lock = db.prepare('UPDATE monitors SET locked_at = ?, lock_token = ?, active_run_id = ? WHERE id = ?');
    for (const row of rows) {
      // A manual request starts its own cadence. Polling delays must not
      // accumulate across scheduled executions.
      row.cadenceStart = id ? now : row.next_due_at;
      row.locked_at = now;
      row.lock_token = randomUUID();
      row.active_run_id = scopedKey(row.workspace_id, runId ?? row.active_run_id ?? randomUUID());
      lock.run(now, row.lock_token, row.active_run_id, row.id);
    }
    return rows;
  });
}

export function saveExecution(db, monitor, result, startedAt, finishedAt) {
  const runId = scopedKey(monitor.workspace_id, monitor.active_run_id);
  const steps = result.steps;
  const last = steps.at(-1);
  const expiries = steps.map(step => step.tlsValidTo).filter(Number.isFinite);
  const expires = expiries.length ? Math.min(...expiries) : null;
  const days = expires == null ? null : Math.floor((expires - finishedAt) / 86400000);
  const status = result.success ? 'UP' : result.error ? 'ERROR' : 'DOWN';
  const sum = key => {
    const samples = steps.map(step => step.timings?.[key]).filter(Number.isFinite);
    return samples.length ? Number(samples.reduce((a, b) => a + b, 0).toFixed(2)) : null;
  };
  return transaction(db, () => {
    const inserted = db.prepare(`INSERT INTO execution_runs
      (run_id,monitor_id,status,http_status,error_message,dns_ms,tcp_ms,tls_ms,ttfb_ms,
       download_ms,total_ms,step_results_json,started_at,finished_at,tls_valid_to,tls_days_remaining)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id) DO NOTHING`)
      .run(runId, monitor.id, status, last?.statusCode ?? null, last?.error ?? null,
        sum('dnsMs'), sum('tcpMs'), sum('tlsMs'), sum('ttfbMs'), sum('downloadMs'),
        sum('totalMs'), JSON.stringify(steps), startedAt, finishedAt, expires, days);
    if (!inserted.changes) return false;
    // Skip missed slots after a long check.
    const period = monitor.interval_seconds * 1000;
    const anchor = monitor.cadenceStart ?? startedAt;
    const due = anchor + Math.max(1, Math.floor((finishedAt - anchor) / period) + 1) * period;
    const updated = db.prepare(`UPDATE monitors SET status = ?, next_due_at = ?, updated_at = ?,
      consecutive_failures = CASE WHEN ? = 'UP' THEN 0 ELSE consecutive_failures + 1 END,
      locked_at = NULL, lock_token = NULL, active_run_id = NULL WHERE id = ? AND lock_token = ?
      RETURNING id,name,workspace_id,consecutive_failures,failure_threshold,last_tls_alert_day`)
      .get(status, due, finishedAt, status, monitor.id, monitor.lock_token);
    if (!updated) throw new Error('Monitor lease expired');
    recordTransitions(db, updated, getRun(db, runId));
    return true;
  });
}

export function getRun(db, runId) {
  return db.prepare('SELECT * FROM execution_runs WHERE run_id = ?').get(runId);
}

export function history(db, monitor, { from, to }, { metricsOnly = false, limit = -1 } = {}) {
  const columns = metricsOnly
    ? 'r.status,r.started_at,r.total_ms,r.dns_ms,r.tcp_ms,r.tls_ms,r.ttfb_ms,r.download_ms'
    : 'r.*';
  return db.prepare(`SELECT ${columns} FROM execution_runs r JOIN monitors m ON r.monitor_id=m.id
    WHERE m.workspace_id=? AND r.monitor_id=? AND r.started_at BETWEEN ? AND ?
    ORDER BY r.started_at DESC, r.rowid DESC LIMIT ?`).all(monitor.workspace_id, monitor.id, from, to, limit);
}

// The monitor is already authorized by the caller. Use its workspace again on
// lookup and order tied timestamps by rowid, including for manual replays.
export function diagnostics(db, monitor, { to, runId, against = 'baseline', steps = false }) {
  const columns = 'r.rowid AS seq,r.run_id,r.status,r.started_at,r.total_ms,r.dns_ms,r.tcp_ms,r.tls_ms,r.ttfb_ms,r.download_ms' +
    (steps ? ',r.step_results_json' : '');
  const query = `SELECT ${columns} FROM execution_runs r JOIN monitors m ON r.monitor_id=m.id
    WHERE m.workspace_id=? AND r.monitor_id=?`;
  const order = ' ORDER BY r.started_at DESC,r.rowid DESC';
  const scope = [monitor.workspace_id, monitor.id];
  const current = runId == null
    ? db.prepare(query + ' AND r.started_at<=?' + order + ' LIMIT 1').get(...scope, to)
    : db.prepare(query + ' AND r.run_id=?').get(...scope, scopedKey(monitor.workspace_id, runId));
  if (!current) return { current: null, references: [] };
  const filter = against === 'baseline' ? " AND r.status='UP' AND r.total_ms IS NOT NULL" : '';
  const references = db.prepare(query + filter + ' AND (r.started_at,r.rowid)<(?,?)' + order + ' LIMIT ?')
    .all(...scope, current.started_at, current.seq, against === 'baseline' ? 30 : 1);
  return { current, references };
}

export function recentStatuses(db, monitor, to) {
  return db.prepare(`SELECT r.status FROM execution_runs r JOIN monitors m ON r.monitor_id=m.id
    WHERE m.workspace_id=? AND r.monitor_id=? AND r.started_at<=?
    ORDER BY r.started_at DESC,r.rowid DESC LIMIT 24`)
    .all(monitor.workspace_id, monitor.id, to).reverse().map(row => row.status);
}

// Thirty UTC calendar days, oldest first. A failure is visible even on a
// maintenance day. Empty days stay unknown, including before the first check.
export function publicHistory(db, monitor, to) {
  const day = 86400000;
  const start = (Math.floor(to / day) - 29) * day;
  const days = db.prepare(`SELECT CAST((r.started_at - @start) / 86400000 AS INTEGER) AS slot,
      MIN(r.status='UP') AS healthy,
      MAX(EXISTS (SELECT 1 FROM maintenance_windows w
        WHERE w.workspace_id=m.workspace_id AND (w.monitor_id IS NULL OR w.monitor_id=m.id)
        AND w.starts_at<=r.started_at AND w.ends_at>r.started_at)) AS maintenance
    FROM execution_runs r JOIN monitors m ON m.id=r.monitor_id
    WHERE m.workspace_id=@workspace AND m.id=@id AND m.is_public=1
      AND r.started_at BETWEEN @start AND @to GROUP BY slot`)
    .all({workspace:monitor.workspace_id, id:monitor.id, start, to});
  const states = Array(30).fill('NO_DATA');
  for (const {slot,healthy,maintenance} of days) {
    states[slot] = !healthy ? 'DOWN' : maintenance ? 'MAINT' : 'UP';
  }
  return {start,states};
}
