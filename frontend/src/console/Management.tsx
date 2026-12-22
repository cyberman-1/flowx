import { useState, type FormEvent } from 'react'
import { AnimatePresence } from 'motion/react'
import { LockKeyhole, Plus } from 'lucide-react'
import { api, type Incident, useResource } from '../shared/api'
import { date, Drawer, Loading, Notice, Switch, useTask } from '../shared/ui'
import { Timeline } from '../shared/History'

type Channel = {id:string;name:string;type:string;origin:string;enabled:boolean;hasSecret:boolean}
type Delivery = {
  id:string; channel_id:string; monitor_id:string; event_type:string; attempted_at:number
  status:string; error_message:string|null; http_status:number|null
}
type Window = {id:string;monitor_id:string|null;starts_at:number;ends_at:number;reason:string|null}
type Names = {name:string;id:string}[]

function useNames() {
  const names = useResource<Names>('monitors?fields=names')
  return {...names, map:new Map(names.data?.map(m => [m.id,m.name]))}
}

export function Incidents() {
  const [status,set] = useState('All')
  const [monitor,select] = useState('')
  const names = useNames()
  const params = new URLSearchParams()
  if (status !== 'All') params.set('status',status)
  if (monitor) params.set('monitor_id',monitor)
  const list = useResource<Incident[]>('incidents?'+params,15000)
  return <>
    <div className="page-head"><h1>Incidents</h1></div>
    <div className="section-head">
      <Switch label="Incident status" options={['All','Open','Resolved']} value={status} change={set}/>
      <label><select aria-label="Monitor" value={monitor} onChange={e => select(e.target.value)}>
        <option value="">All monitors</option>
        {names.data?.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>
    </div>
    <Notice {...list}/><Notice {...names}/>
    {list.data ? <Timeline events={list.data} names={names.map}/> : !list.error && <Loading/>}
  </>
}

type FormProps<T> = { current:T|null; close:()=>void; saved:()=>void }
function ChannelForm({current,close,saved}:FormProps<Channel>) {
  const task = useTask()
  const [kind,change] = useState(current?.type ?? 'webhook')
  function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const url = String(data.get('url')).trim()
    task.run(async () => {
      const secret = data.get('secret')
      const payload = {
        name:data.get('name'), type:kind, enabled:data.has('enabled'),
        url:url || undefined, secret:kind !== 'webhook' || data.has('clear') ? null : secret || undefined,
      }
      await api(current ? 'alert-channels/'+current.id : 'alert-channels',current ? 'PATCH' : 'POST',payload)
      saved()
    })
  }
  return <Drawer title={current ? 'Edit channel' : 'Add channel'} close={close}>
    <form className="editor form-stack" onSubmit={save}>
      <label>Channel name<input required name="name" maxLength={200} defaultValue={current?.name}/></label>
      <label>Channel type<select value={kind} onChange={e => change(e.target.value)}><option value="webhook">Webhook</option><option value="slack">Slack</option><option value="discord">Discord</option></select></label>
      <label>Webhook URL<input type="url" autoComplete="off" required={!current} name="url" placeholder={current ? 'Leave blank to keep ' + current.origin : 'HTTPS endpoint'}/></label>
      {kind === 'webhook' && <>
        <label>HMAC signing secret (optional)<input name="secret" type="password" autoComplete="new-password" placeholder={current?.hasSecret ? 'Leave blank to keep the saved secret' : ''}/></label>
        <p className="hint">Signing secrets are encrypted at rest.</p>
        {current?.hasSecret && <label className="check"><input name="clear" type="checkbox"/>Remove saved secret</label>}
      </>}
      <label className="check"><input type="checkbox" name="enabled" defaultChecked={current?.enabled ?? true}/>Enabled</label>
      <Notice error={task.error}/>
      <button className="btn primary" disabled={task.busy}>Save channel</button>
    </form>
  </Drawer>
}

function ChannelRow({channel,edit,refresh}:{channel:Channel;edit:()=>void;refresh:()=>void}) {
  const task = useTask()
  const [result,set] = useState('')
  const path = 'alert-channels/'+channel.id
  function test() {
    set('')
    task.run(async () => {
      const response = await api<{httpStatus:number}>(path+'/test','POST',{})
      set('Test sent · HTTP ' + response.httpStatus)
    })
  }
  return <article className="management-row">
    <div>
      <div className="stamp">{channel.type} · {channel.enabled ? 'Enabled' : 'Disabled'}</div>
      <h3>{channel.name}</h3><p className="hint">{channel.origin}</p>
      {channel.hasSecret && <span className="seal"><LockKeyhole size={13}/>Secret encrypted at rest</span>}
      <div role="status" className="text-pass text-sm">{task.busy ? 'Working…' : result}</div>
      <Notice error={task.error}/>
    </div>
    <div className="actions">
      <button className="btn small inverse" disabled={task.busy} onClick={test}>Send Test</button>
      <button className="btn small" disabled={task.busy} onClick={edit}>Edit</button>
      <button className="btn small danger" disabled={task.busy} onClick={() => {
        if (confirm('Delete '+channel.name+'?')) task.run(async () => {await api(path,'DELETE');refresh()})
      }}>Delete</button>
    </div>
  </article>
}
export function Channels() {
  const list = useResource<Channel[]>('alert-channels')
  const deliveries = useResource<Delivery[]>('alert-deliveries',15000)
  const names = useNames()
  const [current,edit] = useState<Channel|null>()
  const close = () => edit(undefined)
  return <>
    <div className="page-head"><h1>Alert channels</h1><button className="btn primary" onClick={() => edit(null)}><Plus size={18}/>Add channel</button></div>
    <Notice {...list}/>
    {list.data ? list.data.length ? list.data.map(c => <ChannelRow key={c.id} channel={c} edit={() => edit(c)} refresh={list.refresh}/>)
      : <p className="empty">Add a webhook, Slack or Discord channel to receive incident alerts.</p> : !list.error && <Loading/>}
    <div className="section-head"><h2>Delivery history</h2></div>
    <Notice {...deliveries}/><Notice {...names}/>
    {!deliveries.data?.length && !deliveries.error && (deliveries.data ? <p className="empty">No delivery attempts recorded.</p> : <Loading/>)}
    {deliveries.data?.map(d => <article key={d.id} className="management-row">
      <div><span className={'stamp '+(d.status==='FAILED' ? 'text-danger' : '')}>{d.status} {d.http_status}</span>
        <p>{names.map.get(d.monitor_id)} · {d.event_type.replaceAll('_',' ').toLowerCase()} · {list.data?.find(c => c.id === d.channel_id)?.name ?? 'Unavailable channel'}</p>
        <p className="hint">{d.error_message}</p>
      </div><span className="hint">{date(d.attempted_at)}</span>
    </article>)}
    <AnimatePresence>{current !== undefined && <ChannelForm current={current} close={close} saved={() => { close(); list.refresh() }}/> }</AnimatePresence>
  </>
}

function local(n?:number) {
  if (n == null) return ''
  const d = new Date(n)
  return new Date(n - d.getTimezoneOffset()*60000).toISOString().slice(0,-1)
}
function WindowForm({current,close,saved,monitors}:FormProps<Window> & {monitors:Names}) {
  const task = useTask()
  function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const starts_at = new Date(String(form.get('start'))).getTime()
    const ends_at = new Date(String(form.get('end'))).getTime()
    task.run(async () => {
      if (!(ends_at > starts_at)) throw new Error('End time must be later than start time.')
      await api(current ? 'maintenance-windows/'+current.id : 'maintenance-windows', current ? 'PATCH' : 'POST',
        {starts_at,ends_at,monitor_id:form.get('monitor') || null,reason:form.get('reason') || null})
      saved()
    })
  }
  return <Drawer title={current ? 'Edit window' : 'Schedule maintenance'} close={close}>
    <form className="editor form-stack" onSubmit={save}>
      <label>Applies to<select name="monitor" defaultValue={current?.monitor_id ?? ''}>
        <option value="">Entire workspace</option>{monitors.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>
      <label>Starts (local time)<input type="datetime-local" name="start" step="any" required defaultValue={local(current?.starts_at)}/></label>
      <label>Ends (local time)<input type="datetime-local" name="end" step="any" required defaultValue={local(current?.ends_at)}/></label>
      <label>Reason (optional)<textarea name="reason" defaultValue={current?.reason ?? ''}/></label>
      <Notice error={task.error}/>
      <button className="btn primary" disabled={task.busy}>Save window</button>
    </form>
  </Drawer>
}
export function Maintenance() {
  const [current,edit] = useState<Window|null>()
  const names = useNames()
  const list = useResource<Window[]>('maintenance-windows',30000)
  const task = useTask()
  const close = () => edit(undefined)
  return <>
    <div className="page-head"><h1>Maintenance</h1><button className="btn primary" disabled={!names.data} onClick={() => edit(null)}><Plus size={18}/>Schedule window</button></div>
    <p className="text-secondary mb-8">Checks and incidents continue during maintenance. Alert delivery is suppressed.</p>
    <Notice {...list}/><Notice {...names}/><Notice error={task.error}/>
    {list.data ? list.data.length ? list.data.map(w => <article key={w.id} className="management-row">
      <div>
        <span className="stamp">{Date.now() < w.starts_at ? 'Scheduled' : Date.now() >= w.ends_at ? 'Ended' : 'Active'}</span>
        <h3>{w.monitor_id ? names.map.get(w.monitor_id) : 'Entire workspace'}</h3>
        <p className="hint">{date(w.starts_at)} → {date(w.ends_at)}</p><p>{w.reason}</p>
      </div>
      <div className="actions"><button className="btn small" disabled={!names.data} onClick={() => edit(w)}>Edit</button>
        <button className="btn small danger" disabled={task.busy} onClick={() => {
          if (confirm('Delete this maintenance window?')) task.run(async () => {await api('maintenance-windows/'+w.id,'DELETE');list.refresh()})
        }}>Delete</button>
      </div>
    </article>) : <p className="empty">No maintenance windows scheduled.</p> : !list.error && <Loading/>}
    <AnimatePresence>{names.data && current !== undefined && <WindowForm monitors={names.data} current={current} close={close} saved={() => {close();list.refresh()}}/>}</AnimatePresence>
  </>
}
