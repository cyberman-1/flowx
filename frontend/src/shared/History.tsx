import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { Component, EventTimes, Incident, State } from './api'
import { date, statusOf } from './ui'

export function Health({ monitor }: { monitor: Component }) {
  const state = statusOf(monitor)
  return <span className="health stamp" data-state={state}>{state}
    {monitor.status === 'ERROR' && !monitor.isPaused && ' · Error'}
    {monitor.isStale && state !== 'Stale' && ' · Stale'}</span>
}

export function History({ states, start }: { states: (State | 'MAINT')[]; start?: number }) {
  const [tabStop, focus] = useState<number | null>(null)
  const [selected, set] = useState<number | null>(null)
  const slots = start == null ? 24 : 30
  const first = slots - states.length
  const stop = tabStop != null && tabStop >= first && tabStop < slots ? tabStop : slots-1
  function describe(i: number) {
    const label = start == null ? 'Run ' + (i-first+1) + ' of ' + states.length : date(start + i*86400000).slice(0,10) + ' UTC'
    const value = states[i-first]
    return label + ' · ' + (value === 'NO_DATA' ? 'No data' : value === 'MAINT' ? 'Maintenance' : value)
  }
  return <div className="history" onMouseLeave={() => set(null)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) set(null) }}>
    <svg viewBox={'0 0 ' + slots*10 + ' 28'} preserveAspectRatio="none" role="group" aria-description="Use the left and right arrows to inspect each sample." aria-label={start == null ? 'Last 24 runs, oldest first' : 'Last 30 days, UTC'}>
      {Array.from({ length: slots }, (_, i) => {
        const state = states[i-first]
        return <g key={i} role={state ? 'img' : undefined} tabIndex={state ? i === stop ? 0 : -1 : undefined}
          aria-label={state && describe(i)} aria-hidden={!state} className={selected === i ? 'inspecting' : ''}
          onMouseEnter={() => set(state ? i : null)} onClick={() => set(state ? i : null)} onFocus={() => {set(i);focus(i)}}
          onKeyDown={e => {
            if (['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) e.preventDefault()
            if (e.key === 'Home') (e.currentTarget.parentNode?.children[first] as SVGGElement)?.focus()
            if (e.key === 'End') (e.currentTarget.parentNode?.children[slots-1] as SVGGElement)?.focus()
            if (e.key === 'Escape') set(null)
            if (e.key === 'ArrowLeft' && i > first) (e.currentTarget.previousElementSibling as SVGGElement)?.focus()
            if (e.key === 'ArrowRight') (e.currentTarget.nextElementSibling as SVGGElement)?.focus()
          }}>
          <rect x={i*10} y="0" width="10" height="28" fill="transparent"/>
          <rect className="tick" data-state={state} x={i*10+1} y={state === 'UP' ? 3 : 1} width="8" height={state === 'UP' ? 22 : 26}/>
        </g>
      })}
    </svg>
    {selected !== null && selected >= first && <span role="tooltip">{describe(selected)}</span>}
  </div>
}

export function Timeline({ events, names }: { events: (Incident | (EventTimes & {service:string}))[]; names?: Map<string,string> }) {
  return <div className="timeline">
    {!events.length && <p className="text-muted py-6">No incidents recorded.</p>}
    {events.map((item,i) => <article key={'id' in item ? item.id : i}>
      <span className={'stamp ' + (item.status === 'OPEN' ? 'text-danger' : 'text-pass')}>{item.status}</span>
      <div>
        {'service' in item ? <b>{item.service}</b> : <>
          {names && <Link className="font-bold underline" to={'/console/monitors/' + item.monitor_id}>{names.get(item.monitor_id) ?? 'Monitor'}</Link>}
          <p>{item.failure_reason}</p>
          <small>{item.consecutive_failures} consecutive {item.consecutive_failures === 1 ? 'failure' : 'failures'}</small>
        </>}
      </div>
      <div className="text-xs font-mono text-muted"><p>Opened {date(item.opened_at)}</p>
        {item.resolved_at != null && <p>Resolved {date(item.resolved_at)}</p>}
      </div>
    </article>)}
  </div>
}
