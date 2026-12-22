// A visit starts an empty history. Probe only local, public HTML routes.
// No workspace, cookies, stored fixtures or third-party destinations are used.
const services = new Map([
  ['Home page', '/'], ['Sign in', '/signin'], ['Registration', '/register']
]);
const history = new Map();
const days = new Map();
const incidents = [];

async function check([name, path]) {
  let status;
  try {
    const response = await fetch(path, {
      method: 'HEAD', credentials: 'omit', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(10000)
    });
    status = response.ok ? 'UP' : 'DOWN';
  } catch {
    status = 'ERROR';
  }
  const checked = Date.now();
  const runs = history.get(name) ?? [];
  const open = incidents.find(i => i.service === name && i.status === 'OPEN');
  if (status === 'UP' && open) {
    open.status = 'RESOLVED';
    open.resolved_at = checked;
  } else if (status !== 'UP' && !open) {
    incidents.unshift({ service:name, status:'OPEN', opened_at:checked });
  }
  runs.push(status);
  if (runs.length > 24) runs.shift();
  history.set(name, runs);
  const day = 86400000;
  const today = Math.floor(checked / day) * day;
  const start = today - 29 * day;
  const daily = days.get(name) ?? new Map();
  for (const time of daily.keys()) if (time < start) daily.delete(time);
  if (daily.get(today) !== 'DOWN') daily.set(today, status === 'UP' ? 'UP' : 'DOWN');
  days.set(name,daily);
  const states = Array.from({length:30},(_,i) => daily.get(start + i*day) ?? 'NO_DATA');
  const successes = runs.filter(s => s === 'UP').length;
  return { name, status, checked, recentRuns:runs, dailyHistory:{start,states},
    uptimePercent:Number((100 * successes / runs.length).toFixed(2)) };
}

export async function checkSample() {
  const monitors = await Promise.all([...services].map(check));
  const up = monitors.filter(m => m.status === 'UP').length;
  return {
    name:'FlowX web pages', monitors, incidents:incidents.slice(0,20),
    status:up === monitors.length ? 'ALL_OPERATIONAL' : up ? 'DEGRADED' : 'OUTAGE',
    lastUpdatedAt:Math.max(...monitors.map(m => m.checked))
  };
}
