import { useState, type FormEvent } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react'
import { api, type Monitor, useResource } from '../shared/api'
import { Drawer, Loading, Notice, spring, useTask } from '../shared/ui'

const methods = ['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']
const rules = ['status','header_contains','json_path_exists','json_path_equals','max_latency_ms'] as const
type Kind = typeof rules[number]
type Rule = {type: Kind; min?: number; max?: number; path?: string; name?: string; value?: unknown}
type Extraction = {path:string; required?:boolean; secret?:boolean}
type Source = {
  sourceIndex?:number; name:string; url:string; method:string; timeoutMs?:number
  headers: Record<string,string>; body?:string; extract:Record<string,string | Extraction>; assertions:Rule[]
}
const uid = () => crypto.randomUUID()
function draft(source?: Source) {
  const assertions: Rule[] = source?.assertions ?? [{type:'status',min:200,max:200},{type:'max_latency_ms',value:5000}]
  return {
    id:uid(), sourceIndex:source?.sourceIndex, name:source?.name ?? '', url:source?.url ?? '',
    method:source?.method ?? 'GET', timeout:String(source?.timeoutMs ?? 10000), body:source?.body ?? '',
    headers:Object.entries(source?.headers ?? {}).map(([name,value]) => ({id:uid(),name,value})),
    extract:Object.entries(source?.extract ?? {}).map(([name,rule]) => {
      const obj = typeof rule === 'string' ? {path:rule} : rule
      return {id:uid(),name,path:obj.path,required:obj.required !== false,secret:!!obj.secret}
    }),
    assertions:assertions.map(a => ({id:uid(),type:a.type,target:a.name ?? a.path ?? '',
      value:a.type === 'status' ? a.min === a.max ? String(a.min) : a.min+'-'+a.max :
        a.type === 'json_path_equals' ? JSON.stringify(a.value) : String(a.value ?? '')})),
  }
}
type Step = ReturnType<typeof draft>

function parseValue(value:string) {
  try { return JSON.parse(value) as unknown } catch { return value }
}

function serialize(step:Step,index:number) {
  const {sourceIndex,method,url,timeout,body} = step
  return {
    sourceIndex, name:step.name.trim() || 'Step ' + (index+1), method, url:url.trim(), timeoutMs:Number(timeout),
    body:body === '' ? undefined : /^[\s]*[\[{]/.test(body) ? parseValue(body) : body,
    headers:Object.fromEntries(step.headers.map(h => [h.name.trim(),h.value])),
    extract:Object.fromEntries(step.extract.map(({name,path,secret,required}) => [name.trim(),{path,secret,required}])),
    assertions:step.assertions.map(({type,target,value}) => {
      switch (type) {
        case 'status': return {type,value:value.includes('-') ? value.trim() : Number(value)}
        case 'header_contains': return {type,name:target,value}
        case 'json_path_exists': return {type,path:target}
        case 'json_path_equals': return {type,path:target,value:parseValue(value)}
        case 'max_latency_ms': return {type,value:Number(value)}
      }
    })
  }
}

function Remove({label,click}:{label:string;click:()=>void}) {
  return <button type="button" aria-label={'Remove '+label} className="icon-button" onClick={click}><X size={16}/></button>
}

function StepFields({step,update}: {step:Step; update:(patch:Partial<Step>)=>void}) {
  const {headers,extract,assertions} = step
  return <>
    <div className="form-grid">
      <label>Step name<input value={step.name} maxLength={200} placeholder="Optional" onChange={e => update({name:e.target.value})}/></label>
      <label>Timeout (ms)<input type="number" min="1" max="60000" required value={step.timeout} onChange={e => update({timeout:e.target.value})}/></label>
    </div>
    <div className="request-line">
      <label>Method<select value={step.method} onChange={e => update({method:e.target.value})}>{methods.map(m => <option key={m}>{m}</option>)}</select></label>
      <label>URL<input required type="url" placeholder="https://api.example.org/orders" value={step.url} onChange={e => update({url:e.target.value})}/></label>
    </div>
    <div className="subhead"><b>Headers</b><button type="button" onClick={() => update({headers:[...headers,{id:uid(),name:'',value:''}]})}>+ Add header</button></div>
    {headers.map((h,i) => {
      function change(patch:Partial<typeof h>) { update({headers:headers.with(i,{...h,...patch})}) }
      return <div key={h.id} className="pair">
        <input required aria-label="Header name" placeholder="Name" value={h.name} onChange={e => change({name:e.target.value})}/>
        <input aria-label="Header value" autoComplete="off" placeholder="Value" value={h.value} onChange={e => change({value:e.target.value})}/>
        <Remove label="header" click={() => update({headers:headers.filter(v => v !== h)})}/>
      </div>
    })}
    <label>Body<textarea rows={2} value={step.body} placeholder="JSON or plain text" onChange={e => update({body:e.target.value})}/></label>
    <div className="subhead"><b>Extract variables</b><button type="button" onClick={() => update({extract:[...extract,{id:uid(),name:'',path:'',secret:true,required:true}]})}>+ Add variable</button></div>
    {extract.map((item,i) => {
      function change(patch:Partial<typeof item>) { update({extract:extract.with(i,{...item,...patch})}) }
      return <div key={item.id}>
        <div className="pair">
          <input required aria-label="Variable name" placeholder="auth_token" value={item.name} onChange={e => change({name:e.target.value})}/>
          <input required aria-label="Extraction path" placeholder="$.token" value={item.path} onChange={e => change({path:e.target.value})}/>
          <Remove label="variable" click={() => update({extract:extract.filter(v => v !== item)})}/>
        </div>
        <div className="actions mt-3">
          <label className="check"><input type="checkbox" checked={item.secret} onChange={e => change({secret:e.target.checked})}/>Secret</label>
          <label className="check"><input type="checkbox" checked={item.required} onChange={e => change({required:e.target.checked})}/>Required</label>
        </div>
      </div>
    })}
    <p className="hint">Use <code>{'{{auth_token}}'}</code> in later steps. History hides extracted values.</p>
    <div className="subhead"><b>Assertions</b><button type="button" onClick={() => update({assertions:[...assertions,{id:uid(),type:'json_path_exists',target:'',value:''}]})}>+ Add assertion</button></div>
    {assertions.map((rule,i) => {
      const {type,target,value} = rule
      function change(patch:Partial<typeof rule>) { update({assertions:assertions.with(i,{...rule,...patch})}) }
      return <div key={rule.id} className="assertion">
        <select aria-label="Assertion type" value={type} onChange={e => change({type:e.target.value as Kind,value:'',target:''})}>
          {rules.map(k => <option key={k}>{k}</option>)}
        </select>
        <div className="flex min-w-0 gap-2">
          {(type === 'header_contains' || type.startsWith('json')) && <input required aria-label="Assertion target"
            placeholder={type === 'header_contains' ? 'Header' : '$.path'} value={target} onChange={e => change({target:e.target.value})}/>}
          {type !== 'json_path_exists' && <input required aria-label="Expected value" type={type === 'max_latency_ms' ? 'number' : 'text'}
            min="0" step="any" placeholder={type === 'status' ? '200 or 200-299' : 'Value'} value={value} onChange={e => change({value:e.target.value})}/>}
        </div>
        <Remove label="assertion" click={() => update({assertions:assertions.filter(v => v !== rule)})}/>
      </div>
    })}
    <p className="hint">Defaults are HTTP 200 and a 5,000 ms limit. Use quotes for literal JSON strings.</p>
  </>
}

type Props = { monitor: Monitor | null; close: () => void; saved: () => void }
function Workflow({monitor, sources, saved,close}: Props & {sources?:Source[]}) {
  const [steps, set] = useState(() => sources?.map(draft) ?? [draft()])
  const [name, rename] = useState(monitor?.name ?? '')
  const [interval, schedule] = useState(String(monitor?.intervalSeconds ?? 30))
  const [threshold, setThreshold] = useState(String(monitor?.failure_threshold ?? 1))
  const [isPaused,pause] = useState(monitor?.isPaused ?? false)
  const [publish,share] = useState(monitor?.is_public ?? false)
  const [inspect,show] = useState(false)
  const reduce = useReducedMotion()
  const task = useTask()
  const payload = {name,intervalSeconds:Number(interval),failure_threshold:Number(threshold),isPaused,is_public:publish,steps:steps.map(serialize)}
  function submit(e:FormEvent) {
    e.preventDefault()
    task.run(async () => {
      for (const [index,step] of steps.entries()) {
        if (!/^https?:\/\//i.test(step.url)) throw new Error('Step '+(index+1)+' needs an HTTP or HTTPS URL.')
        const keys = step.headers.map(h => h.name.trim().toLowerCase())
        if (new Set(keys).size !== keys.length || Object.keys(payload.steps[index].extract).length !== step.extract.length) throw new Error('Use unique header and variable names in step '+(index+1)+'.')
      }
      await api(monitor ? 'monitors/' + monitor.id : 'monitors', monitor ? 'PATCH' : 'POST', payload)
      saved()
    })
  }
  function move(index:number,to:number) {
    set(steps.with(index,steps[to]).with(to,steps[index]))
  }
  return <form className="editor" onSubmit={submit}>
    <fieldset disabled={task.busy} className="form-stack">
      <label>Monitor name<input autoComplete="off" maxLength={200} required value={name} onChange={e => rename(e.target.value)}/></label>
      <div className="form-grid">
        <label>Interval (seconds)<input type="number" min={1} max={31536000} required value={interval} onChange={e => schedule(e.target.value)}/></label>
        <label>Failures before alert<input type="number" min={1} required value={threshold} onChange={e => setThreshold(e.target.value)}/></label>
      </div>
      <div className="actions">
        <label className="check"><input type="checkbox" checked={isPaused} onChange={e => pause(e.target.checked)}/>Paused</label>
        <label className="check"><input type="checkbox" checked={publish} onChange={e => share(e.target.checked)}/>Publish on public status page</label>
      </div>
      {monitor && <p className="hint">Leave [redacted] unchanged to retain a stored value. Replace masked inputs before changing the origin.</p>}
      <AnimatePresence initial={false}>
        {steps.map((s,i) => <motion.section key={s.id} layout={reduce ? false : 'position'} transition={spring}
          initial={reduce ? false : {opacity:0,y:12}} animate={{opacity:1,y:0}} exit={reduce ? undefined : {opacity:0,y:-10}} className="editor-step">
          <div className="subhead">
            <h3>Step {i+1}</h3>
            <div className="flex">
              <button type="button" className="icon-button" aria-label="Move up" title="Move up" disabled={!i} onClick={() => move(i,i-1)}><ArrowUp size={17}/></button>
              <button type="button" className="icon-button" aria-label="Move down" title="Move down" disabled={i === steps.length-1} onClick={() => move(i,i+1)}><ArrowDown size={17}/></button>
              <button type="button" className="icon-button" aria-label="Remove step" disabled={steps.length === 1} onClick={() => set(steps.filter(v => v !== s))}><Trash2 size={16}/></button>
            </div>
          </div>
          <StepFields step={s} update={patch => set(steps.with(i,{...s,...patch}))}/>
        </motion.section>)}
      </AnimatePresence>
      <div className="actions">
        <button type="button" className="btn small" disabled={steps.length >= 20} onClick={() => set([...steps,draft()])}><Plus size={16}/>Add step</button>
        <button type="button" className="btn small" aria-expanded={inspect} onClick={() => show(!inspect)}>Inspect JSON</button>
      </div>
      {inspect && <pre className="inspect">{JSON.stringify(payload,null,2)}</pre>}
    </fieldset>
    <div className="editor-footer">
      <Notice error={task.error}/>
      <div className="actions"><button className="btn primary" disabled={task.busy}>{task.busy ? 'Saving…' : monitor ? 'Save changes' : 'Create monitor'}</button>
        <button type="button" className="btn" onClick={close}>Cancel</button></div>
    </div>
  </form>
}

export default function Editor(props:Props) {
  const {monitor,close} = props
  const workflow = useResource<{steps:Source[]}>(monitor ? 'monitors/'+monitor.id+'/workflow' : null)
  return <Drawer title={monitor ? 'Edit monitor' : 'Create monitor'} close={close}>
    <Notice {...workflow}/>
    {(!monitor || workflow.data) ? <Workflow {...props} sources={workflow.data?.steps}/> : !workflow.error && <Loading/>}
  </Drawer>
}
