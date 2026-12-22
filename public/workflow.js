import { button, el, request } from './shared.js';

let serial = 0;
function field(label, initial = '', type = 'text', optional = false) {
  const input = el(Array.isArray(type) ? 'select' : type === 'textarea' ? type : 'input');
  if (Array.isArray(type)) {
    for (const item of type) {
      const [key,text] = Array.isArray(item) ? item : [item,item];
      input.append(new Option(text,key));
    }
  } else if (type !== 'textarea') input.type = type;
  input.id = 'rule-' + ++serial;
  const caption = el('label','',label);
  caption.htmlFor = input.id;
  if (type === 'checkbox') input.checked = Boolean(initial);
  else {
    input.required = !optional;
    input.value = initial;
  }
  if (type === 'number') input.min = 1;
  if (type === 'text' && !optional) input.pattern = '.*\\S.*';
  const wrap = type === 'checkbox' ? el('div','check',input,caption) : el('div','field',caption,input);
  return {wrap,input,read:() => type === 'checkbox' ? input.checked : input.value};
}

function parse(text, label) {
  try { return JSON.parse(text); }
  catch { throw new Error('Enter valid JSON for ' + label + '.'); }
}

const assertionTypes = [
  ['status','Status code'],['json_path_exists','JSON path exists'],['json_path_equals','JSON path equals'],
  ['header_contains','Header contains'],['max_latency_ms','Max latency (ms)']
];

function assertion(rule = {type:'status',min:200,max:200}) {
  const type = field('Assertion',rule.type,assertionTypes);
  const fields = el('div','rule-fields');
  let collect;
  function configure(value = {}) {
    const kind = type.read();
    const key = kind === 'header_contains' ? field('Header',value.name)
      : kind.startsWith('json_') ? field('JSON path',value.path) : null;
    let expected;
    if (kind === 'status') {
      expected = field('Code or range',value.min === value.max ? value.min ?? 200 : value.min+'-'+value.max);
      expected.input.pattern = '[1-5][0-9]{2}(-[1-5][0-9]{2})?';
      expected.input.title = 'Use 200 or 200-299';
    }
    if (kind === 'max_latency_ms') {
      expected = field('Limit (ms)',value.value ?? 5000,'number');
      expected.input.min = 0;
      expected.input.step = 'any';
    }
    if (kind === 'json_path_equals') {
      expected = field('Value (JSON)',JSON.stringify(value.value));
      expected.input.placeholder = '"paid" or true';
    }
    if (kind === 'header_contains') expected = field('Contains',value.value);
    fields.replaceChildren(...[key,expected].filter(Boolean).map(f=>f.wrap));
    collect = () => {
      if (kind === 'status') {
        const [min,max=min] = expected.read().split('-').map(Number);
        if (min > max) throw new Error('The status range must start with the lower code.');
        return {type:kind,min,max};
      }
      if (kind === 'max_latency_ms') return {type:kind,value:Number(expected.read())};
      if (kind === 'header_contains') return {type:kind,name:key.read().trim(),value:expected.read()};
      const result = {type:kind,path:key.read().trim()};
      if (expected) result.value = parse(expected.read(),'the expected value');
      return result;
    };
  }
  configure(rule);
  type.input.addEventListener('change',()=>configure());
  return {nodes:[type.wrap,fields],read:()=>collect()};
}

function extraction([name,rule] = ['',{}]) {
  const key = field('Variable',name);
  const path = field('JSON path',typeof rule === 'string' ? rule : rule.path);
  const secret = field('Secret',rule.secret ?? !name,'checkbox');
  const required = field('Required',rule.required !== false,'checkbox');
  return {nodes:[key.wrap,path.wrap,secret.wrap,required.wrap],
    read:()=>[key.read().trim(),{path:path.read().trim(),secret:secret.read(),required:required.read()}]};
}

function ruleSet(title, label, build, initial) {
  const items = new Map();
  const rows = el('div','rules');
  function add(value) {
    const item = build(value);
    const remove = button('×',()=>{ items.delete(row); row.remove(); plus.focus(); },'quiet icon');
    remove.setAttribute('aria-label','Remove ' + label);
    const row = el('div','rule',...item.nodes,remove);
    rows.append(row);
    items.set(row,item);
    if (!value) row.querySelector('input,select').focus();
  }
  const plus = button('+ Add ' + label,()=>add(),'quiet');
  initial.forEach(add);
  return {wrap:el('section','rule-set',el('div','row',el('h3','',title),plus),rows),
    read:()=>[...items.values()].map(item=>item.read())};
}

function stepCard(source, change) {
  const name = field('Step name',source.name,'text',true);
  const method = field('Method',source.method ?? 'GET',['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']);
  const url = field('URL',source.url);
  url.input.placeholder = 'Enter the full request URL';
  url.input.classList.add('numeric');
  method.input.classList.add('numeric');
  url.input.inputMode = 'url';
  url.input.spellcheck = false;
  name.input.maxLength = 200;
  const headers = field('Headers (JSON)',JSON.stringify(source.headers ?? {},null,2),'textarea',true);
  const body = field('Body (text or JSON)',source.body,'textarea',true);
  const timeout = field('Timeout (ms)',source.timeoutMs ?? 10000,'number');
  timeout.input.max = 60000;
  const extracts = ruleSet('Extract variables','variable',extraction,Object.entries(source.extract ?? {}));
  const assertions = ruleSet('Assertions','assertion',assertion,source.assertions ?? [
    {type:'status',min:200,max:200},{type:'max_latency_ms',value:5000}
  ]);
  const heading = el('h3');
  heading.id = 'step-' + ++serial;
  const up = button('↑',()=>change(card,-1),'move');
  const down = button('↓',()=>change(card,1),'move');
  const remove = button('Remove',()=>change(card,0),'quiet danger-text');
  const advanced = el('details','request-fields',el('summary','','Headers, body and timeout'),
    headers.wrap,body.wrap,timeout.wrap);
  const card = el('section','step-card',el('div','row step-head',heading,el('div','actions',up,down,remove)),name.wrap,
    el('div','request-line',method.wrap,url.wrap), advanced,extracts.wrap,assertions.wrap);
  card.setAttribute('aria-labelledby',heading.id);
  return {
    card, focus:()=>name.input.focus(),
    number(i,count) {
      heading.textContent = 'Step ' + (i+1);
      card.dataset.step = String(i+1).padStart(2,'0');
      for (const [node,label] of [[up,'Move up'],[down,'Move down'],[remove,'Remove']]) {
        node.title = label;
        node.setAttribute('aria-label',label + ' step ' + (i+1));
      }
      name.input.placeholder = heading.textContent;
      up.disabled = i===0;
      down.disabled = i===count-1;
      remove.disabled = count===1;
    },
    read(i) {
      const address = url.read().trim();
      if (address && (!URL.canParse(address) || !/^https?:\/\//i.test(address) ||
          new URL(address).username || new URL(address).password)) {
        throw new Error('Enter an HTTP or HTTPS URL without embedded credentials.');
      }
      const vars = extracts.read();
      if (new Set(vars.map(([key])=>key)).size !== vars.length) throw new Error('Use unique variable names in each step.');
      const text = body.read();
      const values = parse(headers.read() || '{}','request headers');
      if (!values || Array.isArray(values) || typeof values !== 'object' ||
          !Object.values(values).every(v=>typeof v==='string')) {
        throw new Error('Enter headers as a JSON object with text values.');
      }
      if (source.url && url.read().trim() !== source.url) {
        if (url.read().includes('?[redacted]')) throw new Error('Replace the masked query when changing the URL.');
        const retained = text === '[redacted]' || Object.values(values).includes('[redacted]');
        if (retained && new URL(url.read()).origin !== new URL(source.url).origin) {
          throw new Error('Replace masked headers and body before changing the destination.');
        }
      }
      const parsed = /^[\s]*[\[{]/.test(text) && !text.trim().startsWith('{{') && text !== '[redacted]'
        ? parse(text,'the request body') : text || undefined;
      return {sourceIndex:source.sourceIndex, name:name.read().trim() || 'Step ' + (i+1),method:method.read(),
        url:address,timeoutMs:Number(timeout.read()),headers:values,
        body:parsed,extract:Object.fromEntries(vars),assertions:assertions.read()};
    }
  };
}

export async function openWorkflow(m, editor) {
  const path = m ? 'monitors/' + m.id : 'monitors';
  const {steps} = m ? await request(path+'/workflow') : {steps:[{}]};
  const name = field('Service name',m?.name);
  name.input.maxLength = 200;
  const interval = field('Interval (seconds)',m?.intervalSeconds ?? 30,'number');
  interval.input.max = 31536000;
  const threshold = field('Failure threshold',m?.failure_threshold ?? 1,'number');
  const published = field('Show on public status page',m?.is_public,'checkbox');
  const general = el('div','settings',name.wrap,interval.wrap,threshold.wrap,published.wrap);
  const list = el('div','builder');
  const cards = steps.map(step=>stepCard(step,change));
  const add = button('+ Add step',()=>{
    const step = stepCard({},change);
    cards.push(step);
    update();
    step.focus();
  },'add-step');
  function update() {
    list.replaceChildren(...cards.map(({card})=>card));
    cards.forEach((item,i)=>item.number(i,cards.length));
    add.disabled = cards.length>=20;
  }
  function change(card,offset) {
    const i = cards.findIndex(item=>item.card===card);
    const [item] = cards.splice(i,1);
    if (offset) cards.splice(i+offset,0,item);
    update();
    cards[Math.min(i+offset,cards.length-1)].focus();
  }
  function config() {
    const steps = cards.map((item,i)=>{
      try { return item.read(i); }
      catch (error) { throw new Error('Step '+(i+1)+' · '+error.message); }
    });
    return {name:name.read().trim(),intervalSeconds:Number(interval.read()),failure_threshold:Number(threshold.read()),
      is_public:published.read(),steps};
  }
  const preview = el('pre');
  const inspect = el('details','inspect',el('summary','','JSON preview',el('span','muted','Sensitive inputs masked')),preview);
  function refresh() {
    if (!inspect.open) return;
    try {
      const data = config();
      for (const step of data.steps) {
        step.url = step.url.replace(/[?#].*$/,'?[redacted]');
        if (step.body !== undefined) step.body = '[redacted]';
        for (const key of Object.keys(step.headers)) step.headers[key] = '[redacted]';
      }
      preview.textContent = JSON.stringify(data,null,2);
    } catch (error) { preview.textContent = error.message; }
  }
  inspect.addEventListener('toggle',()=>{
    refresh();
    if (inspect.open) inspect.scrollIntoView({block:'nearest'});
  });
  const wrap = el('div','workflow',general, el('div','stack',el('h3','','Workflow steps'),
    el('p','muted','Reference extracted values with ',el('code','','{{variable}}'),' in later requests. Logs mask these values.')),
    m ? el('p','muted','Keep [redacted] to reuse a stored query, header or body. Replace it to change the value.') : null,
    list,add,inspect);
  wrap.addEventListener('invalid',event=>{
    const section = event.target.closest('details');
    if (section) section.open = true;
  },true);
  wrap.addEventListener('input',refresh);
  wrap.addEventListener('click',()=>queueMicrotask(refresh));
  update();
  editor(m ? 'Edit workflow' : 'New monitor',[wrap],m ? 'Save changes' : 'Create monitor',async () => {
    await request(path,m ? 'PATCH' : 'POST',config());
    return m ? 'Workflow updated.' : 'Monitor created.';
  },false,true);
}
