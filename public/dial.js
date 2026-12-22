import { svg, metric, phaseNames } from './shared.js';
import { waterfallPhases } from './waterfall.js';

// A 2 s full scale matches the order's waterfall ruler. Both use elapsed
// milliseconds, so the ends of the five sectors are the five phase boundaries.
const limit = 2000;
const angle = ms => -120 + ms * 240 / limit;
function point(ms,r) {
  const a = angle(ms)*Math.PI/180;
  return [r*Math.sin(a),-r*Math.cos(a)];
}
function arc(start,end,r) {
  return 'M'+point(start,r)+'A'+r+' '+r+' 0 '+(angle(end)-angle(start)>180?1:0)+' 1 '+point(end,r);
}

function engrave(scale) {
  const marks = [[],[],[]];
  for (let ms=0; ms<=limit; ms+=10) {
    const major = ms%200===0;
    const rank = major ? 2 : ms%50===0 ? 1 : 0;
    marks[rank].push('M'+point(ms,170)+'L'+point(ms,[163,158,151][rank]));
    if (major) {
      const [x,y] = point(ms,124);
      const text = svg('text',{x,y:y+(ms===1800 ? 2 : 5)});
      text.textContent = ms;
      scale.append(text);
    }
  }
  marks.forEach((paths,i)=>scale.append(svg('path',{d:paths.join(''),stroke:'currentColor','stroke-width':[.9,1.4,2.4][i]})));
  scale.append(svg('path',{d:arc(0,limit,176),stroke:'#D8D7D1','stroke-width':7,fill:'none'}));
}

export function timingDial(order,motion,selectPhase) {
  const dial = document.getElementById('dial');
  const hand = dial.querySelector('.hand');
  const reading = dial.querySelector('.elapsed');
  const scale = dial.querySelector('.scale');
  const note = document.getElementById('phase-note');
  const phases = waterfallPhases(order.timings,order.total);
  let elapsed = 0;
  engrave(scale);
  for (const part of phases) {
    part.start = elapsed;
    part.end = elapsed += part.ms;
    part.name = phaseNames[part.phase+'_ms'];
    part.sector = svg('path',{d:arc(part.start+2,part.end-2,176),class:'sector','data-sector':part.phase});
    scale.append(part.sector);
  }
  const wait = phases.find(part=>part.phase==='ttfb');
  let animation, annotated;
  function position(ms) {
    hand.setAttribute('transform','rotate('+angle(ms)+')');
    reading.textContent = metric(ms,'');
    dial.setAttribute('aria-valuenow',ms);
    dial.setAttribute('aria-valuetext',metric(ms)+' elapsed');
  }
  function annotate(part) {
    if (annotated === part) return;
    annotated = part;
    note.classList.toggle('waiting',part===wait);
    note.querySelector('b').textContent = Math.round(100*part.ms/order.total)+'%';
    note.querySelector('span').textContent = part.name;
    note.querySelector('strong').textContent = metric(part.ms);
    for (const item of phases) item.sector.classList.toggle('emphasis',part === item);
  }
  function rest() {
    cancelAnimationFrame(animation);
    position(order.total);
    annotate(wait);
    dial.setAttribute('aria-valuetext',metric(order.total)+' total, server wait '+metric(wait.ms));
  }
  function focusPhase(name) {
    const part = phases.find(p=>p.phase===name);
    if (!part) return rest();
    cancelAnimationFrame(animation);
    position(part.end);
    annotate(part);
  }
  function play() {
    rest();
    if (motion.matches) return;
    const duration = parseFloat(getComputedStyle(dial).getPropertyValue('--reveal'))*3;
    const start = performance.now();
    function sweep(now) {
      const fraction = Math.min(1, Math.max(0,(now-start)/duration));
      // Constant speed makes equal amounts of elapsed time occupy equal angles.
      const ms = Math.round(order.total*fraction);
      hand.setAttribute('transform','rotate('+angle(ms)+')');
      reading.textContent = metric(ms,'');
      if (fraction < 1) animation = requestAnimationFrame(sweep);
    }
    sweep(start);
  }

  function inspect(ms) {
    cancelAnimationFrame(animation);
    const part = phases.find(p=>ms<=p.end) ?? phases.at(-1);
    position(ms);
    annotate(part);
    dial.setAttribute('aria-valuetext',part.name+', '+metric(part.ms)+', '+metric(ms)+' elapsed');
    selectPhase(part.phase);
  }

  function locate(event) {
    const box = dial.getBoundingClientRect();
    const x = event.clientX-box.x-box.width/2;
    const y = event.clientY-box.y-box.height/2;
    if (Math.hypot(x,y)<box.width/12) return;
    const a = Math.atan2(x,-y)*180/Math.PI;
    inspect(Math.min(order.total,Math.max(0,Math.round((a+120)*limit/240))));
  }
  dial.addEventListener('pointerdown',event=>{
    if (event.button || !event.isPrimary) return;
    dial.setPointerCapture(event.pointerId);
    locate(event);
  });
  dial.addEventListener('pointermove',event=>{
    if (dial.hasPointerCapture(event.pointerId)) locate(event);
  });
  dial.addEventListener('keydown',event=>{
    const ms = Number(dial.getAttribute('aria-valuenow'));
    const prev = phases.findLast(p=>p.end<ms)?.end ?? 0;
    const next = phases.find(p=>p.end>ms)?.end ?? order.total;
    const steps = {ArrowLeft:prev,ArrowDown:prev,ArrowRight:next,ArrowUp:next,Home:0,End:order.total};
    if (!Object.hasOwn(steps,event.key)) return;
    event.preventDefault();
    inspect(steps[event.key]);
  });
  return {play,rest,focusPhase};
}
