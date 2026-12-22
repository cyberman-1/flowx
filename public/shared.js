import { waterfallPhases } from './waterfall.js';

export function el(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.filter(child => child != null));
  return node;
}

export function button(text, handle, cls = '') {
  const node = el('button', cls, text);
  node.type = 'button';
  node.addEventListener('click', () => handle(node));
  return node;
}

// Move one hairline between controls. Read both bounds once, including when
// the group wraps. The underline itself stays out of the layout.
export function underline(selected) {
  if (!selected) return;
  const line = selected.parentElement.querySelector('.underline') ?? el('span','underline');
  if (line.parentElement === selected) return;
  const from = line.getBoundingClientRect();
  line.getAnimations().forEach(animation => animation.cancel());
  selected.append(line);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  if (!from.width || motion.matches) return;
  const to = line.getBoundingClientRect();
  if (!to.width) return;
  const css = getComputedStyle(line);
  const slide = line.animate([
    {transform:'translate('+(from.x-to.x)+'px,'+(from.y-to.y)+'px) scaleX('+(from.width/to.width)+')'},
    {transform:'none'}
  ], {duration:parseFloat(css.getPropertyValue('--state')), easing:css.getPropertyValue('--ease')});
  const stop = () => slide.cancel();
  const cleanup = () => motion.removeEventListener('change',stop);
  motion.addEventListener('change',stop);
  slide.finished.then(cleanup,cleanup);
}

export function liveIndicator() {
  const dot = el('span','green heartbeat','●');
  dot.setAttribute('aria-hidden','true');
  return el('span','live numeric',dot,' LIVE');
}

export function link(label, href, cls) {
  const a = el('a', cls, label);
  a.href = href;
  return a;
}

export async function request(path, method = 'GET', body) {
  const response = await fetch('/api/' + path, {
    method, headers: { 'Content-Type': 'application/json' },
    body: body == null ? undefined : JSON.stringify(body)
  });
  if (response.status === 401 && location.pathname.startsWith('/console')) {
    location.replace('/signin');
  }
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(data?.error || data?.error_message || 'Request failed. Please try again.');
  return data;
}

const number = new Intl.NumberFormat('en-US', {maximumFractionDigits:6});
export const metric = (n, unit = ' ms') => n == null ? 'N/A' : number.format(n) + unit;
export const uptime = n => n == null ? 'NO DATA' : metric(n,'%');
export const date = ms => ms == null ? 'Never' : new Date(ms).toLocaleString(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit'
});

export const states = ['Down','Degraded','No data','Up'];
export function statusOf(m) {
  if (m.status === 'DOWN' || m.status === 'ERROR') return 'Down';
  if (m.status === 'NO_DATA') return 'No data';
  if (m.regression?.detected || m.isStale || m.status === 'DEGRADED') return 'Degraded';
  return m.status === 'UP' ? 'Up' : 'No data';
}

export function badge(text, tone) {
  const color = ['Down','Open','Failed','Outage'].includes(text) ? 'red'
    : ['Degraded','Suppressed','Regression','Active','Stale'].includes(text) ? 'amber'
      : ['Up','Resolved','Passed','Operational','Enabled','Sent'].includes(text) ? 'green' : 'gray';
  return el('span', 'badge numeric ' + (tone ?? color), text.toUpperCase());
}

export function stateBadges(m,{showStale=true} = {}) {
  return el('div','actions states',badge(statusOf(m)),m.isPaused ? badge('Paused') : null,
    m.regression?.detected ? badge('Regression') : null, showStale && m.isStale ? badge('Stale') : null);
}

export const phaseNames = {dns_ms:'DNS',tcp_ms:'TCP',tls_ms:'TLS',ttfb_ms:'Server wait',download_ms:'Download',total_ms:'Total'};
export function svg(tag, attrs = {}) {
  // Use the namespace of the document's native, inline SVG.
  const node = document.createElementNS(document.querySelector('svg').namespaceURI, tag);
  for (const [key,value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

// One pattern registry per document, shared by the ladder, waterfalls and histories.
export function definePatterns() {
  if (document.getElementById('trace-patterns')) return;
  const source = svg('svg',{id:'trace-patterns',width:0,height:0,'aria-hidden':true});
  const defs = svg('defs');
  const diagonal = 'M-1 1 1 -1M0 6 6 0M5 7 7 5';
  for (const [phase,texture] of Object.entries({
    dns:svg('circle',{cx:3,cy:3,r:1.25}),
    tcp:svg('path',{d:diagonal}),
    tls:svg('path',{d:diagonal+'M0 0 6 6M-1 5 1 7M5 -1 7 1'}),
    ttfb:null,
    download:svg('path',{d:'M0 1.5H6M0 4.5H6'}),
    missing:svg('path',{d:diagonal})
  })) {
    const pattern = svg('pattern',{id:'fill-'+phase, class:phase,patternUnits:'userSpaceOnUse',width:6,height:6});
    if (phase !== 'missing') pattern.append(svg('rect',{width:6,height:6}));
    if (texture) pattern.append(texture);
    defs.append(pattern);
  }
  source.append(defs);
  document.body.prepend(source);
}

// Each column uses the same elapsed-time axis. Unknowns carry no duration
// and do not shift subsequent phases. The hatch replaces the entire track.
export function waterfall(timings, total, {interactive = false} = {}) {
  definePatterns();
  const phases = waterfallPhases(timings, total);
  const measured = phases.reduce((sum, p) => sum + (p.ms ?? 0), 0);
  const extent = Math.max(total ?? 0, measured);
  const chart = el('div','waterfall');
  const ruler = el('div','ruler numeric');
  const unit = 10 ** Math.floor(Math.log10((extent || 1) / 4));
  const tick = [1,1.25,1.5,2,2.5,3,4,5,6,8,10].find(n => n * unit * 4 >= extent);
  const limit = 4 * tick * unit;
  if (extent) {
    for (let i = 0; i <= 4; i++) {
      ruler.append(el('span','',metric(limit*i/4,''),el('span','unit',' ms')));
    }
    chart.append(ruler);
  }
  let offset = 0;
  for (const {phase, ms} of phases) {
    const bar = svg('svg', {class:'track', 'aria-hidden':true, width:'100%',height:32});
    if (extent && ms !== null) for (const x of ['0%','25%','50%','75%','100%']) {
      bar.append(svg('line',{class:'gridline', x1:x,x2:x,y1:0,y2:'100%'}));
    }
    if (ms > 0) {
      bar.append(svg('rect',{class:'ink',x:100*offset/limit+'%',width:100*ms/limit+'%',y:9,height:14}));
    } else if (ms === null) {
      bar.append(svg('rect',{class:'unknown',x:'0.5%',width:'99%',y:9,height:14}));
    }
    const key = svg('svg',{width:12,height:12,'aria-hidden':true});
    key.append(svg('rect',{class:'ink',width:12,height:12}));
    const row = el(interactive ? 'button' : 'div','phase '+phase,
      el('span','phase-key',key,phaseNames[phase+'_ms']),bar,el('span','numeric duration',metric(ms)));
    row.dataset.phase = phase;
    if (interactive) {
      row.type = 'button';
      row.setAttribute('aria-label',phaseNames[phase+'_ms']+', '+metric(ms));
    }
    chart.append(row);
    offset += ms ?? 0;
  }
  return chart;
}

const tones = { UP:'green', DOWN:'red', ERROR:'red', MAINT:'amber', NO_DATA:'unknown' };
export function strip(runs, {size = 24, start, label} = {}) {
  definePatterns();
  const description = label ?? (runs.length ? runs.length + ' checks, oldest first' : 'No checks yet');
  const chart = svg('svg',{class:'strip',viewBox:'0 0 ' + size*10 + ' 24',preserveAspectRatio:'none',
    role:'img','aria-label':[description,...runs].join(', ').replaceAll('_',' ')});
  for (let i = 0; i < size; i++) {
    const state = runs[runs.length-size+i] ?? 'NO_DATA';
    const height = {NO_DATA:14,UP:19,MAINT:10}[state] ?? 24;
    const bar = svg('rect',{class:tones[state],x:10*i+1.5,y:(24-height)/2,width:7,height,fill:'currentColor'});
    const title = svg('title');
    const day = start == null ? '' : new Date(start+i*86400000).toISOString().slice(0,10) + ' UTC · ';
    title.textContent = day + state.replace('_',' ');
    bar.append(title);
    chart.append(bar);
  }
  return chart;
}
