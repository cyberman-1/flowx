import { el, button, link, request, date, metric, badge, states, statusOf, uptime, stateBadges, strip, svg, underline, liveIndicator } from './shared.js';

import { openWorkflow } from './workflow.js';
import { trend, regressionNotice, logEntry, comparison } from './diagnostics.js';

const $ = selector => document.querySelector(selector);
const view = $('#view');
const dialog = $('dialog');
const detailId = location.pathname.split('/')[3];
const path = id => 'monitors/' + encodeURIComponent(id);
const actions = (...items) => el('div', 'actions', ...items);
const sub = text => el('span', 'muted', text);
const title = (text, ...controls) => el('div','row title',el('h1','',text),actions(...controls));
const blank = text => el('p','empty',text);
const panel = (...items) => el('section','panel', ...items);
const entry = (text, note, ...controls) => el('div','row line',
  el('div','stack',el('strong','',text),el('span','muted numeric',note)),actions(...controls));
let version = 0, timer, busy = false, range = '24h', submitAction;
let trigger, toastTimer;
const ranges = ['24h', '7d', '30d'];

function notice(text, failed = false) {
  clearTimeout(toastTimer);
  if (text) toastTimer = setTimeout(() => notice(''), 6500);
  $('#message').classList.toggle('failed',failed);
  $('#message').textContent = text;
}

async function perform(node, fn, success) {
  if (busy) return;
  busy = true;
  const label = [...node.childNodes];
  node.disabled = true;
  node.textContent = 'Working…';
  $('#error').textContent = '';
  notice('');
  try {
    const result = await fn();
    if (result?.log && !result.log.success) {
      notice('Check failed. ' + (result.log.error || result.log.status), true);
    } else {
      notice(typeof success === 'function' ? success(result) : success);
    }
    await render();
    restoreAction(node);
  } catch (error) {
    notice(error.message,true);
  } finally {
    busy = false;
    node.disabled = false;
    node.replaceChildren(...label);
  }
}

function field(name, label, value = '', type = 'text', options = {}) {
  const input = el(type === 'select' ? 'select' : 'input');
  if (type === 'select') {
    for (const [key, text] of options.items) input.append(new Option(text, key));
  } else input.type = type;
  input.id = 'input-' + name;
  input.name = name;
  input.required = !options.optional;
  input.value = value;
  if (options.min != null) input.min = options.min;
  if (options.placeholder) input.placeholder = options.placeholder;
  const caption = el('label','',label);
  caption.htmlFor = input.id;
  return el('div','',caption,input);
}

function restoreAction(node) {
  if (node?.isConnected) return node.focus({preventScroll:true});
  const key = node?.dataset.action;
  const replacement = key && [...view.querySelectorAll('[data-action]')].find(b=>b.dataset.action===key);
  (replacement || view).focus({preventScroll:true});
}

function editor(heading, fields, verb, submit, danger = false, drawer = false, opener = document.activeElement) {
  if (dialog.open) return;
  trigger = opener;
  dialog.classList.toggle('drawer', drawer);
  $('#dialog-title').textContent = heading;
  $('#fields').replaceChildren(...fields);
  $('#save').textContent = verb;
  $('#save').className = danger ? 'danger' : 'primary';
  $('#form-error').textContent = '';
  submitAction = submit;
  dialog.showModal();
  dialog.scrollTop = 0;
  $('#fields').scrollTop = 0;
  if (drawer) dialog.querySelector('input').focus();
  else if (danger) $('#cancel').focus();
}
dialog.addEventListener('keydown',event=>{
  if (event.key !== 'Tab') return;
  const focusable = [...dialog.querySelectorAll('button,input,select,textarea,summary,a[href]')]
    .filter(node=>!node.disabled && node.getClientRects().length);
  const first = focusable[0], last = focusable.at(-1);
  if (!first || event.shiftKey && document.activeElement===first || !event.shiftKey && document.activeElement===last) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
});
async function closeEditor() {
  if (dialog.classList.contains('leaving')) return;
  if (dialog.classList.contains('drawer')) {
    dialog.classList.add('leaving');
    await Promise.allSettled(dialog.getAnimations().map(animation => animation.finished));
  }
  dialog.close();
  dialog.classList.remove('leaving');
}
$('#cancel').addEventListener('click', closeEditor);
$('#dismiss').addEventListener('click', closeEditor);
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  if (!$('#save').disabled) closeEditor();
});
dialog.addEventListener('close', () => {
  if (dialog.open) return;
  $('#fields').replaceChildren();
  submitAction = null;
  if (trigger?.isConnected) trigger.focus({preventScroll:true});
});
$('#editor').addEventListener('submit', async event => {
  event.preventDefault();
  const save = $('#save');
  if (save.disabled || dialog.classList.contains('leaving')) return;
  const label = save.textContent;
  save.disabled = $('#cancel').disabled = $('#dismiss').disabled = true;
  save.textContent = 'Saving…';
  $('#form-error').textContent = '';
  try {
    const message = await submitAction(Object.fromEntries(new FormData(event.target)));
    const opener = trigger;
    await closeEditor();
    notice(message);
    await render();
    restoreAction(opener);
  } catch (error) {
    $('#form-error').textContent = error.message;
  } finally {
    save.textContent = label;
    save.disabled = $('#cancel').disabled = $('#dismiss').disabled = false;
  }
});

function remove(label, endpoint, description) {
  return button('Delete', opener => editor('Delete ' + label + '?',
    [el('p','',description)], 'Delete', async () => {
      await request(endpoint, 'DELETE');
      if (detailId) {
        try { sessionStorage.setItem('flowx-deleted','1'); } catch { /* Storage unavailable */ }
        location.replace('/console');
      }
      return 'Deleted ' + label + '.';
    }, true, false, opener), 'quiet danger-text');
}

async function monitorEditor(m,opener) {
  try { await openWorkflow(m,(...args) => editor(...args,opener)); }
  catch (error) { notice(error.message,true); }
}

function searchIcon() {
  const image = svg('svg',{class:'glyph',width:16,height:16,viewBox:'0 0 20 20','aria-hidden':true});
  image.append(svg('path',{d:'M14 14l4 4M15 9a6 6 0 1 1-12 0 6 6 0 0 1 12 0'}));
  return image;
}

function controls(m) {
  const url = path(m.id);
  const group = actions(
    button('Run now',node => perform(node,()=>request(url+'/run','POST',{}),'Check completed.'),detailId?'primary':''),
    button(detailId ? 'Edit workflow' : 'Edit',node=>monitorEditor(m,node)),
    button(m.isPaused ? 'Resume' : 'Pause',node => perform(node,()=>request(url,'PATCH',{isPaused:!m.isPaused}),
      m.isPaused ? 'Monitoring resumed.' : 'Monitoring paused.')),
    remove(m.name,url,'This permanently removes the monitor, its checks and incident history.')
  );
  group.classList.add('monitor-actions');
  const actionsByIndex = ['run','edit','toggle','delete'];
  [...group.children].forEach((node,i)=>{
    node.dataset.action = m.id+'-'+actionsByIndex[i];
    if (!detailId) node.setAttribute('aria-label',node.textContent+' '+m.name);
  });
  return group;
}

function table(labels, rows) {
  const head = el('tr','',...labels.map(name => {
    const cell = el('th','', name);
    cell.scope = 'col';
    return cell;
  }));
  const body = rows.map(row => el('tr','',...row.map((value, i) => {
    const cell = el('td','',value);
    cell.dataset.label = labels[i];
    if (typeof value==='string' || typeof value==='number') cell.className = 'numeric';
    return cell;
  })));
  return el('table','',el('thead','',head),el('tbody','',...body));
}

let search = '', filter = 'All', incidentFilter = 'All';
function pills(labels, current, change) {
  const buttons = labels.map(label => {
    const select = button(label,()=>{
      buttons.forEach(b=>b.setAttribute('aria-pressed',String(b===select)));
      underline(select);
      change(label);
    },'quiet');
    select.setAttribute('aria-pressed',String(label===current));
    return select;
  });
  const group = el('div','actions pills',...buttons);
  underline(group.querySelector('[aria-pressed=true]'));
  return group;
}

const fleetReport = () => request('monitors?summary=true&range=24h');
function lastCheck(ms) {
  if (ms == null) return sub('Never');
  const stamp = new Date(ms);
  const time = el('time','stack',stamp.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}),
    sub(stamp.toLocaleTimeString(undefined,{hourCycle:'h23'})));
  time.dateTime = stamp.toISOString();
  time.title = date(ms);
  return time;
}

function fleetCount(label,total,size) {
  const tone = {Up:'green',Down:'red',Degraded:'amber'}[label] ?? 'gray';
  const share = svg('svg',{class:'share',width:'100%',height:4,'aria-hidden':true});
  share.append(svg('rect',{width:(size ? 100*total/size : 0)+'%',height:4,fill:'currentColor'}));
  return el('div','count '+tone,el('b','numeric',String(total)),el('span','numeric',label.toUpperCase()),share);
}

function overview(data) {
  let monitors;
  const totals = el('div','metrics totals');
  const updated = el('time','muted numeric');
  const add = button('+ New monitor',node=>monitorEditor(null,node),'primary');
  add.dataset.action = 'create';
  const input = el('input');
  input.id = 'search';
  input.type = 'search';
  input.placeholder = 'Search services';
  input.setAttribute('aria-label','Search services');
  input.setAttribute('aria-keyshortcuts','/');
  input.value = search;
  const results = panel();
  const pooled = el('p','numeric muted');
  const first = button('Create your first monitor',node=>monitorEditor(null,node),'primary');
  first.dataset.action = 'first-monitor';
  function update(report) {
    const focused = results.contains(document.activeElement) ? document.activeElement : null;
    monitors = report.monitors.sort((a,b)=>states.indexOf(statusOf(a))-states.indexOf(statusOf(b)) ||
      a.name.localeCompare(b.name));
    const counts = states.map(label=>fleetCount(label,monitors.filter(m=>statusOf(m)===label).length,monitors.length));
    totals.replaceChildren(...counts);
    updated.dateTime = new Date(report.timeWindow.windowEnd).toISOString();
    updated.textContent = 'Last updated '+date(report.timeWindow.windowEnd)+' · Refresh every 15s';
    pooled.textContent = 'Fleet latency · 24h · P95 '+metric(report.fleetP95Ms)+' · P99 '+metric(report.fleetP99Ms)
      +' · '+report.totalRuns+' checks';
    refresh();
    if (focused) restoreAction(focused);
  }
  function serviceName(m) {
    const anchor = link(m.name,'/console/monitors/'+encodeURIComponent(m.id),'service');
    anchor.dataset.action = m.id+'-service';
    return el('div','stack',anchor,
      el('span','muted numeric',m.method+' · '+m.intervalSeconds+'s · '+m.stepCount+(m.stepCount===1?' step':' steps')));
  }
  function refresh() {
    const rows = monitors.filter(m=>(filter==='All' || statusOf(m)===filter || filter==='Paused' && m.isPaused) &&
      m.name.toLowerCase().includes(search.trim().toLowerCase())).map(m=>[
        serviceName(m),stateBadges(m,{showStale:false}),uptime(m.analytics.uptimePercent),
        metric(m.analytics.latency.p95),el('div','stack',lastCheck(m.lastCheckedAt),m.isStale ? badge('Stale') : null),
        strip(m.recentRuns),controls(m)
      ]);
    results.replaceChildren(rows.length ? table(['Service','State','Uptime · 24h','P95 latency · 24h','Last checked','Last 24 runs','Actions'],rows)
      : monitors.length ? blank('No services match these filters.') :
        el('div','empty onboarding',el('h2','','No monitors yet'),
          el('p','','Add an endpoint or build a sequence of API requests to start checking your service.'),
          first));
  }
  input.addEventListener('input',()=>{ search=input.value; refresh(); });
  const filters = pills(['All',...states,'Paused'],filter,value=>{ filter=value; refresh(); });
  update(data);
  return { update, content: [
    title('Monitors',add),totals,
    el('div','row fleet-meta',pooled,actions(liveIndicator(),updated)),
    el('div','row tools',el('div','search',searchIcon(),input,el('kbd','','/')),filters),results
  ] };
}

document.addEventListener('keydown',event=>{
  if (event.key==='/' && !dialog.open && $('#search') && !event.ctrlKey && !event.metaKey &&
    !event.target.matches('input,textarea,select')) {
    event.preventDefault();
    $('#search').focus();
  }
  if (event.key==='Escape' && !dialog.open && $('.rail').classList.contains('expanded')) {
    menu(false);
    $('#menu').focus();
  }
});

function menu(open) {
  $('.rail').classList.toggle('expanded',open);
  $('#menu').setAttribute('aria-expanded',String(open));
}
$('.skip').addEventListener('click',event=>{
  event.preventDefault();
  menu(false);
  view.focus();
});
$('#menu').addEventListener('click',()=>menu(!$('.rail').classList.contains('expanded')));
$('#navigation').addEventListener('click',event=>{ if(event.target.closest('a')) menu(false); });

function timeline(incidents, names) {
  return panel(...(incidents.length ? incidents.map(i => entry(
    names?.get(i.monitor_id) ?? i.failure_reason,
    [names ? i.failure_reason : null, 'Opened ' + date(i.opened_at),
      i.resolved_at == null ? null : 'Resolved ' + date(i.resolved_at),
      i.consecutive_failures + ' consecutive failures'].filter(Boolean).join(' · '),
    badge(i.status === 'OPEN' ? 'Open' : 'Resolved'))) : [blank('No incidents recorded.')]));
}

async function details() {
  const url = path(detailId);
  const [m, incidents] = await Promise.all([request(url+'?range='+range+'&includeLogs=true'), request(url + '/incidents')]);
  const picker = el('select','range numeric');
  picker.setAttribute('aria-label','Time range');
  for (const key of ranges) picker.append(new Option('Last '+key,key,false,key===range));
  picker.addEventListener('change',async ()=>{
    range=picker.value;
    await render();
    view.querySelector('.range')?.focus({preventScroll:true});
  });
  const visibility = button(m.is_public ? 'Public · On' : 'Public · Off', () =>
    editor(m.is_public ? 'Remove from public status?' : 'Publish service status?',
      [el('p','',m.is_public ? 'This service and its incidents will be hidden.' :
        'Anyone with the status link can see the service name, state, check history and incident dates.')],
      m.is_public ? 'Make private' : 'Publish', async () => {
        await request(url,'PATCH',{ is_public: !m.is_public });
        return 'Visibility updated.';
      }));
  visibility.setAttribute('aria-pressed',String(m.is_public));
  visibility.dataset.action = 'visibility';
  const metrics = [['Uptime · '+range,uptime(m.analytics.uptimePercent)],['P95 latency · '+range,metric(m.analytics.latency.p95)],
    ['Failures · '+range,m.analytics.failedRuns+' / '+m.analytics.totalRuns],['Last checked',date(m.lastCheckedAt)]];
  const r = m.analytics.regression;
  return [
    el('div','crumb',link('Console','/console'),' / ',m.name),
    el('div','row title',actions(el('h1','',m.name),stateBadges(m)),picker),
    el('div','row',controls(m),visibility),
    el('p','numeric muted',m.method+' · Every '+m.intervalSeconds+'s · TLS expiry '+metric(m.tls_days_remaining,' days')),
    regressionNotice(r) ?? document.createDocumentFragment(),
    el('div','metrics',...metrics.map(([key,value])=>el('div','count',sub(key),el('strong','numeric',value)))),
    el('section','panel chart-panel',el('h2','','Latency · '+range),trend(m.trend,r.baselineMedianMs)),
    el('h2','','Run analysis · '+range),panel(comparison(url,m.logs)),
    el('h2','','Execution logs · latest 20 in '+range),panel(...(m.logs.length ? m.logs.map(logEntry) : [blank('No checks in this range.')])),
    el('h2','','Incident timeline · all time'),timeline(incidents)
  ];
}

function duration(i) {
  const elapsed = Math.max(0,Math.floor(((i.resolved_at ?? Date.now())-i.opened_at)/1000));
  return Math.floor(elapsed/3600)+'h '+Math.floor(elapsed/60)%60+'m '+elapsed%60+'s';
}

async function incidentsView() {
  const [monitors, incidents] = await Promise.all([request('monitors?fields=names'),request('incidents')]);
  const names = new Map(monitors.map(m=>[m.id,m.name]));
  const results = panel();
  function refresh(value) {
    incidentFilter = value;
    const rows = incidents.filter(i=>value==='All' || value.toUpperCase()===i.status).map(i=>[
      link(names.get(i.monitor_id),'/console/monitors/'+i.monitor_id,'service'),badge(i.status==='OPEN'?'Open':'Resolved'),
      date(i.opened_at),duration(i),i.failure_reason
    ]);
    results.replaceChildren(rows.length ? table(['Service','Status','Opened','Duration','Failure reason'],rows) :
      blank('No incidents in this view.'));
  }
  refresh(incidentFilter);
  return [title('Incidents'),pills(['All','Open','Resolved'],incidentFilter,refresh),results];
}

function channelEditor(c) {
  editor(c ? 'Edit channel' : 'Add alert channel',[
    field('name','Channel name', c?.name),
    field('type','Destination',c?.type ?? 'webhook','select',{ items: [['webhook','Webhook'],['slack','Slack'],['discord','Discord']] }),
    field('url',c ? 'Replace webhook URL (optional)' : 'Webhook URL','','url',{ optional: Boolean(c), placeholder: c?.origin }),
    field('secret','Signing secret (optional)','','password',{ optional:true, placeholder: c?.hasSecret ? 'Leave blank to keep' : '' })
  ],'Save channel',async values => {
    if (!values.url) delete values.url;
    if (!values.secret) delete values.secret;
    await request('alert-channels' + (c ? '/' + c.id : ''), c ? 'PATCH' : 'POST', values);
    return 'Alert channel saved.';
  });
}

async function channelsView() {
  const [channels,deliveries] = await Promise.all([request('alert-channels'),request('alert-deliveries')]);
  const items = channels.map(c => {
    const url = 'alert-channels/' + c.id;
    return entry(c.name,c.type + ' · ' + c.origin, badge(c.enabled ? 'Enabled' : 'Disabled'),
      c.hasSecret ? badge('Encrypted secret','green') : null,
      button('Send test',node => perform(node, () => request(url + '/test','POST',{}),
        result => 'Test delivered to '+c.name+' · HTTP '+result.httpStatus)),
      button('Edit', () => channelEditor(c)),
      button(c.enabled ? 'Disable' : 'Enable',node => perform(node, () => request(url,'PATCH',{enabled: !c.enabled}), 'Channel updated.')),
      remove(c.name,url,'This channel will no longer receive alerts.'));
  });
  const names = new Map(channels.map(c=>[c.id,c.name]));
  const history = deliveries.map(d=>[names.get(d.channel_id) ?? 'Deleted channel',d.event_type.replaceAll('_',' '),
    badge({SENT:'Sent',FAILED:'Failed',SUPPRESSED:'Suppressed'}[d.status]),
    d.http_status ?? 'N/A',date(d.attempted_at),d.error_message ?? '—']);
  return [title('Alert channels',button('Add channel',() => channelEditor(),'primary')),
    panel(...(items.length ? items : [blank('Add a webhook, Slack or Discord destination to receive incident alerts.')])),
    el('h2','','Delivery history'),panel(history.length ? table(['Channel','Event','Status','HTTP','Attempted','Error'],history)
      : blank('No alert deliveries recorded.'))];
}

async function maintenanceView() {
  const [monitors, windows] = await Promise.all([request('monitors?fields=names'),request('maintenance-windows')]);
  const options = monitors.map(m => [m.id,m.name]);
  function create() {
    editor('Schedule maintenance',[
      field('monitor_id','Service','','select',{ optional:true, items: [['','All workspace services'],...options] }),
      field('starts_at','Starts (local time)','','datetime-local'), field('ends_at','Ends (local time)','','datetime-local'),
      field('reason','Reason','','text',{ optional: true })
    ],'Schedule',async values => {
      if (new Date(values.starts_at) >= new Date(values.ends_at)) throw new Error('Choose an end time after the start time.');
      await request('maintenance-windows','POST',{...values,monitor_id:values.monitor_id || null,
        starts_at: new Date(values.starts_at).getTime(), ends_at: new Date(values.ends_at).getTime()});
      return 'Maintenance scheduled.';
    });
  }
  const names = new Map(options);
  const items = windows.map(w => entry(names.get(w.monitor_id) ?? 'All workspace services',
    date(w.starts_at) + ' to ' + date(w.ends_at) + (w.reason ? ' · ' + w.reason : ''),
    badge(Date.now() < w.starts_at ? 'Scheduled' : Date.now() < w.ends_at ? 'Active' : 'Past'),
    remove('maintenance window','maintenance-windows/' + w.id,'Alerts will no longer be suppressed by this window.')));
  return [title('Maintenance windows',button('Schedule maintenance',create,'primary')),
    sub('Checks continue during maintenance. Notifications are suppressed.'),
    panel(...(items.length ? items : [blank('No maintenance scheduled.')]))];
}

const views = { incidents: incidentsView, channels: channelsView, maintenance: maintenanceView };
let updateFleet;
function scheduleRefresh() {
  clearTimeout(timer);
  if (detailId || document.hidden) return;
  timer = setTimeout(() => {
    if (busy || dialog.open || (!updateFleet && view.querySelector(':focus'))) scheduleRefresh();
    else render(true);
  }, 15000);
}

async function render(background = false) {
  clearTimeout(timer);
  const current = ++version;
  const tab = location.hash.slice(1);
  const screen = detailId ? details : Object.hasOwn(views,tab) ? views[tab] : overview;
  for (const a of document.querySelectorAll('.tabs a')) {
    if (a.hash === (location.hash === '#view' ? '' : location.hash)) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  }
  underline($('.tabs [aria-current]'));
  if (!background) {
    $('#error').textContent = '';
    view.setAttribute('aria-busy','true');
  }
  try {
    const data = screen === overview ? await fleetReport() : await screen();
    if (current !== version || (background && (dialog.open || busy))) return;
    if (background && screen === overview && updateFleet) {
      updateFleet(data);
    } else {
      if (background && view.querySelector(':focus')) return;
      const page = screen === overview ? overview(data) : {content:data};
      updateFleet = page.update;
      view.replaceChildren(...page.content);
      document.title = view.querySelector('h1').textContent + ' · FlowX';
    }
    $('#error').textContent = '';
  } catch (error) {
    if (current === version) $('#error').textContent = error.message;
  } finally {
    if (current === version) {
      view.removeAttribute('aria-busy');
      scheduleRefresh();
    }
  }
}

$('#logout').addEventListener('click', async () => {
  try { await request('auth/logout','POST',{}); location.replace('/signin'); }
  catch (error) { $('#error').textContent = error.message; }
});
window.addEventListener('hashchange', () => { if(location.hash!=='#view') { notice(''); render(); } });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer);
  else if (dialog.open || busy || detailId) scheduleRefresh();
  else render(true);
});
try {
  const { workspace } = await request('auth/me');
  $('#workspace').textContent = workspace.name;
  $('#initial').textContent = Array.from(workspace.name)[0]?.toUpperCase() ?? '';
  $('#public').href = '/status/' + workspace.slug;
  $('#public').hidden = false;
  await render();
  try {
    if (!detailId && sessionStorage.getItem('flowx-deleted')) {
      sessionStorage.removeItem('flowx-deleted');
      notice('Monitor deleted.');
    }
  } catch { /* Storage unavailable */ }
} catch (error) { $('#error').textContent = error.message; }
