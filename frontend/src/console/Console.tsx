import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowUpRight, Bell, CalendarClock, CircleAlert, LayoutDashboard, LogOut, Menu, Moon, Plus, RefreshCw, Search, Sun } from 'lucide-react'
import { api, type Fleet, type Identity, type Monitor, useResource } from '../shared/api'
import { Brand, date, Drawer, Loading, ms, Notice, percent, spring, statusOf, Switch, useTask, useTitle } from '../shared/ui'
import { Health, History } from '../shared/History'
import { Channels, Incidents, Maintenance } from './Management'
import { Controls, Metrics, type MonitorActions } from './MonitorControls'
import Diagnostics from './Diagnostics'
import Editor from './Editor'

const pages = [
  {key:'overview',label:'Overview',icon:LayoutDashboard},
  {key:'incidents',label:'Incidents',icon:CircleAlert},
  {key:'channels',label:'Alert Channels',icon:Bell},
  {key:'maintenance',label:'Maintenance',icon:CalendarClock},
]
const filters = ['All','Down','Regressed','Healthy','No data','Stale','Paused']
function Overview({edit,refresh,version}: MonitorActions & {version:number}) {
  const fleet = useResource<Fleet>('monitors?summary=true&range=24h',15000,version)
  const [filter, setFilter] = useState('All')
  const [search,setSearch] = useState('')
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    function focus(e: KeyboardEvent) {
      if (e.key !== '/' || e.altKey || e.ctrlKey || e.metaKey || document.querySelector('dialog[open]')) return
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return
      e.preventDefault()
      input.current?.focus()
    }
    document.addEventListener('keydown', focus)
    return () => document.removeEventListener('keydown',focus)
  },[])
  const data = fleet.data
  const all = data?.monitors ?? []
  const rows = all.filter(m => (filter === 'All' || statusOf(m) === filter) &&
    (m.name + ' ' + m.targetUrl).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b) => filters.indexOf(statusOf(a)) - filters.indexOf(statusOf(b)))
  const count = (state:string) => all.filter(m => statusOf(m) === state).length
  return <>
    <div className="page-head"><h1>Overview</h1><button type="button" className="btn primary" onClick={() => edit(null)}><Plus size={17}/>Create monitor</button></div>
    <Notice {...fleet}/>
    {!data && !fleet.error && <Loading/>}
    {data && <>
      <Metrics metrics={[[ 'Down',count('Down') ],['Regressed',count('Regressed')],['Healthy',count('Healthy')],['No data',count('No data')],
        ['Fleet P95',ms(data.fleetP95Ms)],['Fleet P99',ms(data.fleetP99Ms)]]}/>
      <div className="flex justify-between items-center gap-4 flex-wrap">
        <span className="stamp">Last 24h · {count('Paused')} paused · {count('Stale')} stale</span>
        <button type="button" className="icon-button" onClick={fleet.refresh}><RefreshCw size={15}/>Refresh</button>
      </div>
      <div className="section-head filters">
        <Switch label="Monitor status" options={filters} value={filter} change={setFilter}/>
        <label className="search"><Search size={16}/><input type="search" placeholder="Search monitors" aria-label="Search monitors" ref={input}
          value={search} onChange={e => setSearch(e.target.value)}/><kbd>/</kbd></label>
      </div>
      {!all.length ? <div className="empty"><h2>No monitors yet.</h2><p>Create a monitor to start recording checks for this workspace.</p></div>
        : !rows.length ? <div className="empty">No monitors match. <button type="button" className="underline" onClick={() => { setFilter('All'); setSearch('') }}>Clear filters</button></div>
        : rows.map(m => <article className="monitor-row" key={m.id}>
          <div><Health monitor={m}/><h2><Link to={'/console/monitors/' + m.id}>{m.name}</Link></h2>
            <span className="text-xs font-mono text-muted">{m.method} · {m.stepCount} {m.stepCount === 1 ? 'step' : 'steps'} · Every {m.intervalSeconds}s</span>
          </div>
          <div><History states={m.recentRuns}/><div className="stamp">{m.recentRuns.length} of 24 runs</div></div>
          <div className="font-mono text-sm"><b>{ms(m.analytics.latestMs)}</b><p>{percent(m.analytics.uptimePercent)}</p><span className="stamp">24h uptime</span></div>
          <Controls monitor={m} edit={edit} refresh={refresh}/>
          <small className="checked">Last checked · {date(m.lastCheckedAt)}{m.regression.detected && ' · Regression detected'}</small>
        </article>)}
    </>}
  </>
}

export default function Console() {
  const {id} = useParams()
  const [params] = useSearchParams()
  const page = pages.find(p => p.key === params.get('view')) ?? pages[0]
  useTitle(id ? 'Monitor diagnostics' : page.label)
  const identity = useResource<Identity>('auth/me')
  const [dark,setDark] = useState(() => {
    try { return localStorage.getItem('flowx-theme') === 'dark' }
    catch { return document.documentElement.dataset.theme === 'dark' }
  })
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  const [menu, open] = useState(false)
  const [editing, edit] = useState<Monitor | null | undefined>()
  const [version, set] = useState(0)
  const refresh = () => set(v => v+1)
  const reduce = useReducedMotion()
  const logout = useTask()
  function theme() {
    const next = dark ? 'light' : 'dark'
    setDark(!dark)
    try { localStorage.setItem('flowx-theme',next) } catch { /* Storage is optional. */ }
  }
  useEffect(() => {
    const wide = matchMedia('(min-width:900px)')
    const close = () => { if (wide.matches) open(false) }
    wide.addEventListener('change',close)
    return () => wide.removeEventListener('change',close)
  },[])
  if (!identity.data) return <div className="wrap py-16">{identity.error ? <Notice {...identity}/> : <Loading/>}</div>
  const {workspace,user} = identity.data
  const links = <div className="rail-body">
    <Brand/>
    <div className="workspace"><span className="stamp">Workspace</span><b>{workspace.name}</b></div>
    <nav aria-label="Console">
      {pages.map(({key, label,icon:Icon}) => <Link key={key} to={key === 'overview' ? '/console' : '/console?view='+key}
        aria-current={page.key === key ? 'page' : undefined} onClick={() => open(false)}>
        {page.key === key && <motion.span layoutId={reduce ? undefined : 'rail-' + (menu ? 'mobile' : 'desktop')} transition={spring}/>}
        <Icon size={18}/>{label}
      </Link>)}
      <a href={'/status/'+workspace.slug} target="_blank" rel="noreferrer"><ArrowUpRight size={18}/>Public Status</a>
    </nav>
    <div className="rail-foot">
      <button type="button" onClick={theme}>{dark ? <Sun size={18}/> : <Moon size={18}/>}Switch to {dark ? 'Paper' : 'Ink'}</button>
      <span className="text-xs text-muted">{user.email}</span>
      <button type="button" disabled={logout.busy} onClick={() => logout.run(async () => {
        await api('auth/logout','POST',{})
        location.replace('/signin')
      })}><LogOut size={17}/>Sign out</button>
      <Notice error={logout.error}/>
    </div>
  </div>
  return <div className="console">
    <a className="skip" href="#workspace">Skip to workspace</a>
    <aside className="rail">{!menu && links}</aside>
    <header className="mobile-console"><Brand/><button className="icon-button" aria-label="Open navigation" onClick={() => open(true)}><Menu/></button></header>
    <main id="workspace">
      {id ? <Diagnostics key={id} id={id} edit={edit} refresh={refresh} version={version}/>
        : page.key === 'incidents' ? <Incidents/>
        : page.key === 'channels' ? <Channels/>
        : page.key === 'maintenance' ? <Maintenance/>
        : <Overview edit={edit} refresh={refresh} version={version}/>}
    </main>
    <AnimatePresence mode="wait">
      {menu ? <Drawer key="navigation" title="Navigation" side="left" close={() => open(false)}>{links}</Drawer>
        : editing !== undefined && <Editor key="monitor" monitor={editing} close={() => edit(undefined)} saved={() => {edit(undefined);refresh()}}/>}
    </AnimatePresence>
  </div>
}
