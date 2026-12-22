import { useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Link } from 'react-router-dom'
import { motion, useReducedMotion } from 'motion/react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { type Detail, type Incident, type Monitor, type Point, type Comparison, type Time, useResource } from '../shared/api'
import { date, ease, Loading, ms, Notice, percent, signed, Switch } from '../shared/ui'
import { Health, Timeline } from '../shared/History'
import Waterfall from '../shared/TimingChart'
import { phaseNames, phases } from '../shared/waterfall'
import { Controls, Metrics } from './MonitorControls'

function Latency({points,baseline}: {points:Point[]; baseline?:Time}) {
  const [cursor, set] = useState<number | null>(null)
  const reduce = useReducedMotion()
  if (!points.length) return <p className="empty">No runs in this time range.</p>
  const ceiling = Math.max(...points.map(p => p.total_ms ?? 0),baseline ?? 0,1)
  const start = points[0].started_at
  const end = points.at(-1)!.started_at
  const x = (i:number) => {
    if (points.length === 1) return 500
    return 4 + 992 * (start === end ? i/(points.length-1) : (points[i].started_at-start)/(end-start))
  }
  const y = (n:number) => 217-208*n/ceiling
  const idx = Math.min(cursor ?? points.length - 1,points.length - 1)
  const inspected = points[idx]
  const label = date(inspected.started_at) + ' · ' + inspected.status + ' · ' + ms(inspected.total_ms)
  function scrub(e:PointerEvent<SVGSVGElement>) {
    const bounds = e.currentTarget.getBoundingClientRect()
    const position = (e.clientX-bounds.left)/bounds.width*1000
    set(points.reduce((nearest,_,i) => Math.abs(x(i)-position) < Math.abs(x(nearest)-position) ? i : nearest,0))
  }
  function navigate(e:KeyboardEvent) {
    const next = {ArrowLeft:idx-1,ArrowRight:idx+1,ArrowDown:idx-1,ArrowUp:idx+1,Home:0,End:points.length-1}[e.key]
    if (next != null) { e.preventDefault(); set(Math.max(0,Math.min(next,points.length-1))) }
  }
  const line = points.map((p,i) => p.total_ms == null ? '' : (points[i-1]?.total_ms == null ? 'M' : 'L') + x(i)+' '+y(p.total_ms)).join(' ')
  return <div className="latency">
    <div className="flex flex-wrap justify-between gap-3"><p className="stamp">Baseline median · {ms(baseline)}</p><output className="font-mono text-xs">{label}</output></div>
    <div className="plot">
      <div className="plot-y">{[ceiling,ceiling/2,0].map(v => <span key={v}>{ms(+v.toFixed(2))}</span>)}</div>
      <svg viewBox="0 0 1000 226" preserveAspectRatio="none" role="slider" tabIndex={0} aria-label="Run latency"
        aria-valuemin={0} aria-valuemax={points.length-1} aria-valuenow={idx} aria-valuetext={label}
        onPointerMove={scrub} onPointerDown={scrub} onPointerLeave={() => set(null)} onFocus={() => set(idx)} onKeyDown={navigate}>
        {[9,113,217].map(n => <path key={n} d={'M0 '+n+'h1000'} stroke="var(--border-subtle)"/>)}
        {baseline != null && <path d={'M0 '+y(baseline)+'h1000'} stroke="var(--text-muted)" strokeDasharray="6 5" vectorEffect="non-scaling-stroke"/>}
        {line.trim() && <motion.path d={line} stroke="currentColor" fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke"
          initial={reduce ? false : {pathLength:0}} animate={{pathLength:1}} transition={{duration:reduce ? 0 : .64,ease}}/>}
        {points.map(({status,total_ms},i) => total_ms == null ?
          <path key={i} d={'M'+x(i)+' 212v10'} stroke="var(--state-down)" strokeWidth="3" vectorEffect="non-scaling-stroke"/> :
          <path key={i} d={'M'+x(i)+' '+y(total_ms)+'h.01'} stroke={status === 'UP' ? 'currentColor' : 'var(--state-down)'}
            strokeLinecap="round" strokeWidth={points.length > 80 ? 3 : 5} vectorEffect="non-scaling-stroke"/>)}
        <path d={'M'+x(idx)+' 0v226'} stroke="var(--action-bg)" vectorEffect="non-scaling-stroke"/>
        {inspected.total_ms !== null && <g>
          <path d={'M0 '+y(inspected.total_ms)+'h1000'} stroke="var(--action-bg)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke"/>
          <path d={'M'+x(idx)+' '+y(inspected.total_ms)+'h.01'} stroke="var(--action-bg)" strokeLinecap="round" strokeWidth="9" vectorEffect="non-scaling-stroke"/>
        </g>}
      </svg>
      <div className="plot-x"><span>{date(start).slice(5,19)}</span><span>{date(end).slice(5,19)}</span></div>
    </div>
    {points.some(p => p.total_ms == null) && <p className="hint">Vertical ticks indicate missing timings.</p>}
  </div>
}

function Compare({path,run}: {path:string;run:string}) {
  const [against, set] = useState('vs. Previous Run')
  const query = useResource<Comparison>(path+'/compare?runId='+encodeURIComponent(run)+'&against='+(against === 'vs. Baseline' ? 'baseline' : 'previous'))
  const data = query.data
  return <section>
    <div className="section-head"><h2>Step comparison</h2>
      <Switch label="Compare latest run" options={['vs. Previous Run','vs. Baseline']} value={against} change={set}/>
    </div>
    <Notice {...query}/>
    {!data && !query.error && <Loading/>}
    {data && <>
      <p className="hint py-4">{data.insufficientBaseline ? 'At least five measured successes are needed for a baseline.' :
        data.referenceCount ? 'Comparing the latest check with ' + data.referenceCount + ' earlier ' + (data.referenceCount === 1 ? 'run.' : 'runs.') : 'No previous check recorded.'}</p>
      <div className="compare-head stamp"><span>Step</span><span>Current</span><span>Reference</span><span>Delta</span></div>
      {data.steps.map(s => <details key={s.stepIndex}>
        <summary className="compare-head"><b>{s.stepIndex}. {s.name} <small>{s.status}</small></b>
          <span>{ms(s.duration_ms)}</span><span>{ms(s.referenceDurationMs)}</span><span>{signed(s.deltaMs)}</span>
        </summary>
        {phases.map((p,i) => {
          const values = s.phases[`${p}_ms`]
          return <div key={p} className="compare-head text-muted"><span>{phaseNames[i]}</span><span>{ms(values.currentMs)}</span><span>{ms(values.referenceMs)}</span><span>{signed(values.deltaMs)}</span></div>
        })}
      </details>)}
    </>}
  </section>
}

function Logs({logs}: Pick<Detail,'logs'>) {
  return <section>
    <div className="section-head"><h2>Execution logs</h2><span className="stamp">Latest {logs.length} · Redacted</span></div>
    {!logs.length && <p className="empty">No checks recorded in this range.</p>}
    {logs.map(run => <details key={run.id} className="log">
      <summary><span className={run.status === 'UP' ? 'text-pass' : 'text-danger'}>{run.status}</span>
        <span>{date(run.timestamp)}</span><span>HTTP {run.httpStatus ?? 'N/A'}</span><span>{ms(run.totalMs)}</span>
      </summary>
      {run.error && <p className="text-danger">{run.error}</p>}
      {run.steps.map(step => <div key={step.stepIndex} className="log-step">
        <b>{step.stepIndex} · {step.name} · {step.passed ? 'Passed' : 'Failed'} · {ms(step.timings?.totalMs)}</b>
        {step.assertions?.map((rule,i) => <div key={i} className={rule.passed ? 'text-pass' : 'text-danger'}>
          {rule.passed ? 'Pass' : 'Fail'} · {rule.type} {rule.target} {rule.error}
        </div>)}
        {step.extractedFields?.map(field => <code key={field.name}>{field.name} → [redacted]</code>)}
      </div>)}
    </details>)}
  </section>
}

export default function Diagnostics({id,edit,refresh,version}: {id:string;edit:(m:Monitor|null)=>void; refresh:()=>void;version:number}) {
  const [range,set] = useState('24h')
  const path = 'monitors/' + encodeURIComponent(id)
  const report = useResource<Detail>(path+'?range='+range+'&includeLogs=true', 15000, version)
  const incidents = useResource<Incident[]>(path+'/incidents',15000,version)
  const m = report.data
  const regression = m?.regression
  const analytics = m?.analytics
  return <div className="diagnostics">
    <div className="actions mb-8 text-sm">
      <div className="flex items-center gap-2">
        <Link to="/console" className="underline">Overview</Link><ChevronRight size={15}/>Monitor diagnostics
        <button className="icon-button ml-auto" aria-label="Refresh diagnostics" onClick={refresh}><RefreshCw size={16}/></button>
      </div>
      <Switch label="Time range" options={['24h','7d','30d']} value={range} change={set}/>
    </div>
    <Notice {...report}/>
    {!m && !report.error && <Loading/>}
    {m && analytics && <>
      <div className="page-head"><div><Health monitor={m}/><h1>{m.name}</h1></div>
        <Controls monitor={m} refresh={refresh} edit={edit} detail/>
      </div>
      <div className="actions justify-between mb-6">
        <div className="font-mono text-xs text-muted">
          <p>{m.method} {m.targetUrl}</p><p>Checked · {date(m.lastCheckedAt)}</p>
          {m.tls_days_remaining != null && <p>TLS expiry · {m.tls_days_remaining} days</p>}
        </div>
      </div>
      {regression?.detected === true && <aside className="regression">
        <b>Regression detected · {signed(regression.deltaMs)} vs. baseline</b>
        {regression.culpritPhase && <p>Largest increase · {phaseNames[phases.findIndex(p => p+'_ms' === regression.culpritPhase)]} {signed(regression.culpritDeltaMs)}</p>}
      </aside>}
      <Metrics metrics={[[ 'Runs',analytics.totalRuns ],['Uptime',percent(analytics.uptimePercent)],['Latest',ms(analytics.latestMs)],['P50',ms(analytics.latency.p50)],['P95',ms(analytics.latency.p95)],['P99',ms(analytics.latency.p99)]]}/>
      <section><div className="section-head"><h2>Request latency</h2><span className="stamp">{range} · UTC</span></div>
        <Latency key={range} points={m.trend} baseline={regression?.baselineMedianMs}/>
      </section>
      {m.logs.length > 0 && <>
        <section><div className="section-head"><h2>Latest waterfall</h2><span className="font-mono">{ms(analytics.latestMs)}</span></div>
          <Waterfall timings={analytics.latestTimings} total={analytics.latestMs}/>
        </section>
        <Compare path={path} run={m.logs[0].id}/>
      </>}
      <Logs logs={m.logs}/>
    </>}
    <section><div className="section-head"><h2>Incident timeline</h2><span className="stamp">All time</span></div>
      <Notice {...incidents}/>{incidents.data && <Timeline events={incidents.data}/>}
    </section>
  </div>
}
