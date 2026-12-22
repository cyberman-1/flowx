import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { createFlowX, handleShutdown } from '../server.js';
import { createMonitor, getMonitor, claimMonitors, saveExecution, openDatabase } from '../lib/db.js';
import { createScheduler } from '../lib/scheduler.js';
import { calculateAnalytics } from '../lib/analytics.js';
import { runTransaction } from '../lib/runner.js';
import { profileEndpoint } from '../lib/network.js';
import { session, httpHarness } from './http.js';

const local = { allowPrivateNetwork: true };
let api, workspaceId, folder, harness, target, service, base, hits, clock, slow, release, requestData, db;

async function start(options = {}) {
  service = createFlowX({ ...local, now: () => clock, backoffMs: 2, ...options });
  db = service.db;
  base = await harness.listen(service.server) + '/api/monitors';
  ({ api, workspaceId } = await session(base.replace('/monitors', '')));
}

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'flowx-'));
  vi.stubEnv('FLOWX_DB_PATH', join(folder, 'checks.db'));
  harness = httpHarness();
  clock = 1700000000000;
  hits = [];
  slow = Promise.withResolvers();
  const gate = Promise.withResolvers();
  release = gate.resolve;
  target = await harness.listen(http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    hits.push(req.url);
    requestData = { method: req.method, headers: req.headers, body };
    if (req.url === '/slow') {
      slow.resolve();
      await gate.promise;
    }
    if (req.url === '/drip') {
      const timer = setInterval(() => res.write('x'), 10);
      res.once('close', () => clearInterval(timer));
      return;
    }
    if (req.url === '/hang' || (req.url === '/retry' && hits.length === 1)) return;
    if (req.url === '/redirect') {
      res.writeHead(302, { location: target + '/private' });
    } else if (req.url === '/fail') res.statusCode = 503;
    else if (req.method === 'POST') res.statusCode = 201;
    res.end(JSON.stringify({ auth: { token: 'secret-token' }, valid: true, count: 0 }));
  }));
  await start();
});

afterEach(async () => {
  release?.();
  if (service?.db.open ?? service?.db.isOpen) await service.close();
  await harness?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const add = (route, extra = {}) => api(base, { name: 'probe', url: target + route, ...extra });
const count = () => db.prepare('SELECT count(*) AS n FROM execution_runs').get().n;

test('HTTP 503 is DOWN with 0% uptime and exactly one run after a full restart', async () => {
  const { data, status } = await add('/fail');
  expect(status).toBe(201);
  await service.close();
  await start();
  const { data: [row] } = await api(base);
  expect(row).toMatchObject({ id: data.id, status: 'DOWN', analytics: {
    totalRuns: 1, uptimePercent: 0, status: 'DOWN', window: { from: clock, to: clock }
  } });
  expect((await api(base + '/' + row.id + '/logs')).data.logs).toMatchObject([
    { httpStatus: 503, status: 'DOWN' }
  ]);
  expect(getMonitor(db, row.id).locked_at).toBeNull();
});

test('concurrent POSTs retain every distinct monitor and every initial check', async () => {
  const created = await Promise.all(['/a', '/b', '/c', '/d'].map(route => add(route)));
  expect(created.map(c => c.status)).toEqual([201, 201, 201, 201]);
  expect(new Set((await api(base)).data.map(row => row.id)).size).toBe(4);
  expect(count()).toBe(4);
});

test('identical run IDs are idempotent at both API and SQL boundaries', async () => {
  const { data } = await add('/ok', { isPaused: true });
  const url = base + '/' + data.id + '/run';
  const first = await api(url, { run_id: 'fixed' });
  const second = await api(url, { run_id: 'fixed' });
  expect(first.data.log).toEqual(second.data.log);
  expect(hits).toEqual(['/ok']);
  expect(saveExecution(db, { ...getMonitor(db, data.id), active_run_id: 'fixed' },
    { success: false, steps: [] }, clock, clock)).toBe(false);
  expect(count()).toBe(1);
  expect(getMonitor(db, data.id).status).toBe('UP');
});

test('real SQLite enforces WAL, timeout, index, rollback and cascading deletes', async () => {
  expect(db.prepare('PRAGMA journal_mode').get().journal_mode).toBe('wal');
  expect(db.prepare('PRAGMA busy_timeout').get().timeout).toBe(5000);
  expect(db.prepare('PRAGMA foreign_keys').get().foreign_keys).toBe(1);
  expect(db.prepare('PRAGMA index_xinfo(monitor_history)').all().slice(0, 2))
    .toMatchObject([{ name: 'monitor_id' }, { name: 'started_at', desc: 1 }]);
  const { data } = await add('/ok');
  expect(() => saveExecution(db, { ...getMonitor(db, data.id), lock_token: 'lost', active_run_id: 'lost' },
    { success: false, steps: [] }, clock, clock)).toThrow('lease');
  expect(count()).toBe(1);
  db.prepare('DELETE FROM monitors WHERE id = ?').run(data.id);
  expect(count()).toBe(0);
});

test('10s and 120s monitors run independently and paused monitors stay idle', async () => {
  await add('/quick', { intervalSeconds: 10 });
  await add('/rare', { intervalSeconds: 120 });
  await add('/paused', { isPaused: true });
  const startTime = clock;
  for (const offset of [9999, 10000, 20000, 119999, 120000]) {
    clock = startTime + offset;
    await service.scheduler.tick();
  }
  expect(hits.slice(0, 5)).toEqual(['/quick', '/rare', '/quick', '/quick', '/quick']);
  expect(hits.slice(5).sort()).toEqual(['/quick', '/rare']);
  expect(count()).toBe(7);
});

test('two DB connections cannot overlap a slow check, shutdown drains it', async () => {
  const row = createMonitor(db, { workspaceId, name: 'slow', steps: [{ url: target + '/slow' }] }, clock);
  const other = openDatabase();
  try {
    const scheduler = createScheduler(other, { ...local, now: () => clock });
    const running = service.scheduler.tick();
    await slow.promise;
    expect(await scheduler.tick()).toEqual([]);
    expect((await api(base + '/' + row.id + '/run', {})).status).toBe(409);
    const stop = service.scheduler.stop();
    expect(count()).toBe(0);
    release();
    await stop;
    expect(count()).toBe(1);
    await running;
    clock += 40000;
    expect(await service.scheduler.tick()).toEqual([]);
    expect(hits).toEqual(['/slow']);
  } finally {
    other.close();
  }
});

test('startup recovers stale claims and rejects late results from the old worker', async () => {
  createMonitor(db, { workspaceId, name: 'old', steps: [{ url: target }] }, clock);
  const [old] = claimMonitors(db, { now: clock, staleMs: 60000, limit: 1 });
  clock += 61000;
  await service.scheduler.start();
  expect(hits).toEqual(['/']);
  expect(saveExecution(db, old, { success: false, steps: [] }, clock, clock)).toBe(false);
  expect(count()).toBe(1);
  expect(getMonitor(db, old.id).status).toBe('UP');
});

test('one request per step, required extraction and JSON/status assertions', async () => {
  const step = { url: target, extract: { token: 'auth.token' }, assertions: { status: 200, json: { count: 0 } } };
  const result = await runTransaction([step], local);
  expect(result.context.token).toBe('secret-token');
  expect(result.success).toBe(true);
  expect(hits).toEqual(['/']);
  const missing = await runTransaction([{ ...step, extract: { token: 'missing' } }], local);
  expect(missing.success).toBe(false);
  expect(missing.steps[0].error).toMatch(/missing/);
  for (const assertions of [{ status: 404 }, { json: { valid: false } }]) {
    const failed = await runTransaction([{ ...step, assertions }, step], local);
    expect(failed.steps).toHaveLength(1);
    expect(failed.steps[0].error).toMatch(/assertion/);
  }
  expect(hits).toHaveLength(4);
});

test('chained POST uses extracted token but history, API and logs exclude secrets', async () => {
  const log = vi.spyOn(console, 'log');
  const config = { name: 'chain', steps: [
    { url: target, extract: { token: 'auth.token' } },
    { url: target + '/{{token}}', method: 'POST', assertions: { status: 201 },
      headers: { Authorization: 'Bearer {{token}}', Cookie: 'session=secret-cookie', 'X-API-Key': 'secret-key' },
      body: { value: '{{token}}' } }
  ] };
  const created = await api(base, config);
  expect(created.data.status).toBe('UP');
  expect(hits).toEqual(['/', '/secret-token']);
  expect(requestData).toMatchObject({ method: 'POST', headers: { authorization: 'Bearer secret-token' },
    body: '{"value":"secret-token"}' });
  const history = await api(base + '/' + created.data.id + '/logs');
  const saved = db.prepare('SELECT * FROM execution_runs').all();
  expect(JSON.stringify([log.mock.calls, created, saved, history])).not.toMatch(/secret-|authorization|cookie|x-api-key/i);
});

test('blocked addresses and protocols cannot reach the transport', async () => {
  const connect = vi.spyOn(http, 'request');
  for (const url of ['http://127.0.0.1', 'http://169.254.169.254/latest/meta-data/', 'file:///etc/passwd',
    'http://[::1]', 'http://[::ffff:127.0.0.1]', 'http://[fe80::1]', 'http://[::]', 'http://0.1.2.3',
    'http://10.0.1.3', 'http://172.31.255.1', 'http://192.168.1.2', 'http://127.1']) {
    await expect(profileEndpoint(url)).rejects.toThrow(/Blocked/);
  }
  expect(connect).not.toHaveBeenCalled();
});

test('redirect is revalidated before a second connection', async () => {
  const connect = vi.spyOn(http, 'request');
  await expect(profileEndpoint(target + '/redirect', local)).rejects.toThrow(/Blocked/);
  expect(hits).toEqual(['/redirect']);
  expect(connect).toHaveBeenCalledTimes(1);
});

test('API input cannot enable private networks', async () => {
  await service.close();
  await start({ allowPrivateNetwork: false });
  const { data } = await add('/private', { allowPrivateNetwork: true,
    steps: [{ url: target, allowPrivateNetwork: true }] });
  expect(data.status).toBe('ERROR');
  expect(hits).toEqual([]);
});

test('deadlines retry transient failures and persist one final result per run', async () => {
  await service.close();
  const delays = [];
  await start({ backoffMs: 250, sleep: async ms => { delays.push(ms); } });
  const recovered = await add('/retry', { timeoutMs: 100 });
  expect(recovered.data.status).toBe('UP');
  const failed = await add('/hang', { timeoutMs: 100 });
  expect(failed.data.status).toBe('ERROR');
  expect(delays).toEqual([250, 250, 500]);
  expect(hits).toEqual(['/retry', '/retry', '/hang', '/hang', '/hang']);
  expect(count()).toBe(2);
  const { data } = await api(base + '/' + failed.data.id + '/logs');
  expect(data.logs[0].error).toMatch(/deadline/);
  expect(data.analytics.uptimePercent).toBe(0);
});

test('zero runs give NO_DATA, null metrics and the evaluated window', async () => {
  const { data } = await add('/idle', { isPaused: true });
  expect(data).toMatchObject({ status: 'NO_DATA', analytics: {
    status: 'NO_DATA', totalRuns: 0, uptimePercent: null, slaUptimePercent: null,
    window: { from: clock, to: clock }, latency: { p90: null }, phaseAverages: { tcp: null }
  } });
  expect(hits).toEqual([]);
});

test('zero latency is measured and missing phases are excluded', async () => {
  const result = calculateAnalytics([{ status: 'UP', total_ms: 0, dns_ms: 0 },
    { status: 'DOWN', total_ms: null, dns_ms: null }]);
  expect(result).toMatchObject({ uptimePercent: 50, latency: { avg: 0, p99: 0 },
    phaseAverages: { dns: 0, tcp: null } });
  const response = await profileEndpoint(target, local);
  expect(response.timings).toMatchObject({ dnsMs: null, tlsMs: null });
});

test('mixed public and private DNS answers are rejected before connection', async () => {
  vi.spyOn(dns, 'lookup').mockResolvedValue([
    { address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }
  ]);
  const connect = vi.spyOn(http, 'request');
  await expect(profileEndpoint('http://mixed.test')).rejects.toThrow(/Blocked/);
  expect(connect).not.toHaveBeenCalled();
});

test('a deadline covers pending DNS and a continuously streaming response', async () => {
  vi.spyOn(dns, 'lookup').mockImplementation(() => new Promise(() => {}));
  await expect(profileEndpoint('http://pending.test', { timeoutMs: 50 })).rejects.toThrow(/deadline/);
  await expect(profileEndpoint(target + '/drip', { ...local, timeoutMs: 100 })).rejects.toThrow(/deadline/);
  expect(hits).toEqual(['/drip']);
});

test('same idempotency key cannot claim two different monitors concurrently', async () => {
  const a = (await add('/slow', { isPaused: true })).data;
  const b = (await add('/other', { isPaused: true })).data;
  const running = api(base + '/' + a.id + '/run', { run_id: 'same' });
  await slow.promise;
  const conflict = await api(base + '/' + b.id + '/run', { run_id: 'same' });
  release();
  expect(conflict.status).toBe(409);
  await running;
  expect(getMonitor(db, b.id).locked_at).toBeNull();
  expect(count()).toBe(1);
  expect(hits).toEqual(['/slow']);
});

test('workflow with a write is not replayed after an ambiguous timeout', async () => {
  const response = await add('/hang', { method: 'POST', timeoutMs: 100 });
  expect(response.data.status).toBe('ERROR');
  expect(hits).toEqual(['/hang']);
});

test('dashboard metrics count actual runs and public status reflects an outage', async () => {
  const a = (await add('/ok')).data;
  await api(base + '/' + a.id + '/run', {});
  await add('/fail');
  await add('/none', { isPaused: true });
  const { data } = await api(base + '?summary=true');
  expect(data.uptimePercent).toBe(66.67);
  const status = await api(base.replace('monitors', 'status/public'));
  expect(status.data.systemStatus).toBe('DEGRADED_PERFORMANCE');
});

test('the connection uses the validated DNS result without a second lookup', async () => {
  const dnsQuery = vi.spyOn(dns, 'lookup').mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }]);
  // Inspect the actual Node request options without sending traffic beyond the fixture.
  const transport = vi.spyOn(http, 'request').mockImplementationOnce(() => { throw new Error('inspection'); });
  await expect(profileEndpoint('http://example.test')).rejects.toThrow('inspection');
  const [, options] = transport.mock.calls[0];
  const resolved = vi.fn();
  options.lookup('example.test', {}, resolved);
  expect(resolved).toHaveBeenCalledWith(null, '8.8.8.8', 4);
  expect(dnsQuery).toHaveBeenCalledTimes(1);
  expect(options.agent).toBe(false);
});

test.each(['SIGTERM', 'SIGINT'])('%s drains pending work before closing the database', async signal => {
  const signals = new EventEmitter();
  const shutdown = handleShutdown(service, signals);
  const row = createMonitor(db, { workspaceId, name: 'slow', steps: [{ url: target + '/slow' }] }, clock);
  const running = service.scheduler.start();
  await slow.promise;
  signals.emit(signal);
  expect(service.scheduler.run(row.id)).toBeNull();
  expect(count()).toBe(0);
  release();
  await running;
  await shutdown();
  expect(() => count()).toThrow();
  await start();
  expect(count()).toBe(1);
  expect(getMonitor(db, row.id).locked_at).toBeNull();
});

test('test-only private-network permission is disabled outside test mode', async () => {
  vi.stubEnv('NODE_ENV', 'production');
  await expect(profileEndpoint(target, local)).rejects.toThrow(/Blocked/);
  expect(hits).toEqual([]);
});
