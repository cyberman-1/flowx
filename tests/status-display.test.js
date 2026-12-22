import { afterEach, test, expect } from 'vitest';
import { createFlowX } from '../server.js';
import { claimMonitors, saveExecution } from '../lib/db.js';
import { api, httpHarness, session } from './http.js';

const day = 86400000;
const today = Date.UTC(2026, 11, 21);
const now = today + 12 * 60 * 60 * 1000;
let service, harness;

async function start() {
  service = createFlowX({path:':memory:',now:()=>now});
  harness = httpHarness();
  return harness.listen(service.server);
}

afterEach(async () => {
  await service.close();
  await harness.close();
});

test('the two local variable fonts are served with CSP and the expected MIME type', async () => {
  const root = await start();
  for (const name of ['sans','mono']) {
    const font = await api(root + '/assets/fonts/' + name + '.woff2');
    expect(font.status).toBe(200);
    expect(font.headers['content-type']).toMatch(/^font\/woff2/);
    expect(font.headers['content-security-policy']).toContain("default-src 'self'");
    expect(font.data.slice(0,4)).toBe('wOF2');
  }
  expect((await api(root + '/assets/index.html')).status).toBe(404);
});

test('opt-in public calendar preserves UTC gaps, maintenance, and failures without exposing targets', async () => {
  const root = await start() + '/api';
  const {api:call,workspaceId} = await session(root);
  const {workspace} = (await call(root + '/auth/me')).data;
  const page = root + '/public/status/' + workspace.slug;
  const {data:{id}} = await call(root + '/monitors',{
    name:'Orders https://private.example.test',url:'https://private.example.test',is_public:true,isPaused:true
  });
  const calendar = async () => (await api(page + '?history=30d')).data;
  expect((await api(page)).data.monitors[0]).not.toHaveProperty('dailyHistory');
  expect((await calendar()).monitors[0].dailyHistory).toEqual({start:today-29*day,states:Array(30).fill('NO_DATA')});
  const window = await call(root + '/maintenance-windows',{
    monitor_id:id,starts_at:today-day,ends_at:today+day,reason:'Private work'
  });
  expect(window.status).toBe(201);
  function record(at,success) {
    const [lease] = claimMonitors(service.db,{id,workspaceId,now:at,staleMs:60000});
    saveExecution(service.db,lease,{success,steps:[{passed:success,statusCode:success?200:500}]},at,at);
  }
  record(today-29*day-1,false);
  record(today-29*day,true);
  record(today-day,true);
  record(today,false);
  record(now,true);
  const published = await calendar();
  expect(published.monitors[0].dailyHistory.states).toEqual(['UP',...Array(27).fill('NO_DATA'),'MAINT','DOWN']);
  expect(JSON.stringify(published)).not.toMatch(/private|https?:|reason|config/i);
  await call(root + '/monitors/' + id,{is_public:false},'PATCH');
  expect((await calendar()).monitors).toEqual([]);
});
