import { beforeEach, afterEach, test, expect, vi } from 'vitest';
import { createHmac, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { duplexPair } from 'node:stream';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { claimMonitors, saveExecution } from '../lib/db.js';
import { createFlowX } from '../server.js';
import { calculateAnalytics, fleetAnalytics, fleetStatus } from '../lib/analytics.js';
import { waterfallPhases } from '../public/waterfall.js';
import { session, httpHarness } from './http.js';

let api, folder, harness, service, base, time, target, receiver, messages, probeCode, reply;
const get = async path => (await api(base + path)).data;
const post = (path, body) => api(base + path, body);
const channel = (extra = {}) => post('/alert-channels', { name: 'ops', type: 'webhook', url: receiver, ...extra });
const monitor = async (extra = {}) => (await post('/monitors', { name: 'Payments', url: target, ...extra })).data;
const run = (id, key) => post('/monitors/' + id + '/run', { run_id: key });
const flush = () => service.scheduler.alerts.drain();

async function start(allowPrivateNetwork = true) {
  service = createFlowX({ path: join(folder, 'state.db'), now: () => time, allowPrivateNetwork,
    webhookTimeoutMs: 150, webhookBackoffMs: 2, retries: 0 });
  base = await harness.listen(service.server) + '/api';
  ({ api } = await session(base));
}

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'flowx-incidents-'));
  harness = httpHarness();
  time = Date.now();
  probeCode = 200;
  messages = [];
  reply = res => res.writeHead(204).end();
  target = await harness.listen(http.createServer((_req, res) => res.writeHead(probeCode).end()));
  receiver = await harness.listen(http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    messages.push({ raw: body, json: JSON.parse(body), signature: req.headers['x-flowx-signature'] });
    reply(res);
  }));
  await start();
});

afterEach(async () => {
  await service.close();
  await harness.close();
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

test('threshold persists across restart, repeated failures increment one incident, UP resolves it', async () => {
  const { id } = await monitor({ failure_threshold: 2 });
  probeCode = 503;
  await run(id, 'first');
  expect(await get('/incidents')).toEqual([]);
  await service.close();
  await start();
  time += 1000;
  await run(id, 'second');
  await run(id, 'second');
  await run(id, 'third');
  const open = await get('/incidents?status=OPEN&monitor_id=' + id);
  expect(open).toMatchObject([{ status: 'OPEN', trigger_run_id: 'second', consecutive_failures: 3,
    opened_at: time, resolved_at: null, recovery_run_id: null }]);
  expect(await get('/incidents?monitor_id=other')).toEqual([]);
  probeCode = 200;
  time += 1000;
  await run(id, 'recovery');
  expect(await get('/incidents?status=OPEN')).toEqual([]);
  expect(await get('/monitors/' + id + '/incidents')).toMatchObject([
    { id: open[0].id, status: 'RESOLVED', resolved_at: time, recovery_run_id: 'recovery' }
  ]);
  probeCode = 500;
  await run(id);
  expect(await get('/incidents?status=OPEN')).toEqual([]);
  expect((await post('/monitors', { name: 'bad', url: target, failure_threshold: 0 })).status).toBe(400);
});

test('an incident write failure rolls back the check, counter and monitor update together', async () => {
  const { id } = await monitor();
  service.db.exec("CREATE TRIGGER reject_incident BEFORE INSERT ON incidents BEGIN SELECT RAISE(ABORT, 'rollback'); END;");
  probeCode = 503;
  expect((await run(id, 'rejected')).status).toBe(500);
  expect(await get('/monitors')).toMatchObject([{ status: 'UP', consecutive_failures: 0, analytics: { totalRuns: 1 } }]);
  expect(await get('/incidents')).toEqual([]);
});

test('webhook signs exact bytes, snapshots both transitions and excludes the secret', async () => {
  const secret = 'private-test-key';
  const added = await channel({ secret });
  expect(added.status).toBe(201);
  const path = '/alert-channels/' + added.data.id;
  const all = await get('/alert-channels');
  const one = await get(path);
  expect(one.hasSecret).toBe(true);
  probeCode = 503;
  const { id } = await monitor();
  await run(id);
  probeCode = 200;
  await run(id);
  await flush();
  expect(messages.map(m => m.json.event)).toEqual(['INCIDENT_OPENED', 'INCIDENT_RESOLVED']);
  expect(messages[0].json).toMatchObject({ incident: { status: 'OPEN' },
    monitor: { name: 'Payments', status: 'DOWN' }, timestamp: new Date(time).toISOString() });
  expect(messages[1].json.incident.status).toBe('RESOLVED');
  for (const message of messages) {
    expect(message.signature).toBe('sha256=' + createHmac('sha256', secret).update(message.raw).digest('hex'));
  }
  const deliveries = await get('/alert-deliveries');
  expect(deliveries.map(d => d.status)).toEqual(['SENT', 'SENT']);
  expect(JSON.stringify([added, one, all, deliveries, messages])).not.toContain(secret);
});

test('channel CRUD, test messages and Slack / Discord summaries', async () => {
  const { data } = await channel({ type: 'slack' });
  const path = '/alert-channels/' + data.id;
  expect((await post(path + '/test', {})).data.status).toBe('SENT');
  expect(messages[0].json.text).toContain('Test notification');
  probeCode = 503;
  const { id } = await monitor();
  await flush();
  expect(messages[1].json.text).toContain('Payments | DOWN | HTTP status assertion failed');
  const changed = await api(base + path, { type: 'discord' }, 'PATCH');
  expect(changed.data.type).toBe('discord');
  probeCode = 200;
  await run(id);
  await flush();
  expect(messages[2].json.content).toContain('INCIDENT RESOLVED | Payments | UP');
  expect((await api(base + path, null, 'DELETE')).status).toBe(204);
  expect(await get('/alert-channels')).toEqual([]);
  expect((await api(base + path)).status).toBe(404);
});

test('untrusted channel URLs fail validation regardless of caller-provided overrides', async () => {
  await service.close();
  await start(false);
  for (const url of ['http://127.0.0.1', 'http://169.254.169.254', 'file:///etc/passwd', 'http://[::1]']) {
    expect((await channel({ url, allowPrivateNetwork: true })).status).toBe(400);
  }
  expect(await get('/alert-channels')).toEqual([]);
  expect(messages).toHaveLength(0);
});

test('webhooks never forward a signed payload to a redirect', async () => {
  reply = res => res.writeHead(307, { location: receiver + '/private' }).end();
  await channel({ secret: 'key' });
  probeCode = 503;
  await monitor();
  await flush();
  expect(messages).toHaveLength(1);
  expect(await get('/alert-deliveries')).toMatchObject([{ status: 'FAILED' }]);
});

test('maintenance records suppressed incidents and recovery without sending, then expires', async () => {
  await channel();
  const { id } = await monitor();
  const path = '/maintenance-windows';
  const window = await post(path, { monitor_id: id, starts_at: time, ends_at: time + 1000, reason: 'upgrade' });
  expect(window.status).toBe(201);
  expect((await post(path, { starts_at: time, ends_at: time })).status).toBe(400);
  probeCode = 503;
  await run(id);
  await flush();
  expect((await get('/monitors/' + id + '/logs')).logs[0].status).toBe('DOWN');
  expect(await get('/incidents')).toMatchObject([{ status: 'OPEN' }]);
  probeCode = 200;
  await run(id);
  await flush();
  expect(messages).toHaveLength(0);
  expect((await get('/alert-deliveries')).map(d => d.status)).toEqual(['SUPPRESSED','SUPPRESSED']);
  time += 1000;
  probeCode = 503;
  await run(id);
  await flush();
  expect(messages).toHaveLength(1);
  await post(path, { starts_at: time, ends_at: time + 1000 });
  await monitor();
  await flush();
  expect(messages).toHaveLength(1);
});

test('bounded retries run independently of checks, including a hanging endpoint', async () => {
  const received = Promise.withResolvers();
  reply = () => received.resolve();
  await channel();
  probeCode = 503;
  const { id } = await monitor();
  await received.promise;
  await run(id);
  expect(await get('/alert-deliveries')).toHaveLength(0);
  await flush();
  expect(messages).toHaveLength(3);
  expect(await get('/alert-deliveries')).toMatchObject(Array(3).fill({
    status: 'FAILED', error_message: 'Webhook deadline exceeded'
  }));
});

test('fleet percentiles pool measured samples, including zeroes, and respect selected windows', async () => {
  const fast = Array.from({ length: 100 }, () => ({ status: 'UP', total_ms: 10 }));
  const slow = [{ status: 'UP', total_ms: 1000 }];
  const fleet = fleetAnalytics([...fast, ...slow, { status: 'ERROR', total_ms: null }], { from: 0, to: time });
  expect(fleet).toMatchObject({ fleetP99Ms: 10, fleetP95Ms: 10, totalRuns: 102, checkSuccessRate: 99.02 });
  expect(calculateAnalytics(slow).latency.p99).toBe(1000);
  expect(fleetAnalytics([{ status: 'UP', total_ms: 0 }]).fleetP99Ms).toBe(0);
  const { id } = await monitor();
  time += 100;
  probeCode = 503;
  await run(id);
  const report = await get('/monitors?summary=true&windowStart=' + time + '&windowEnd=' + time);
  expect(report).toMatchObject({ checkSuccessRate: 0, timeWindow: { windowStart: time, windowEnd: time, totalRuns: 1 } });
  expect(report.monitors[0].analytics.totalRuns).toBe(1);
});

test('status uses real completion time and becomes stale only after two intervals', async () => {
  const status = async () => (await get('/status/public')).status;
  expect(await status()).toBe('NO_DATA');
  const first = await monitor({ intervalSeconds: 10 });
  await monitor({ intervalSeconds: 10, isPaused: true });
  time += 20000;
  expect(await status()).toBe('ALL_OPERATIONAL');
  time++;
  const rows = await get('/monitors');
  expect(rows).toMatchObject([{ isStale: true, lastCheckedAt: time - 20001 }, { isStale: false }]);
  expect(await status()).toBe('DEGRADED');
  probeCode = 503;
  await run(first.id);
  expect(await status()).toBe('OUTAGE');
  expect(fleetStatus([{ status: 'UP' }, { status: 'ERROR' }])).toBe('DEGRADED');
});

test('waterfalls preserve measured zero and expose N/A without a fabricated segment', () => {
  const values = waterfallPhases({ dns_ms: 0, tcp_ms: 1, tls_ms: null, ttfb_ms: 6, download_ms: 3 });
  expect(values.map(v => v.width)).toEqual([0, 10, 0, 60, 30]);
  expect(values.map(v => v.label)).toEqual(['0 ms', '1 ms', 'N/A', '6 ms', '3 ms']);
  expect(waterfallPhases({ tcp: 0 }).every(v => v.width === 0)).toBe(true);
});

test('verified TLS peer expiry is stored and alerted once per UTC day, HTTP stays null', async () => {
  const keyPath = join(folder, 'key.pem');
  const certPath = join(folder, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
    '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '14', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'pipe' });
  const cert = readFileSync(certPath);
  const server = https.createServer({ cert, key: readFileSync(keyPath) }, (_req, res) => res.end('ok'));
  // Perform a real TLS handshake over isolated streams, trusting only the temporary cert.
  vi.spyOn(https.Agent.prototype, 'createConnection').mockImplementation(() => {
    const [client, peer] = duplexPair();
    server.emit('connection', peer);
    return tls.connect({ socket: client, ca: cert, servername: 'localhost' });
  });
  const expires = Date.parse(new X509Certificate(cert).validTo);
  time = expires - 14 * 86400000;
  await channel();
  expect((await monitor()).tls_days_remaining).toBeNull();
  const item = await monitor({ url: 'https://127.0.0.1/' });
  expect(item).toMatchObject({ status: 'UP', tls_days_remaining: 14, tls_valid_to: expires });
  await run(item.id);
  await flush();
  expect(messages.map(m => m.json.event)).toEqual(['TLS_EXPIRING']);
  time += 86400000;
  await run(item.id);
  await flush();
  expect(messages[1].json.monitor.tls_days_remaining).toBe(13);
  expect(messages).toHaveLength(2);
});

test('an abandoned delivery is recovered on startup and disabled destinations stay quiet', async () => {
  await channel();
  await channel({ name: 'disabled', enabled: false });
  const { id } = await monitor();
  const [row] = claimMonitors(service.db, { id, now: time, staleMs: 60000 });
  saveExecution(service.db, row, { success: false, error: true,
    steps: [{ error: 'Network failure', timings: null }] }, time, time);
  // Emulate a worker that claimed but never completed the notification.
  const claimed = service.db.prepare("UPDATE alert_outbox SET locked_until=?,lock_token='old'").run(time + 100);
  expect(claimed.changes).toBe(1);
  await service.close();
  expect(messages).toHaveLength(0);
  time += 101;
  await start();
  await service.scheduler.start();
  await flush();
  expect(messages).toHaveLength(1);
  expect(messages[0].json).toMatchObject({ event: 'INCIDENT_OPENED', monitor: { status: 'ERROR' } });
  expect(service.db.prepare('SELECT count(*) AS n FROM alert_outbox').get().n).toBe(0);
});

test('successful retry records HTTP outcomes and stops further retries', async () => {
  await channel();
  reply = res => res.writeHead(messages.length === 1 ? 503 : 204).end();
  probeCode = 500;
  await monitor();
  await flush();
  expect(messages).toHaveLength(2);
  const attempts = await get('/alert-deliveries');
  expect(attempts).toMatchObject([{ status: 'SENT', http_status: 204 }, { status: 'FAILED', http_status: 503 }]);
});

test('latest waterfall does not reuse measured phases from earlier runs', () => {
  const { latestTimings } = calculateAnalytics([
    { status: 'UP', tcp_ms: 0, tls_ms: null, total_ms: 5, download_ms: 5 },
    { status: 'UP', tcp_ms: 5, tls_ms: 10, total_ms: 15 }
  ]);
  expect(waterfallPhases(latestTimings).map(phase => phase.label)).toEqual(['N/A','0 ms','N/A','N/A','5 ms']);
});
