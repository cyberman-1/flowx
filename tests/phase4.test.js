import { afterEach, describe, expect, test, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createFlowX } from '../server.js';
import { claimMonitors, saveExecution } from '../lib/db.js';
import { api, httpHarness, session } from './http.js';
import { detectRegression, latencyTrend } from '../lib/analytics.js';
import { runTransaction } from '../lib/runner.js';
import { waterfallPhases } from '../public/waterfall.js';
import { checkSample } from '../public/sample.js';

let service, harness, dir, root, call, workspaceId, now;

async function setup() {
  dir = mkdtempSync(join(tmpdir(), 'flowx-p4-'));
  now = Date.now();
  harness = httpHarness();
  service = createFlowX({path:join(dir, 'checks.db'), now: () => now, allowPrivateNetwork:true});
  root = await harness.listen(service.server) + '/api';
  const user = await session(root);
  workspaceId = user.workspaceId;
  call = (path, ...args) => user.api(root + path, ...args);
}

afterEach(async () => {
  if (!service) return;
  await service.close();
  await harness.close();
  rmSync(dir,{recursive:true,force:true});
  service = null;
});

async function monitor() {
  const result = await call('/monitors',{name:'Checkout',url:'https://example.test',isPaused:true,is_public:true});
  expect(result.status).toBe(201);
  return result.data.id;
}

// Insert using production lease acquisition and transactional persistence.
function record(id, runId, totalMs, tcpMs = 20, success = true) {
  const [claimed] = claimMonitors(service.db, {id, workspaceId, now, runId, staleMs:60000});
  const steps = [{stepIndex:1,name:'Order',passed:success,statusCode:success ? 200 : 500,
    assertions:[{type:'status',passed:success}],
    timings:{dnsMs:0,tcpMs,tlsMs:null,ttfbMs:totalMs - tcpMs,downloadMs:0,totalMs}}];
  saveExecution(service.db,claimed,{steps,success},now,now);
}

test('rolling median excludes failures, detects server wait, and ignores jitter and sparse history', async () => {
  await setup();
  const id = await monitor();
  const report = async () => (await call('/monitors/'+id+'/analytics')).data.regression;
  for (let i=0; i<4; i++) record(id,'ok'+i,100);
  record(id,'failed',999,20,false);
  record(id,'fifth',100);
  expect(await report()).toMatchObject({baselineCount:4,insufficientBaseline:true,detected:false});
  record(id,'spike',260);
  const spike = await report();
  expect(spike).toMatchObject({detected:true,baselineCount:5,ratio:2.6,deltaMs:160,
    culpritPhase:'ttfb_ms',culpritDeltaMs:160,baselineMedianMs:100,baselineP95Ms:100,
    latestMs:260,phaseMedians:{dns_ms:0,tcp_ms:20,tls_ms:null,ttfb_ms:80}});
  expect((await call('/monitors')).data[0].regression).toEqual(spike);
  record(id,'jitter',115);
  expect((await report()).detected).toBe(false);
  record(id,'down',800,20,false);
  expect((await report()).detected).toBe(false);
  for (let i=0; i<32; i++) record(id,'new'+i,70);
  expect(await report()).toMatchObject({baselineCount:30,baselineMedianMs:70});
});

test('P95 threshold includes 25% and 50 ms, handles zero baselines and unmeasured phases', () => {
  const compare = (ms, history) => detectRegression({status:'UP',total_ms:ms},history.map(total_ms=>({total_ms})));
  expect(compare(250,[200,200,200,200,200])).toMatchObject({detected:true,culpritPhase:null});
  expect(compare(249,[200,200,200,200,200]).detected).toBe(false);
  expect(compare(50,[0,0,0,0,0])).toMatchObject({ratio:null,detected:true});
  expect(compare(152,[80,90,100,102,105,500])).toMatchObject({detected:true,baselineMedianMs:101});
});

test('compare is ordered even on tied timestamps, scoped, signed, and preserves zero and missing values', async () => {
  await setup();
  const id = await monitor();
  const route = '/monitors/'+id;
  const diff = async (query='') => (await call(route+'/compare'+query)).data;
  expect((await call(route+'/compare')).status).toBe(404);
  record(id,'first',100);
  expect((await diff()).deltas.total_ms).toBeNull();
  for (let i=0; i<4; i++) record(id,'more'+i,100);
  record(id,'slow',148,8);
  const latest = await diff();
  expect(latest).toMatchObject({against:'previous',referenceRunId:'more3',runId:'slow',
    deltas:{total_ms:48,dns_ms:0,tcp_ms:-12,ttfb_ms:60,tls_ms:null},
    steps:[{stepIndex:1,name:'Order',duration_ms:148,deltaMs:48,status:'PASSED',
      assertions:[{type:'status',passed:true}],phases:{dns_ms:{deltaMs:0},tls_ms:{deltaMs:null},tcp_ms:{deltaMs:-12}}}]});
  record(id,'fast',88);
  expect((await diff()).steps[0].deltaMs).toBe(-60);
  expect(await diff('?against=baseline')).toMatchObject({referenceCount:6,
    phases:{total_ms:{currentMs:88,referenceMs:100,deltaMs:-12}},steps:[{deltaMs:-12}]});
  expect((await diff('?runId=slow&against=baseline')).steps[0].deltaMs).toBe(48);
  expect((await diff('?runId=first&against=baseline')).insufficientBaseline).toBe(true);
  expect((await call(route+'/compare?against=other')).status).toBe(400);
  expect((await call(route+'/compare?runId=unknown')).status).toBe(404);
  const other = await api(root+'/auth/register',{email:'other@example.test',password:'other-workspace'});
  const cookie = other.headers['set-cookie'][0].split(';')[0];
  for (const resource of ['compare?runId=slow','analytics','workflow']) {
    expect((await api(root+route+'/'+resource,null,'GET',{cookie})).status).toBe(404);
  }
});

test('typed assertions run once per step, redact data and survive a visual edit', async () => {
  await setup();
  let matched = true;
  const received = [];
  const url = await harness.listen(http.createServer((req,res) => {
    received.push([req.url,req.headers.authorization]);
    res.writeHead(201,{'X-Result':'accepted'});
    res.end(JSON.stringify({token:'extracted-secret',items:[{valid:matched}],nil:null}));
  }));
  const order = {name:'Order',method:'POST',url:url+'/{{key}}',headers:{Authorization:'Bearer {{key}}'},
    body:{token:'stored-secret'},assertions:[
      {type:'status',min:200,max:299},{type:'json_path_exists',path:'$.nil'},
      {type:'json_path_equals',path:'$.items[0].valid',value:true},
      {type:'header_contains',name:'x-result',value:'accept'},{type:'max_latency_ms',value:10000}]};
  const config = {name:'Two steps', steps:[
    {name:'Login',url:url+'/?password=stored-secret',extract:{key:{path:'token',secret:true}},
      assertions:{status:[200,202],json_path_exists:'token',header_contains:{'X-Result':'accepted'}}},order]};
  const created = await call('/monitors',config);
  expect(created.data.status).toBe('UP');
  expect(received).toEqual([['/?password=stored-secret',undefined],['/extracted-secret','Bearer extracted-secret']]);
  const route = '/monitors/'+created.data.id;
  const workflow = (await call(route+'/workflow')).data;
  expect(workflow.steps[0].extract.key.secret).toBe(true);
  expect((await call(route,workflow,'PATCH')).status).toBe(200);
  matched = false;
  const run = (await call(route+'/run',{})).data;
  expect(received.slice(2)).toEqual(received.slice(0,2));
  expect(run.log.status).toBe('DOWN');
  expect(run.log.steps[1].assertions).toHaveLength(5);
  expect(run.log.steps[1].assertions[2]).toMatchObject({passed:false,error:expect.stringContaining('$.items[0].valid')});
  expect(run.log.steps[0].extractedFields).toEqual([{name:'key',value:'[redacted]'}]);
  const saved = service.db.prepare('SELECT step_results_json FROM execution_runs').all();
  expect(saved).toHaveLength(2);
  const comparison = (await call(route+'/compare')).data;
  expect(comparison.steps).toMatchObject([
    {name:'Login',status:'PASSED',referenceStatus:'PASSED'},
    {name:'Order',status:'FAILED',referenceStatus:'PASSED',referenceHttpStatus:201}
  ]);
  expect(comparison.steps[1].assertions[2].passed).toBe(false);
  expect(comparison.steps[1].referenceAssertions[2].passed).toBe(true);
  const all = [saved,created.data,run,workflow,(await call(route+'/logs')).data,comparison,
    (await call(route+'?includeLogs=true')).data];
  expect(JSON.stringify(all)).not.toMatch(/extracted-secret|stored-secret/);
  for (const assertions of [[{type:'status',min:299,max:200}],{max_latency_ms:-1},{unknown:true}]) {
    expect((await call(route,{steps:[{...order,assertions}]},'PATCH')).status).toBe(400);
  }
});

test('published 24-run strips omit private data and distinguish empty history from failed checks', async () => {
  await setup();
  const id = await monitor();
  const {workspace} = (await call('/auth/me')).data;
  const get = async () => (await api(root+'/public/status/'+workspace.slug)).data.monitors[0];
  expect(await get()).toMatchObject({recentRuns:[],uptimePercent:null});
  for (let i=0; i<25; i++) record(id,'check'+i,50,10,i<20);
  const published = await get();
  expect(published.recentRuns).toHaveLength(24);
  expect(published.recentRuns.slice(-5)).toEqual(Array(5).fill('DOWN'));
  expect(published.uptimePercent).toBe(80);
  expect(JSON.stringify(published)).not.toMatch(/example.test|config|headers|url|Order|check24/i);
});

test('waterfall scales to elapsed time even when measured phases cover only part of the run', () => {
  expect(waterfallPhases({dns_ms:0,tcp_ms:4,ttfb_ms:6},20).map(p=>p.width)).toEqual([0,20,0,30,0]);
});

test('a dense chart retains an isolated spike, an unmeasured sample, zero, and both endpoints', () => {
  const runs = Array.from({length:1000}, (_,i) => ({
    started_at:1000-i, total_ms:100, status:'UP'
  }));
  runs[33].total_ms = 0;
  runs[77].total_ms = 912;
  runs[171] = { started_at:829, total_ms:null, status:'ERROR' };
  const points = latencyTrend(runs);
  expect(points.length).toBeLessThanOrEqual(300);
  expect(points[0]).toEqual(runs.at(-1));
  expect(points.at(-1)).toEqual(runs[0]);
  expect(points).toEqual(expect.arrayContaining([runs[33],runs[77],runs[171]]));
  expect(points.every((p,i)=> !i || p.started_at > points[i-1].started_at)).toBe(true);
});

test('server-clock ranges return matching logs, latest timing and trend without truncating analytics', async () => {
  await setup();
  now -= 10*86400000;
  const id = await monitor();
  const path = '/monitors/'+id;
  record(id,'old',11);
  now += 8*86400000;
  record(id,'week',42);
  now += 2*86400000;
  for (let i=0; i<23; i++) record(id,'today'+i,100+i);
  for (const [range,total] of [['24h',23],['7d',24],['30d',25]]) {
    const {data} = await call(path+'?range='+range+'&includeLogs=true');
    expect(data.analytics).toMatchObject({totalRuns:total,latestMs:122});
    expect(data.trend).toHaveLength(total);
    expect(data.logs).toHaveLength(20);
    expect(data.logs[0]).toMatchObject({id:'today22',totalMs:122});
    expect(data.logs).toEqual((await call(path+'/logs?range='+range)).data.logs);
    const overview = await call('/monitors?summary=true&range='+range);
    expect(overview.data.totalRuns).toBe(total);
    expect(overview.data.monitors[0].analytics.totalRuns).toBe(total);
  }
  expect((await call(path+'?range=bad')).status).toBe(400);
  expect((await call('/monitors?fields=names')).data).toEqual([{name:'Checkout',id}]);
});

test('chained secret is usable but absent from the runner result on every exit', async () => {
  await setup();
  const requests = [];
  const url = await harness.listen(http.createServer((req,res)=>{
    requests.push(req.url);
    res.end(JSON.stringify({token:'sensitive-extraction',count:0}));
  }));
  const login = {url,extract:{token:{path:'$.token',secret:true},count:'count'}};
  for (const next of [{}, {assertions:{status:201}}, {headers:{Authorization:'{{missing}}'}}]) {
    const result = await runTransaction([login,{url:url+'/{{token}}',...next}],{allowPrivateNetwork:true});
    expect(result.context).toMatchObject({token:'[redacted]',count:0});
    expect(JSON.stringify(result)).not.toContain('sensitive-extraction');
  }
  expect(requests).toEqual(['/','/sensitive-extraction','/','/sensitive-extraction','/']);
});

test('validate every step before network I/O and report header and latency failures together', async () => {
  await setup();
  let hits = 0;
  const url = await harness.listen(http.createServer((req,res)=>{
    hits++;
    setTimeout(()=>res.writeHead(200,{'X-Flow':'other'}).end('{}'),10);
  }));
  for (const invalid of [
    {assertions:{status:[200,299,500]}}, {assertions:null},
    {headers:{'invalid key':'value'}}, {extract:{key:{path:'token',secret:'yes'}}}
  ]) {
    expect((await call('/monitors',{name:'Check',steps:[{url},{url,...invalid}]})).status).toBe(400);
  }
  expect(hits).toBe(0);
  const {data} = await call('/monitors',{name:'Check',url,assertions:{
    status:'200-299',header_contains:{name:'X-Flow',value:'expected'},max_latency_ms:0
  }});
  const log = (await call('/monitors/'+data.id+'/logs')).data.logs[0];
  expect(hits).toBe(1);
  expect(log.steps[0].assertions).toMatchObject([
    {passed:true}, {passed:false,error:expect.stringContaining('X-Flow')},
    {passed:false,error:expect.stringContaining('exceeded 0 ms')}
  ]);
});

test('sample checks local pages without credentials and derives outages and recoveries from responses', async () => {
  let fail = true;
  const fetch = vi.spyOn(globalThis,'fetch').mockImplementation(async path => ({ok:!fail || path !== '/signin'}));
  try {
    const first = await checkSample();
    expect(first.status).toBe('DEGRADED');
    expect(first.monitors[1]).toMatchObject({uptimePercent:0,recentRuns:['DOWN']});
    expect(first.incidents[0].status).toBe('OPEN');
    expect(fetch.mock.calls.map(([path])=>path)).toEqual(['/','/signin','/register']);
    for (const [,options] of fetch.mock.calls) {
      expect(options).toMatchObject({method:'HEAD',credentials:'omit',redirect:'error'});
    }
    fail = false;
    const recovered = await checkSample();
    expect(recovered.status).toBe('ALL_OPERATIONAL');
    expect(recovered.monitors[1]).toMatchObject({uptimePercent:50,recentRuns:['DOWN','UP']});
    expect(recovered.incidents[0]).toMatchObject({status:'RESOLVED',service:'Sign in'});
  } finally {
    fetch.mockRestore();
  }
});

test('each HTML entry loads the theme before paint and has a reachable local module graph', () => {
  const seen = new Set();
  function visit(file) {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(join('public',file),'utf8');
    for (const [,dependency] of source.matchAll(/from ['"]\.\/([^'"]+)['"]/g)) visit(dependency);
  }
  for (const file of ['index','auth','console','status']) {
    const html = readFileSync('public/'+file+'.html','utf8');
    expect(html).toMatch(/<head>[\s\S]*src="\/assets\/theme.js"[\s\S]*href="\/assets\/styles\/tokens.css"[\s\S]*<\/head>/);
    expect(html).toContain('<script type="module" src="/assets/');
    for (const [,asset] of html.matchAll(/(?:src|href)="\/assets\/([^"]+)"/g)) visit(asset);
  }
  for (const file of ['workflow.js','diagnostics.js','styles.css']) expect(seen.has(file),file).toBe(true);
});

function luminance(hex) {
  const linear = hex.slice(1).match(/../g).map(part => {
    const channel = parseInt(part,16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126*linear[0] + 0.7152*linear[1] + 0.0722*linear[2];
}

describe.each(['dark','light'])('%s WCAG 2.2 AA token gate', theme => {
  const css = readFileSync('frontend/src/tokens.css','utf8');
  const block = css.split('[data-theme="'+theme+'"] {')[1].split('}')[0];
  const tokens = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6});/gi)].map(m=>[m[1],m[2]]));
  function check(fg,bg,min) {
    const [low,high] = [fg,bg].map(name=>luminance(tokens[name])).sort((a,b)=>a-b);
    expect((high+.05)/(low+.05),fg+' on '+bg).toBeGreaterThanOrEqual(min);
  }
  test.each(['bg-canvas','bg-surface','bg-raised','bg-hover'])('text and control edges on %s', bg => {
    for (const token of ['text-primary','text-secondary','text-muted','state-up','state-down','state-degraded',
      'state-nodata','action-bg','action-bg-hover','focus-ring']) {
      check(token,bg,4.5);
    }
    for (const token of ['border-interactive','focus-ring','phase-dns','phase-tcp','phase-tls','phase-wait','phase-download']) {
      check(token,bg,3);
    }
  });
  test('action labels and hover states', () => {
    check('action-fg','action-bg',4.5);
    check('action-fg','action-bg-hover',4.5);
    check('action-fg','state-down',4.5);
    check('border-interactive','bg-hover',3);
    check('focus-ring','bg-hover',3);
  });
});

test('all public files contain only local assets, safe DOM rendering and CSP-compatible handlers', () => {
  const files = readdirSync('public',{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile());
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const text = readFileSync(join(file.parentPath,file.name),'utf8');
    expect(text,file.name).not.toMatch(/\b(?:innerHTML|outerHTML)\b|setAttribute\(\s*['"](?:on\w+|style)['"]|@import\s*['"](?:https?:)?\/\//i);
    expect(text,file.name).not.toMatch(/fonts\.googleapis\.com|cdn\.|unpkg\.com|jsdelivr\.net|\bon[a-z]+\s*=|javascript:|\.innerHTML|\.outerHTML|insertAdjacentHTML|\bstyle\s*=|\.style\.|<style\b|<script\b(?![^>]*\bsrc=)/i);
    expect(text,file.name).not.toMatch(/(?:src|href)\s*=\s*["'](?:https?:)?\/\/|(?:url|fetch)\(\s*["']?(?:https?:)?\/\//i);
  }
});

test('masked credentials stay with their original destination when workflow cards move', async () => {
  await setup();
  const {data} = await call('/monitors', {name:'Two destinations',isPaused:true,steps:[
    {name:'A',url:'https://a.example.test/?key=private-query',headers:{Authorization:'private-key'},body:'private-body'},
    {name:'B',url:'https://b.example.test/status'}
  ]});
  const route = '/monitors/'+data.id;
  const edit = (await call(route+'/workflow')).data;
  expect(JSON.stringify(edit)).not.toContain('private-');
  edit.steps.reverse();
  expect((await call(route,edit,'PATCH')).status).toBe(200);
  const saved = JSON.parse(service.db.prepare('SELECT config_json FROM monitors WHERE id=?').get(data.id).config_json);
  expect(saved.steps[1]).toMatchObject({name:'A',url:'https://a.example.test/?key=private-query',
    headers:{authorization:'private-key'},body:'private-body'});
  const moved = (await call(route+'/workflow')).data;
  moved.steps[1].url = 'https://other.example.test/';
  expect((await call(route,moved,'PATCH')).status).toBe(400);
});
