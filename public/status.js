import { el, request, date, badge, stateBadges, strip, uptime, button, underline, liveIndicator } from './shared.js';
import { checkSample } from './sample.js';

const $ = selector => document.querySelector(selector);
const sample = location.pathname.replace(/\/$/, '') === '/sample';
const names = {
  NO_DATA:['No active check data','No data'], ALL_OPERATIONAL:['All systems operational','Up'],
  DEGRADED:['Degraded performance','Degraded'], OUTAGE:['Service outage','Down']
};
const recheck = button('Check again',refresh);
const live = liveIndicator();
const windows = [...document.querySelectorAll('#windows button')];
let daily = false, monitors = [];

if (sample) {
  $('#context').textContent = 'Sample status';
  $('#sample-note').hidden = false;
  $('#sample-note').append(recheck);
}

function timestamp(ms,prefix) {
  const time = el('time','numeric',prefix+' '+date(ms));
  if (ms != null) time.dateTime = new Date(ms).toISOString();
  return time;
}

// Inspect one column at a time without adding 30 tab stops per service.
function historyStrip(chart,caption,name) {
  const bars = [...chart.children];
  const original = caption.textContent;
  const labels = bars.map((bar,i)=>{
    const behind = bars.length-1-i;
    const prefix = !behind ? 'Latest' : behind+' check'+(behind===1?'':'s')+' ago';
    const state = bar.textContent;
    bar.replaceChildren();
    return daily ? state : prefix+' · '+state;
  });
  let index = bars.length-1;
  chart.setAttribute('role','slider');
  chart.setAttribute('tabindex','0');
  chart.setAttribute('aria-label',name+(daily?' daily status':' check history')+', oldest to latest');
  chart.setAttribute('aria-valuemin',1);
  chart.setAttribute('aria-valuemax',bars.length);
  function select(i,active=true) {
    bars[index].classList.remove('inspecting');
    index = Math.max(0,Math.min(bars.length-1,i));
    const label = labels[index];
    chart.setAttribute('aria-valuenow',index+1);
    chart.setAttribute('aria-valuetext',label);
    bars[index].classList.toggle('inspecting',active);
    caption.textContent = active ? label : original;
  }
  function locate(event) {
    const rect = chart.getBoundingClientRect();
    select(Math.floor((event.clientX-rect.left)*bars.length/rect.width));
  }
  chart.addEventListener('pointermove',locate);
  chart.addEventListener('pointerdown',locate);
  chart.addEventListener('pointerleave',()=>{
    if (!chart.matches(':focus')) select(index,false);
  });
  chart.addEventListener('focus',()=>select(Number(chart.getAttribute('aria-valuenow'))-1));
  chart.addEventListener('blur',()=>select(index,false));
  chart.addEventListener('keydown',event=>{
    const moves = {Home:0,End:bars.length-1,ArrowLeft:index-1,ArrowRight:index+1,ArrowUp:index+1,ArrowDown:index-1};
    if (event.key==='Escape') select(index,false);
    if (!Object.hasOwn(moves,event.key)) return;
    event.preventDefault();
    select(moves[event.key]);
  });
  select(index,false);
  return chart;
}

function component(m) {
  const count = m.recentRuns.length;
  const period = sample ? 'last '+count+(count === 1 ? ' check' : ' checks') : '24h';
  const {start,states} = m.dailyHistory;
  const first = new Date(start).toLocaleDateString(undefined,{timeZone:'UTC',month:'short',day:'numeric'});
  const chart = daily ? strip(states,{size:30,start,label:'Daily status from '+first+' UTC, oldest first'})
    : strip(m.recentRuns);
  const caption = el('span','numeric',daily ? first+' – today UTC' : 'Oldest → latest');
  return el('article','component',
    el('div','row',el('h3','',m.name),stateBadges(m)),historyStrip(chart,caption,m.name),
    el('div','row history-labels',caption,
      el('span','numeric','Uptime · '+period+' ',el('strong','',uptime(m.uptimePercent)))),
    timestamp(m.lastCheckedAt ?? m.checked,'Last checked'));
}

function renderServices() {
  const focus = document.activeElement;
  const row = [...$('#services').querySelectorAll('.strip')].indexOf(focus);
  $('#windows').hidden = !monitors.length;
  $('#maint').hidden = !daily;
  $('#services').replaceChildren(...(monitors.length ? monitors.map(component) :
    [el('p','empty','No published services.')]));
  if (row >= 0) {
    const replacement = $('#services').querySelectorAll('.strip')[row];
    if (replacement?.getAttribute('aria-label') === focus.getAttribute('aria-label')) {
      replacement.setAttribute('aria-valuenow',focus.getAttribute('aria-valuenow'));
      replacement.focus({preventScroll:true});
    }
  }
}

underline(windows[0]);
windows.forEach((node,index)=>node.addEventListener('click',()=>{
  underline(node);
  daily = index===1;
  windows.forEach(b=>b.setAttribute('aria-pressed',String(b===node)));
  renderServices();
}));

async function refresh() {
  const summary = $('.status-summary');
  recheck.disabled = true;
  recheck.textContent = 'Checking…';
  try {
    const data = sample ? await checkSample() : await request('public/status/' + location.pathname.split('/')[2] + '?history=30d');
    const [title,state] = names[data.status];
    $('#name').textContent = data.name;
    document.title = data.name + ' · ' + title + ' · FlowX';
    const last = data.lastUpdatedAt == null ? el('span','numeric','Last updated · No checks recorded')
      : timestamp(data.lastUpdatedAt,'Last updated');
    summary.replaceChildren(el('div','row',el('h1','',title),badge(state)),
      sample ? last : el('div','actions',live,last));
    monitors = data.monitors;
    renderServices();
    const history = data.incidents.map(i => el('article','entry',
      el('div','row',el('strong','',i.service),badge(i.status==='OPEN' ? 'Open' : 'Resolved')),
      timestamp(i.opened_at,'Opened'),i.resolved_at == null ? null : timestamp(i.resolved_at,'Resolved')));
    $('#incidents').replaceChildren(...(history.length ? history : [el('p','empty','No recent incidents.')]));
  } catch (error) {
    summary.replaceChildren(el('h1','','Status unavailable'),el('p','error',error.message));
    $('#windows').hidden = true;
    $('#services').replaceChildren();
    $('#incidents').replaceChildren();
  } finally {
    recheck.disabled = false;
    recheck.textContent = 'Check again';
    if (!sample) setTimeout(refresh,30000);
  }
}
refresh();
