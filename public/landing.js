import { button, el, link, metric, phaseNames, strip, underline, waterfall } from './shared.js';
import { scenarios, profileExample, checkoutHistory } from './fixtures.js';
import { timingDial } from './dial.js';

const $ = selector => document.querySelector(selector);
const picker = $('#scenario');
const run = $('#run');
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const signed = value => (value > 0 ? '+' : '') + metric(value);
const complete = 'PHASE LEDGER COMPLETE · SELECT A STEP TO INSPECT';
const demo = $('#demo');
const ladder = $('.ladder');
const stages = [...demo.querySelectorAll('.stages span')];
const css = getComputedStyle(document.documentElement);
const duration = token => parseFloat(css.getPropertyValue(token));
const countTime = duration('--state');
const cascade = duration('--stagger');
const tick = duration('--tick');
const micro = duration('--micro');
let scenario, controls, frame;
let pinned, preview;
const order = scenarios[0].steps.at(-1);
const diagram = $('.sequence');
const gauge = $('.gauge');
const dial = timingDial(order,motion,phase=>{
  if (!preview && pinned===phase) return;
  preview = null;
  pinned = phase;
  highlight();
});

// The protected page redirects guests to sign-in. A HEAD check follows that
// same session decision without fetching private data or generating a 401.
fetch('/console',{method:'HEAD',cache:'no-store'}).then(response => {
  if (response.ok && !response.redirected) {
    $('#account').href = '/console';
    const arrow = el('span','arrow','→');
    arrow.setAttribute('aria-hidden','true');
    $('#account').replaceChildren('Open console ',arrow);
  }
}).catch(() => { /* Sign in remains available offline. */ });

function assertions(step) {
  return [
    ['HTTP '+(step.expected ?? step.response),!step.expected || step.response === step.expected],
    ...(step.field ? [[step.field+' exists',!step.missing]] : []),
    ['latency < 500 ms',step.total < 500]
  ];
}

function failed(step) {
  return assertions(step).some(([,passed])=>!passed);
}

// Request sent is a timestamp at the start of the wait, not a sixth duration.
function highlight() {
  const active = preview || pinned;
  for (const node of document.querySelectorAll('.ladder [data-phase], #phases [data-phase]')) {
    const phase = node.dataset.phase;
    const boundary = active === 'sent' && phase === 'ttfb' && demo.contains(node);
    node.classList.toggle('highlight',phase === active || boundary);
    node.setAttribute('aria-pressed',String(phase === pinned));
  }
}

function phaseControl(target) {
  return target.closest('.ladder [data-phase], #phases [data-phase]');
}
function inspectOrder() {
  highlight();
  if (!gauge.hidden) dial.focusPhase(preview || pinned);
}
function inspectPhase(event) {
  const node = phaseControl(event.target);
  if (!node || event.pointerType === 'touch' || node.contains(event.relatedTarget)) return;
  preview = node.dataset.phase;
  inspectOrder();
}
function leavePhase(event) {
  const node = phaseControl(event.target);
  if (!node || node.contains(event.relatedTarget)) return;
  preview = null;
  inspectOrder();
}
for (const group of [ladder,$('#phases')]) {
  group.addEventListener('pointerover',inspectPhase);
  group.addEventListener('pointerout',leavePhase);
  group.addEventListener('focusin',inspectPhase);
  group.addEventListener('focusout',leavePhase);
}
function togglePhase(phase) {
  pinned = pinned === phase ? null : phase;
  preview = null;
  inspectOrder();
}
document.addEventListener('click',event => {
  if (event.target.closest('#dial')) return;
  const node = phaseControl(event.target);
  if (node) togglePhase(node.dataset.phase);
  else if (pinned) togglePhase(pinned);
});
document.addEventListener('keydown',event => {
  if (event.key === 'Escape') {
    pinned = preview = null;
    inspectOrder();
  }
});

diagram.setAttribute('role','group');
for (const group of diagram.querySelectorAll('[data-phase]')) {
  group.setAttribute('role','button');
  group.setAttribute('tabindex','0');
  group.setAttribute('aria-label',[...group.querySelectorAll('text')].map(t=>t.textContent).join(' '));
  group.addEventListener('keydown',event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (!event.repeat) togglePhase(group.dataset.phase);
  });
}
// Retain the finished animations as well as the ones still in flight.
let strokes;
function replayLadder() {
  if (pinned || preview) {
    pinned = preview = null;
    highlight();
  }
  if (!gauge.hidden) return dial.play();
  if (motion.matches) return;
  if (!strokes) {
    ladder.classList.add('drawing');
    strokes = ladder.getAnimations({subtree:true});
    return;
  }
  for (const animation of strokes) {
    animation.currentTime = 0;
    animation.play();
  }
}
$('#replay-ladder').disabled = false;
$('#replay-ladder').addEventListener('click',replayLadder);
diagram.addEventListener('click',event => {
  if (!phaseControl(event.target)) replayLadder();
});
function setView(useDial) {
  ladder.classList.remove('drawing');
  strokes = null;
  if (!useDial) dial.rest();
  gauge.hidden = !useDial;
  diagram.toggleAttribute('hidden',useDial);
  $('.ladder .total').hidden = useDial;
  $('#dial-mode').setAttribute('aria-pressed',String(useDial));
  $('#sequence-mode').setAttribute('aria-pressed',String(!useDial));
  replayLadder();
}
$('.views').hidden = false;
$('#dial-mode').addEventListener('click',()=>setView(true));
$('#sequence-mode').addEventListener('click',()=>setView(false));
setView(true);

function stage(index) {
  stages.forEach((node,i) => {
    if (index === i) node.setAttribute('aria-current','step');
    else node.removeAttribute('aria-current');
  });
}

function verdict(node,passed) {
  node.textContent = passed == null ? '· WAIT' : passed ? '✓ PASS' : '✕ FAIL';
  node.className = passed == null ? 'gray' : passed ? 'green' : 'red';
}

function show(index, playing = false) {
  const step = scenario.steps[index];
  $('#steps .progress')?.remove();
  controls.forEach((b,i) => {
    b.setAttribute('aria-pressed',String(i === index));
    if (playing && i === index) b.querySelector('.index').append(el('span','progress'));
    verdict(b.lastElementChild,playing && i >= index ? null : !failed(scenario.steps[i]));
  });
  const failure = scenario.steps.findIndex(failed);
  if (playing) $('#outcome').textContent = 'CHECKING STEP 0'+(index+1)+' · '+step.path;
  else if (failure < 0) $('#outcome').textContent = '✓ PASS · ALL STEPS';
  else $('#outcome').replaceChildren(el('span','red','✕ FAIL'),' STEP 0'+(failure+1)+' · '+scenario.steps[failure].path);
  $('#total').textContent = metric(step.total);
  const chart = waterfall(step.timings,step.total,{interactive:true});
  chart.classList.toggle('growing',playing);
  const focused = $('#phases').contains(document.activeElement) && document.activeElement.dataset.phase;
  $('#phases').replaceChildren(chart);
  if (focused) chart.querySelector('.'+focused).focus({preventScroll:true});
  highlight();
  const delta = step.total - step.baseline;
  $('#baseline').replaceChildren('Baseline '+metric(step.baseline),
    el('strong',delta>0?'accent':'green',signed(delta),delta>0?' SLOWER':delta<0?' FASTER':' UNCHANGED'));
  const checks = assertions(step).map(([test,passed]) => {
    const mark = el('span');
    verdict(mark,playing ? null : passed);
    return {row:el('li','',mark,el('code','',test)),mark,passed};
  });
  $('#assertions').replaceChildren(...checks.map(check=>check.row));
  $('#extracted').textContent = index || !playing ? scenario.extracted+' → [redacted]' : 'Pending';
  return checks;
}

function settle(index = scenario.steps.length-1) {
  cancelAnimationFrame(frame);
  demo.removeAttribute('data-stage');
  $('.instrument').removeAttribute('aria-busy');
  stage(-1);
  run.firstElementChild.textContent = 'Replay';
  $('#result').textContent = complete;
  show(index);
}

// One frame owner for the entire run. Replacing a step also discards its
// animated bars and ticks. Counters always end on the original fixture value.
function play() {
  cancelAnimationFrame(frame);
  if (motion.matches) return settle();
  $('.instrument').setAttribute('aria-busy','true');
  run.firstElementChild.textContent = 'Replay';
  let index = 0;
  function nextStep() {
    const step = scenario.steps[index];
    demo.dataset.stage = 'profile';
    stage(0);
    $('#result').textContent = 'STEP 0'+(index+1)+' · '+step.method+' '+step.path;
    const checks = show(index,true);
    const counters = [...demo.querySelectorAll('.phase')].map((row,i) => ({
      node:row.querySelector('.duration'), value:step.timings[row.dataset.phase], delay:i*cascade
    }));
    const assertAt = countTime + counters.at(-1).delay;
    const compareAt = assertAt + (checks.length-1)*tick + micro;
    const total = $('#total');
    const start = performance.now();
    let checked = 0;
    function advance(now) {
      const elapsed = Math.max(0, now-start);
      if (!checked) {
        let measured = 0;
        for (const {node,value,delay} of counters) {
          const progress = Math.max(0, Math.min(1, (elapsed-delay)/countTime));
          const current = Math.round(value*progress);
          const label = metric(current);
          if (node.textContent !== label) node.textContent = label;
          measured += current;
        }
        const label = metric(measured);
        if (total.textContent !== label) total.textContent = label;
      }
      while (checked < checks.length && elapsed >= assertAt+checked*tick) {
        if (!checked) {
          demo.dataset.stage = 'assert';
          stage(1);
        }
        const {mark,passed} = checks[checked++];
        verdict(mark,passed);
        mark.classList.add('ticked');
      }
      if (elapsed >= compareAt && demo.dataset.stage !== 'compare') {
        demo.dataset.stage = 'compare';
        stage(2);
        verdict(controls[index].lastElementChild,!failed(step));
        $('#extracted').textContent = scenario.extracted+' → [redacted]';
      }
      if (elapsed < compareAt + countTime) frame = requestAnimationFrame(advance);
      else if (++index < scenario.steps.length) nextStep();
      else settle();
    }
    advance(start);
  }
  nextStep();
}

function choose(animate = false) {
  cancelAnimationFrame(frame);
  if (pinned || preview) dial.rest();
  pinned = preview = null;
  scenario = scenarios[picker.selectedIndex];
  controls = scenario.steps.map((step,i) => {
    const node = button('',() => {
      settle(i);
      $('#result').textContent = 'STEP 0'+(i+1)+' · '+step.method+' '+step.path+' · '+metric(step.total);
    },'numeric');
    node.append(el('span','index','0'+(i+1)), el('code','endpoint',el('b','',step.method),' '+step.path),
      el('span','response',step.response.split(' ')[0]+' · '+metric(step.total)),el('span'));
    return node;
  });
  $('#steps').replaceChildren(...controls);
  if (animate) play();
  else {
    $('#result').textContent = complete;
    show(scenario.steps.length-1);
  }
}

scenarios.forEach((s,i) => picker.append(new Option(s.name,i)));
picker.addEventListener('change',()=>choose(true));
run.addEventListener('click',play);
choose();

$('#example-profile').append(waterfall(profileExample.timings,profileExample.total));
$('#example-history').append(strip(checkoutHistory));
for (const [key,label] of Object.entries(phaseNames)) {
  const phase = key.slice(0,-3);
  const delta = phase === 'total' ? order.total-order.baseline : order.timings[phase]-order.medians[phase];
  $('#diff').append(el('div','row numeric',label,el('span',delta>0?'accent':'',signed(delta))));
}

for (const selector of ['#pinger','#flowx']) $(selector).append(strip([]));
const switches = [...document.querySelectorAll('#compare button')];
switches.forEach((node,i) => node.addEventListener('click',() => {
  switches.forEach(b => b.setAttribute('aria-pressed',String(b===node)));
  const score = $('#score');
  const value = i ? '3' : '200';
  if (score.lastElementChild.textContent === value) return;
  const previous = score.lastElementChild;
  const current = el('span','',value);
  score.replaceChildren(current);
  if (!motion.matches) {
    previous.setAttribute('aria-hidden','true');
    previous.className = 'rolling-out';
    current.className = 'rolling-in';
    score.prepend(previous);
    previous.addEventListener('animationend',()=>previous.remove(),{once:true});
  }
  $('#kind').textContent = i ? 'WORKFLOW STEPS' : 'HTTP STATUS';
  $('#report').textContent = i
    ? 'FLOWX: 5 MEASURED PHASES · ASSERTION DIFF · ATOMIC SQLITE LOG'
    : 'BASIC PINGER: HTTP 200 OK · MISSED BROKEN CART STEP · NO PHASE TIMING';
}));

const tabs = [...document.querySelectorAll('[role=tab]')];
function selectTab(index) {
  underline(tabs[index]);
  tabs.forEach((tab,i) => {
    tab.tabIndex = i===index ? 0 : -1;
    tab.setAttribute('aria-selected',String(i===index));
    document.getElementById(tab.getAttribute('aria-controls')).hidden = i!==index;
  });
}
tabs.forEach((tab,i) => {
  tab.addEventListener('click',()=>selectTab(i));
  tab.addEventListener('keydown',event => {
    const keys = {ArrowRight:i+1, ArrowLeft:i-1, Home:0, End:tabs.length-1};
    if (!Object.hasOwn(keys,event.key)) return;
    event.preventDefault();
    const index = (keys[event.key]+tabs.length)%tabs.length;
    selectTab(index);
    tabs[index].focus();
  });
});
selectTab(0);

// Each explanation opens the same requests and checks in the workbench.
for (const [i,example] of scenarios.entries()) {
  const action = button('Run trace',()=>{
    picker.selectedIndex = i;
    choose(true);
    if (location.hash==='#demo') demo.scrollIntoView();
    else location.hash = 'demo';
    run.focus({preventScroll:true});
  },'try-trace');
  action.setAttribute('aria-label','Run trace for '+example.name);
  action.append(el('span','arrow','↑'));
  $('#case-'+i+' > div').append(action);
}
$('#case-3 > div').append(link('View sample status ↗','/sample','button try-trace'));

if ('IntersectionObserver' in window) {
  const links = [...document.querySelectorAll('#sections a')];
  const sections = new IntersectionObserver(entries=>{
    for (const entry of entries) {
      const anchor = links.find(a=>a.hash==='#'+entry.target.id);
      if (entry.isIntersecting) anchor.setAttribute('aria-current','location');
      else anchor.removeAttribute('aria-current');
    }
  },{rootMargin:'-28% 0px -60% 0px'});
  for (const anchor of links) sections.observe($(anchor.hash));
}

$('#copy').addEventListener('click',async () => {
  const source = $('#commands');
  const feedback = $('#copy-status');
  try {
    await navigator.clipboard.writeText(source.textContent);
  } catch {
    const selection = window.getSelection();
    selection.selectAllChildren(source);
    try {
      if (!document.execCommand('copy')) throw new Error();
      selection.removeAllRanges();
    } catch {
      feedback.textContent = 'Commands selected. Press Ctrl+C or ⌘C to copy.';
      return;
    }
  }
  feedback.textContent = 'Commands copied.';
});

// Observe each editorial unit once. Keep the default rendering fully visible
// until both the observer and the motion preference are known.
let reveals;
function revealBands() {
  if (motion.matches || !('IntersectionObserver' in window)) return;
  reveals = new IntersectionObserver(entries => {
    for (const {isIntersecting,target} of entries) {
      if (!isIntersecting) continue;
      target.classList.add('in-view');
      reveals.unobserve(target);
      // Newly selected tab panels should not replay the band's entrance.
      const entrances = target.getAnimations({subtree:true}).filter(a=>a.animationName === 'enter-band');
      Promise.allSettled(entrances.map(a=>a.finished)).then(()=>target.classList.remove('reveal'));
    }
  }, {rootMargin:'0px 0px -4% 0px'});
  const bands = '.ledger, .truth > .wrap, .chapter, #scenarios > .wrap, .records, #architecture, .closing > .wrap';
  for (const band of document.querySelectorAll(bands)) {
    band.classList.add('reveal');
    reveals.observe(band);
  }
  document.documentElement.classList.add('motion-ready');
}
revealBands();
motion.addEventListener('change',() => {
  if (!motion.matches) return;
  dial.focusPhase(preview || pinned);
  if (demo.dataset.stage) settle();
  reveals?.disconnect();
  document.documentElement.classList.remove('motion-ready');
  ladder.classList.remove('drawing');
  strokes = null;
  $('.rolling-out')?.remove();
  $('#score span').classList.remove('rolling-in');
});
