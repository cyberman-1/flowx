import { test, beforeEach, afterEach, expect, vi } from 'vitest';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { api, httpHarness } from './http.js';
import { createFlowX } from '../server.js';
import { openDatabase } from '../lib/db.js';
import { statusOf } from '../public/shared.js';

let dir, path, service, harness, base, clock, target, messages;
const password = 'a long test password';
const credentials = n => ({ email: n + '@Example.test', password, workspaceName: n + ' team' });
const httpCall = (route, body, method, headers) => api(base + route, body, method, headers);

async function account(n) {
  const registration = await httpCall('/api/auth/register', credentials(n));
  expect(registration.status).toBe(201);
  const setCookie = registration.headers['set-cookie'][0];
  const cookie = setCookie.split(';')[0];
  const call = (route, body, method) => httpCall('/api/' + route, body, method, { cookie });
  return { ...registration.data, call, cookie, setCookie };
}

beforeEach(async () => {
  vi.stubEnv('FLOWX_ENCRYPTION_KEY', randomBytes(32).toString('hex'));
  vi.stubEnv('FLOWX_ALLOWED_ORIGINS','');
  dir = mkdtempSync(join(tmpdir(),'flowx-auth-'));
  path = join(dir,'workspace.db');
  harness = httpHarness();
  messages = [];
  clock = Date.now();
  service = createFlowX({ path, now: () => clock, allowPrivateNetwork:true, retries:0 });
  base = await harness.listen(service.server);
  target = await harness.listen(http.createServer(async (req,res) => {
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      messages.push({ url:req.url, signature:req.headers['x-flowx-signature'], body });
      return res.writeHead(204).end();
    }
    res.writeHead(req.url.startsWith('/down') ? 503 : 200).end('{"token":"sensitive-value","stored":false}');
  }));
});

afterEach(async () => {
  await service.close();
  await harness.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir,{recursive:true,force:true});
});

test('session cookies, hashed tokens, unique password salts, logout and expiration', async () => {
  const a = await account('First');
  const b = await account('Second');
  expect(a.user.email).toBe('first@example.test');
  expect(a.workspace.slug).toMatch(/^[a-z0-9-]+$/);
  expect(b.workspace.slug).not.toBe(a.workspace.slug);
  for (const attr of ['Path=/','HttpOnly','SameSite=Lax']) expect(a.setCookie).toContain(attr);
  const hash = createHash('sha256').update(a.cookie.split('=')[1]).digest('hex');
  expect(service.db.prepare('SELECT id FROM sessions WHERE user_id=?').get(a.user.id).id).toBe(hash);
  const hashes = service.db.prepare('SELECT password_hash FROM users').all();
  expect(hashes[0].password_hash).not.toBe(hashes[1].password_hash);
  expect(JSON.stringify(hashes)).not.toContain(password);
  expect((await a.call('auth/me')).data.user).toEqual(a.user);
  expect((await httpCall('/api/auth/register', credentials('first'))).status).toBe(409);
  expect((await a.call('auth/logout',{})).status).toBe(204);
  expect((await a.call('auth/me')).status).toBe(401);
  expect((await httpCall('/api/auth/login', { ...credentials('first'), password:'wrong' })).status).toBe(401);
  expect((await httpCall('/api/auth/login', credentials('first'))).data.workspace).toEqual(a.workspace);
  clock += 8 * 86400000;
  expect((await b.call('monitors')).status).toBe(401);
});

test('unauthenticated access is denied across private resources and console deep links', async () => {
  for (const route of ['monitors','monitors/x/logs','incidents','alert-channels','alert-deliveries',
    'maintenance-windows','status/private','auth/me']) {
    expect((await httpCall('/api/' + route)).status).toBe(401);
  }
  expect((await httpCall('/api/monitors',{})).status).toBe(401);
  for (const route of ['/console','/console/monitors/x']) {
    const result = await httpCall(route);
    expect(result.status).toBe(302);
    expect(result.headers.location).toBe('/signin');
  }
});

test('foreign monitor, incidents, fleet samples, channel and maintenance records stay isolated', async () => {
  const a = await account('alpha');
  const b = await account('beta');
  const c = (await a.call('alert-channels',{ name:'Hooks',type:'webhook',url:target + '/alpha' })).data;
  const m = (await a.call('monitors',{ name:'Billing',url:target + '/down', workspace_id: b.workspace.id })).data;
  await service.scheduler.alerts.drain();
  const w = (await a.call('maintenance-windows',{ starts_at:clock,ends_at:clock+5000,monitor_id:m.id })).data;
  const route = 'monitors/' + m.id;
  for (const resource of [route,'alert-channels/' + c.id,'maintenance-windows/' + w.id]) {
    for (const method of ['GET','DELETE','PATCH','PUT']) {
      expect((await b.call(resource, ['GET','DELETE'].includes(method) ? null : { name:'stolen' },method)).status).toBe(404);
    }
  }
  for (const suffix of ['/run','/pause','/resume']) expect((await b.call(route + suffix, {})).status).toBe(404);
  for (const suffix of ['/logs','/incidents']) expect((await b.call(route + suffix)).status).toBe(404);
  expect((await b.call('alert-channels/' + c.id + '/test',{})).status).toBe(404);
  expect((await b.call('maintenance-windows',{ starts_at:clock,ends_at:clock+10,monitor_id:m.id })).status).toBe(400);
  for (const collection of ['incidents','incidents?monitor_id='+m.id,'monitors','alert-channels','maintenance-windows','alert-deliveries']) {
    expect((await b.call(collection)).data).toEqual([]);
  }
  expect((await b.call('monitors?summary=true')).data.totalRuns).toBe(0);
  expect((await b.call('status/alpha')).data.monitors).toEqual([]);
  expect((await a.call(route)).data.name).toBe('Billing');
  expect((await a.call('incidents')).data).toHaveLength(1);
  expect(messages.map(m => m.url)).toEqual(['/alpha']);
});

test('workspace-global maintenance and channel routing do not cross tenants', async () => {
  const a = await account('alpha');
  const b = await account('beta');
  for (const who of [a,b]) await who.call('alert-channels',{name:'ops',type:'webhook',url:target+'/'+who.user.id});
  await a.call('maintenance-windows',{ starts_at:clock,ends_at:clock+10000 });
  for (const who of [a,b]) await who.call('monitors',{name:'Billing',url:target+'/down'});
  await service.scheduler.alerts.drain();
  expect(messages.map(m => m.url)).toEqual(['/'+b.user.id]);
  expect((await a.call('alert-deliveries')).data).toMatchObject([{status:'SUPPRESSED'}]);
  expect((await b.call('alert-deliveries')).data).toMatchObject([{status:'SENT'}]);
});

test('public status uses slug, explicit publication, scrubbed incidents and real update time', async () => {
  const a = await account('alpha');
  const b = await account('beta');
  const route = '/api/public/status/' + a.workspace.slug;
  await a.call('monitors',{name:'Private',url:target+'/down'});
  await b.call('monitors',{name:'Foreign',url:target+'/down',is_public:true});
  expect((await httpCall(route)).data).toMatchObject({status:'NO_DATA',monitors:[],incidents:[],lastUpdatedAt:null});
  const published = (await a.call('monitors',{ name:'Checkout',url:target+'/down?token=hidden-key',
    headers:{Authorization:'Bearer hidden-key'},is_public:1 })).data;
  const result = (await httpCall(route)).data;
  expect(result).toMatchObject({status:'OUTAGE',lastUpdatedAt:clock, monitors:[{name:'Checkout',status:'DOWN'}],
    incidents:[{service:'Checkout',status:'OPEN'}]});
  expect(result.monitors).toHaveLength(1);
  expect(JSON.stringify(result)).not.toMatch(/hidden-key|Private|Foreign|127\.0\.0\.1|url|headers|token|steps|config|failure_reason/i);
  await a.call('monitors/'+published.id,{is_public:false},'PATCH');
  expect((await httpCall(route)).data.monitors).toEqual([]);
  expect((await httpCall('/api/public/status/unknown')).status).toBe(404);
});

test('encrypted channel fields authenticate by row and HMAC still signs the received bytes', async () => {
  const a = await account('alpha');
  const secret = 'a-private-webhook-key';
  const create = async () => (await a.call('alert-channels',{name:'alerts',type:'webhook',url:target,secret})).data;
  const first = await create();
  const second = await create();
  const raw = service.db.prepare('SELECT secret FROM alert_channels WHERE id=?');
  const sealed = raw.get(first.id).secret;
  expect(sealed).not.toBe(secret);
  expect(sealed).not.toContain(secret);
  expect(sealed).not.toBe(raw.get(second.id).secret);
  await a.call('alert-channels/'+first.id,{name:'Updated'},'PATCH');
  expect(raw.get(first.id).secret).toBe(sealed);
  expect(JSON.stringify((await a.call('alert-channels')).data)).not.toContain(secret);
  expect((await a.call('alert-channels/'+first.id+'/test',{})).status).toBe(200);
  expect(messages[0].signature).toBe('sha256='+createHmac('sha256',secret).update(messages[0].body).digest('hex'));
  service.db.prepare('UPDATE alert_channels SET secret=? WHERE id=?').run(sealed,second.id);
  expect((await a.call('alert-channels/'+second.id+'/test',{})).status).toBe(502);
  expect(messages).toHaveLength(1);
});

test('strict response headers, cookie security and exact allowed origins', async () => {
  const evil = 'https://denied.example';
  const allowed = 'https://app.example';
  for (const path of ['/','/assets/shared.js','/api/monitors','/api/public/status/unknown']) {
    const { headers } = await httpCall(path);
    expect(headers['content-security-policy']).toContain("script-src 'self'");
    expect(headers['content-security-policy']).not.toContain('unsafe-inline');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  }
  const denied = await httpCall('/api/auth/register',credentials('evil'),'POST',{origin:evil});
  expect(denied.status).toBe(403);
  expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  expect((await httpCall('/',null,'GET',{origin:base})).status).toBe(200);
  vi.stubEnv('FLOWX_ALLOWED_ORIGINS', allowed);
  expect((await httpCall('/api/monitors',null,'OPTIONS',{origin:allowed})).headers['access-control-allow-origin']).toBe(allowed);
  expect((await httpCall('/',null,'GET',{origin:allowed+'.invalid'})).status).toBe(403);
  vi.stubEnv('NODE_ENV','production');
  expect((await account('prod')).setCookie).toContain('Secure');
  vi.stubEnv('FLOWX_ENCRYPTION_KEY','');
  expect(() => openDatabase(join(dir,'missing.db'))).toThrow(/FLOWX_ENCRYPTION_KEY/);
});

test('static surfaces exclude inline handlers, executable inline scripts and HTML sinks', async () => {
  for (const file of readdirSync('public',{recursive:true}).filter(f => /\.(js|html)$/.test(f))) {
    const text = readFileSync(join('public',file),'utf8');
    expect(text, file).not.toMatch(/\bon[a-z]+\s*=|javascript:|\.innerHTML|\.outerHTML|insertAdjacentHTML/i);
    if (file.endsWith('.html')) expect(text).not.toMatch(/<script\b(?![^>]*\bsrc=)/i);
  }
  expect((await httpCall('/')).data).not.toContain('/api/monitors');
  expect((await httpCall('/console',null,'HEAD')).headers.location).toBe('/signin');
  for (const page of ['/','/sample','/signin','/register','/status/demo']) expect((await httpCall(page)).status).toBe(200);
  const a = await account('alpha');
  expect((await httpCall('/console',null,'HEAD',{cookie:a.cookie})).status).toBe(200);
  expect((await httpCall('/console',null,'GET',{cookie:a.cookie})).data).toContain('<dialog');
});

test('monitor controls preserve history, redact extraction data, and report failed assertions', async () => {
  const a = await account('alpha');
  const m = (await a.call('monitors',{name:'Steps',steps:[
    {url:target,extract:{ token:'token' }},{url:target,assertions:{json:{stored:true}}}
  ]})).data;
  const route = 'monitors/'+m.id;
  const detail = await httpCall('/console/'+route,null,'GET',{cookie:a.cookie});
  expect(detail.status).toBe(200);
  expect(detail.data).toContain('/assets/app.js');
  const logs = (await a.call(route+'/logs')).data;
  expect(logs.logs[0].steps[0].extractedFields).toEqual([{name:'token',value:'[redacted]'}]);
  expect(logs.logs[0].steps[1].error).toContain('stored');
  expect(JSON.stringify(logs)).not.toContain('sensitive-value');
  expect((await a.call(route+'/pause',{})).data.isPaused).toBe(true);
  expect((await a.call(route+'/resume',{})).data.isPaused).toBe(false);
  const edited = await a.call(route,{ name:'Updated',intervalSeconds:10 },'PATCH');
  expect(edited.data).toMatchObject({name:'Updated',intervalSeconds:10,stepCount:2});
  expect((await a.call(route+'?from='+clock)).data.trend).toHaveLength(1);
  expect((await a.call(route+'?from='+(clock+1)+'&to='+(clock+2))).data.trend).toHaveLength(0);
  expect(statusOf({status:'UP',isStale:true})).toBe('Degraded');
  expect((await a.call(route,null,'DELETE')).status).toBe(204);
  expect((await a.call('incidents')).data).toEqual([]);
});

test('two workspaces may independently use the same idempotency key', async () => {
  const a = await account('alpha');
  const b = await account('beta');
  for (const who of [a,b]) {
    const { data } = await who.call('monitors',{ name:'Monitor', url:target, isPaused:true });
    const route = 'monitors/' + data.id + '/run';
    for (let i = 0; i < 2; i++) {
      const run = await who.call(route, {run_id:'request-1'});
      expect(run.status).toBe(200);
      expect(run.data.log.run_id).toBe('request-1');
      expect(run.data.analytics.totalRuns).toBe(1);
    }
  }
  expect(service.db.prepare('SELECT COUNT(*) AS n FROM execution_runs').get().n).toBe(2);
});

test('migration preserves private Phase 2 history, backfills ownership and encrypts plaintext once', async () => {
  const legacyPath = join(dir,'before.db');
  const db = openDatabase(legacyPath);
  db.exec(`
    DROP INDEX monitors_workspace;
    DROP INDEX alert_channels_workspace;
    DROP INDEX maintenance_windows_workspace;
    ALTER TABLE monitors DROP COLUMN is_public;
    ALTER TABLE monitors DROP COLUMN workspace_id;
    ALTER TABLE maintenance_windows DROP COLUMN workspace_id;
    ALTER TABLE alert_channels DROP COLUMN workspace_id;
    DROP TABLE sessions;
    DROP TABLE workspaces;
    DROP TABLE users;
    PRAGMA user_version=0;
    INSERT INTO monitors(id,name,url,method,interval_seconds,status,next_due_at,config_json,created_at,updated_at)
      VALUES ('m','Legacy API','https://example.test','GET',60,'UP',60000,'{"steps":[]}',1,1);
    INSERT INTO execution_runs(run_id,monitor_id,status,step_results_json,started_at,finished_at)
      VALUES ('run','m','UP','[]',1,2);
    INSERT INTO alert_channels VALUES('c','old','webhook','https://example.test','legacy-secret',1,1);
    INSERT INTO maintenance_windows VALUES('w',NULL,1,5,'test',1);
  `);
  db.close();
  const migrated = openDatabase(legacyPath);
  const saved = migrated.prepare('SELECT * FROM alert_channels').get();
  expect(saved.secret).not.toContain('legacy-secret');
  expect(saved.workspace_id).toBe('legacy');
  expect(migrated.prepare('SELECT * FROM maintenance_windows').get().workspace_id).toBe('legacy');
  expect(migrated.prepare('SELECT * FROM monitors').get()).toMatchObject({is_public:0,workspace_id:'legacy'});
  expect(migrated.prepare('SELECT run_id FROM execution_runs').get().run_id).toBe('run');
  expect(migrated.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  migrated.close();
  const reopened = openDatabase(legacyPath);
  expect(reopened.prepare('SELECT secret FROM alert_channels').get().secret).toBe(saved.secret);
  reopened.close();
});
