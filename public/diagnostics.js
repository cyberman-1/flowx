import { button, el, request, svg, metric, date, badge, phaseNames, waterfall, underline } from './shared.js';

export function delta(value) {
  return el('span','numeric ' + (value > 0 ? 'accent' : value < 0 ? 'green' : ''),
    (value > 0 ? '+' : '') + metric(value));
}

export function regressionNotice(regression) {
  if (!regression.detected) return null;
  const {deltaMs,baselineMedianMs,culpritPhase,culpritDeltaMs,baselineCount} = regression;
  return el('aside','regression',badge('Regression'),
    el('span','numeric',delta(deltaMs),' vs. ',metric(baselineMedianMs),' median · ',baselineCount,' prior successes'),
    culpritPhase ? el('strong','',phaseNames[culpritPhase],' ',delta(culpritDeltaMs)) :
      'No individual phase increase measured.');
}

export function trend(points, baseline) {
  const samples = points.filter(p => p.total_ms != null);
  if (!points.length) return el('p','empty','No measured latency in this range.');
  const max = Math.max(baseline ?? 0,...samples.map(p=>p.total_ms));
  const from = points[0].started_at, to = points.at(-1).started_at;
  const chart = svg('svg',{viewBox:'0 0 640 164',class:'plot',preserveAspectRatio:'none','aria-hidden':true});
  const x = t => from === to ? 320 : 6 + 628 * (t-from)/(to-from);
  const y = value => 156 - 134 * value/(max || 1);
  const line = (v,cls) => chart.append(svg('line',{x1:0,x2:640,y1:y(v),y2:y(v),class:cls}));
  for (const n of [0,.25,.5,.75,1]) line(n*max,'gridline');
  for (let i=0; i<=40; i++) {
    const cx = 6+628*i/40;
    chart.append(svg('line',{class:'graduation',x1:cx,x2:cx,y1:156,y2:i%5 ? 159 : 164}));
  }
  if (baseline != null) line(baseline,'baseline');
  // Give each uninterrupted run its own area. A missing sample stays a gap.
  const fill = svg('pattern',{id:'latency-hatch',width:6,height:6,patternUnits:'userSpaceOnUse'});
  fill.append(svg('path',{d:'M-1 1L1 -1M0 6L6 0M5 7L7 5',stroke:'currentColor','stroke-width':1}));
  chart.append(fill);
  let segment = [];
  function draw() {
    if (!segment.length) return;
    const xy = segment.map(p=>x(p.started_at)+','+y(p.total_ms)).join(' ');
    if (segment.length>1) {
      chart.append(svg('polygon',{class:'area',fill:'url(#latency-hatch)',
        points:x(segment[0].started_at)+',156 '+xy+' '+x(segment.at(-1).started_at)+',156'}));
    }
    chart.append(svg('polyline',{class:'curve',points:xy,pathLength:100,fill:'none'}));
    segment = [];
  }
  for (const p of points) {
    if (p.total_ms == null) draw();
    else segment.push(p);
  }
  draw();
  for (const p of points) {
    const cx = x(p.started_at);
    if (p.status !== 'UP') {
      const cy = p.total_ms == null ? 6 : y(p.total_ms);
      const cross = svg('path',{d:'M-5 -5 5 5M-5 5 5 -5',class:'failure-point',transform:'translate('+cx+' '+cy+')'});
      const caption = svg('title');
      caption.textContent = date(p.started_at)+' · '+p.status+' · '+metric(p.total_ms);
      cross.append(caption);
      chart.append(cross);
    } else if (p.total_ms != null) {
      chart.append(svg('circle',{cx,cy:y(p.total_ms),r:samples.length>60 ? 1 : 3,class:'sample-point'}));
    }
  }
  const cursor = svg('line',{y1:2,y2:162,class:'cursor'});
  const marker = svg('circle',{r:5,class:'marker'});
  chart.append(cursor,marker);
  const hint = el('div','numeric tooltip');
  const target = el('div','plot-target', chart);
  target.tabIndex = 0;
  target.setAttribute('role','slider');
  target.setAttribute('aria-label','Latency samples, use left and right arrows');
  target.setAttribute('aria-valuemin','1');
  target.setAttribute('aria-valuemax',String(points.length));
  let index;
  function select(i) {
    const next = Math.min(points.length-1,Math.max(0,i));
    if (next===index) return;
    index = next;
    const p = points[index];
    const label = date(p.started_at)+' · '+p.status+' · '+metric(p.total_ms);
    hint.replaceChildren(el('span','',date(p.started_at)),el('span',p.status==='UP'?'green':'red',p.status),
      el('strong','',metric(p.total_ms)));
    target.setAttribute('aria-valuenow',String(index+1));
    target.setAttribute('aria-valuetext',label);
    for (const key of ['x1','x2']) cursor.setAttribute(key,x(p.started_at));
    marker.setAttribute('cx',x(p.started_at));
    marker.setAttribute('cy',p.total_ms == null ? -20 : y(p.total_ms));
  }
  function locate(event) {
    const {left,width} = target.getBoundingClientRect();
    const px = 640*(event.clientX-left)/width;
    const distance = p=>Math.abs(x(p.started_at)-px);
    select(points.reduce((best,p,i)=>distance(p)<distance(points[best]) ? i : best,0));
  }
  target.addEventListener('pointermove', locate);
  target.addEventListener('pointerdown', locate);
  target.addEventListener('keydown', event=>{
    const positions = {ArrowLeft:index-1,ArrowRight:index+1,ArrowDown:index-1,ArrowUp:index+1,Home:0,End:points.length-1};
    if (Object.hasOwn(positions,event.key)) {
      event.preventDefault();
      select(positions[event.key]);
    }
  });
  select(points.length-1);
  return el('div','trend',el('div','row numeric',el('span','',samples.length ? '0 – '+metric(max) : 'No measured latency'),
    el('span',baseline==null ? '' : 'key',baseline==null ? 'Baseline unavailable' : 'Baseline median '+metric(baseline))),
    target,el('div','row numeric',el('span','',date(from)),from === to ? null : el('span','',date(to))),hint,
    el('p','numeric muted','× Failed check · Unmeasured failures appear above the plot.'));
}

function assertionLog(items) {
  return items.map(item => el('div','assertion',badge(item.passed ? 'Passed' : 'Failed'),
    el('code','',item.type.replaceAll('_',' '),item.target ? ' · '+item.target : ''),
    item.error ? el('span','error numeric',item.error) : null));
}

export function logEntry(run) {
  const steps = run.steps.map(step => {
    const fields = (step.extractedFields ?? []).map(f=>el('code','secret',f.name+' [redacted]'));
    const checks = step.assertions ?? [];
    return el('details','step',el('summary','',step.name ?? 'Step '+step.stepIndex,' ',
      badge(step.passed ? 'Passed' : 'Failed'),el('span','numeric','  HTTP '+(step.statusCode ?? 'N/A')+' · '+metric(step.timings?.totalMs))),
      ...assertionLog(checks),
      step.error && !checks.some(a=>a.error===step.error) ? el('span','error numeric',step.error) : null, ...fields);
  });
  return el('details','log',el('summary','numeric',date(run.timestamp)+' · ',badge(run.success?'Up':'Down'),
    ' · '+metric(run.totalMs)),run.error ? el('p','error numeric',run.error) : null,...steps);
}

export function comparison(path, logs) {
  if (!logs.length) return el('p','empty','No checks in this range.');
  const section = el('div','comparison');
  section.setAttribute('aria-live','polite');
  const picker = el('select');
  picker.setAttribute('aria-label','Check to compare');
  for (const log of logs) picker.append(new Option(date(log.timestamp)+' · '+log.status+' · '+metric(log.totalMs),log.id));
  const controls = ['previous','baseline'].map((kind,i)=>button(i ? 'vs. baseline' : 'vs. previous run',()=>load(kind),'quiet'));
  const choices = el('div','actions pills',...controls);
  let version = 0, selection = 'baseline';
  function breakdown(fields,reference) {
    const values = Object.fromEntries(Object.entries(fields).map(([name,f])=>[name,f.currentMs]));
    const heading = el('tr','',...['Timing','Selected',reference,'Delta'].map(label=>el('th','',label)));
    const rows = Object.entries(phaseNames).map(([key,label])=>{
      const field = fields[key];
      const header = el('th','',label);
      header.scope = 'row';
      const cells = [metric(field.currentMs), metric(field.referenceMs), delta(field.deltaMs)].map((value,i)=>{
        const cell = el('td','numeric',value);
        cell.dataset.column = heading.children[i+1].textContent;
        return cell;
      });
      return el('tr','',header,...cells);
    });
    return el('div','split',
      el('div','',el('div','row',el('h3','','Phase waterfall'),el('strong','numeric',metric(values.total_ms))),
        waterfall(values,values.total_ms)),
      el('table','diff-table',el('thead','',heading),el('tbody','',...rows)));
  }
  function outcome(title,status,code,checks) {
    return el('div','',el('div','actions',el('strong','',title),badge(status==='PASSED' ? 'Passed' : 'Failed'),
      el('span','numeric','HTTP '+(code ?? 'N/A'))), ...assertionLog(checks));
  }
  async function load(kind) {
    const current = ++version;
    selection = kind;
    const againstBaseline = kind === 'baseline';
    controls.forEach((node,i)=>node.setAttribute('aria-pressed',String(i===Number(againstBaseline))));
    underline(controls[Number(againstBaseline)]);
    section.setAttribute('aria-busy','true');
    section.textContent = 'Comparing…';
    try {
      const data = await request(path+'/compare?runId='+encodeURIComponent(picker.value)+'&against='+kind);
      if (current!==version) return;
      const note = data.insufficientBaseline ? data.referenceCount+' of 5 prior successful checks available.'
        : !data.referenceCount ? 'No previous run available.'
        : againstBaseline ? 'Median of '+data.referenceCount+' previous successful checks.' : 'Compared with the preceding check.';
      const reference = againstBaseline ? 'Median' : 'Previous';
      const steps = data.steps.map(step=>el('details','compare-step',
        el('summary','',step.stepIndex+' · '+step.name,' ',badge(step.status==='PASSED'?'Passed':'Failed'),
          ' ',el('span','numeric',metric(step.duration_ms)),' · ',delta(step.deltaMs)),
        breakdown(step.phases,reference),
        el('div','outcomes',
          outcome('Selected',step.status,step.httpStatus,step.assertions),
          step.referenceStatus ? outcome(againstBaseline ? 'Latest matching success' : 'Previous',
            step.referenceStatus,step.referenceHttpStatus,step.referenceAssertions) : null),
        againstBaseline ? el('p','muted numeric',step.referenceCount+' matching checks') : null));
      section.replaceChildren(el('p','muted numeric',note),
        breakdown(data.phases,reference),...steps);
    } catch(error) { if (current===version) section.textContent = error.message; }
    finally { if (current===version) section.removeAttribute('aria-busy'); }
  }
  picker.addEventListener('change',()=>load(selection));
  load(selection);
  return el('div','',el('div','row compare-controls',picker,choices),section);
}
