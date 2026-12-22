import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { Activity, RefreshCw } from 'lucide-react'
import { type Sheet, useResource } from './shared/api'
import { Brand, date, Loading, Notice, percent, Switch, useTitle } from './shared/ui'
import { Health, History, Timeline } from './shared/History'

const banners = { ALL_OPERATIONAL:'All systems operational', DEGRADED:'Degraded performance', OUTAGE:'Active outage', NO_DATA:'No check data yet' }
export default function Status({sample = false}: {sample?: boolean}) {
  const {slug} = useParams()
  const [range, set] = useState('24 runs')
  const feed = useResource<Sheet>('public/status/' + encodeURIComponent(sample ? 'default' : slug!) + '?history=30d', 30000)
  const sheet = feed.data
  useTitle((sheet?.name ?? 'Public') + ' status')
  return <main className="sheet wrap">
    <header className="flex justify-between items-center">
      <Brand/><span className="stamp">{sample ? 'Sample status' : 'Public status'}</span>
    </header>
    <Notice {...feed}/>
    {!sheet && !feed.error && <Loading/>}
    {sheet && <>
      <section className="status-banner">
        <div className="stamp kicker">{sheet.name}</div>
        <h1 aria-live="polite" data-state={sheet.status}>{banners[sheet.status]}</h1>
        <div className="flex items-center gap-2 text-muted font-mono text-xs">
          <span>Last updated · {date(sheet.lastUpdatedAt)}</span>
          <button type="button" aria-label="Refresh status" className="icon-button" onClick={feed.refresh}><RefreshCw size={16}/></button>
        </div>
      </section>
      <div className="section-head"><h2>Components</h2>
        <Switch label="Uptime history" options={['24 runs','30 days']} value={range} change={set}/>
      </div>
      {!sheet.monitors.length && <p className="empty">No public components have been published.</p>}
      {sheet.monitors.map(m => <article className="component-row" key={m.id}>
        <div><h3>{m.name}</h3><Health monitor={m}/></div>
        <div>
          {range === '24 runs' ? <History states={m.recentRuns}/> : <History states={m.dailyHistory.states} start={m.dailyHistory.start}/>}
          <div className="flex justify-between stamp"><span>{range === '24 runs' ? 'Older' : '30 days'}</span><span>{range === '24 runs' ? 'Latest' : 'Today · UTC'}</span></div>
        </div>
        <div className="font-mono"><strong>{percent(m.uptimePercent)}</strong><p className="stamp">24h uptime</p></div>
      </article>)}
      <div className="section-head"><h2>Incident timeline</h2></div>
      <Timeline events={sheet.incidents}/>
      <footer><Activity size={18}/> <span className="stamp">Monitored by FlowX</span></footer>
    </>}
  </main>
}
