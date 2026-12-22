import { useId, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { Monitor, Server } from 'lucide-react'
import { ease, ms, Roll, Switch } from '../shared/ui'
import { waterfallPhases } from '../shared/waterfall'
import { presets } from './examples'

export function Example() {
  return <span className="stamp example">Interactive example</span>
}

const options = presets.map(p => p.name + ' · ' + ms(p.total))
const labels = ['DNS lookup', 'TCP connect', 'TLS handshake', 'Server wait', 'Download']
const left = 56, right = 458
const yPositions = [86, 136, 186, 292, 342]

export default function Anatomy() {
  const [preset, setPreset] = useState(options[0])
  const [selected, select] = useState<number | null>(null)
  const reduce = useReducedMotion()
  const pattern = useId()
  const { timings, total } = presets[options.indexOf(preset)]
  const rows = waterfallPhases(timings, total)
  const active = selected ?? rows.findIndex(r => r.width === Math.max(...rows.map(p => p.width)))
  const row = rows[active]
  const center = yPositions[active] - (active === 3 ? 48 : 21)
  const half = active === 3 ? 48 : 22
  return <figure className="anatomy">
    <figcaption className="fig-label">
      <span className="stamp"><b>Fig. 01</b> Request anatomy</span><Example/>
    </figcaption>
    <svg className="sequence" viewBox="0 0 580 370" role="group" aria-label="Request sequence. Select a phase to inspect its share of total time.">
      <defs>
        <pattern id={pattern} width="7" height="7" patternUnits="userSpaceOnUse">
          <path d="M-1 1L1 -1 M0 7L7 0 M6 8L8 6" stroke="var(--brand)" strokeWidth="1.1"/>
        </pattern>
      </defs>
      <g className="host">
        <Monitor x="14" y="9" width="22" height="22" strokeWidth="1.6"/><text x="45" y="25">CLIENT</text>
        <Server x="415" y="9" width="22" height="22" strokeWidth="1.6"/><text x="446" y="25">SERVER</text>
      </g>
      <path d="M56 40V360M458 40V360" stroke="currentColor" strokeDasharray="4 4" opacity=".65"/>
      <path d="M50 40h12M452 40h12M50 360h12M452 360h12" stroke="currentColor"/>
      <g key={preset}>
        {rows.map(({ phase, ms: time, width }, i) => {
          const y = yPositions[i]
          const start = i === 3 ? y - 96 : y - 44
          const backward = i === 1 || i === 4
          const x1 = backward ? right : left, x2 = backward ? left : right
          const transition = { duration: .32, delay: i * .28, ease }
          const highlighted = active === i
          return <g key={phase} className="sequence-phase" role="button" tabIndex={0}
            aria-pressed={highlighted} aria-label={labels[i] + ', ' + ms(time) + ', ' + Math.round(width) + '% of total'}
            onFocus={() => select(i)} onClick={() => select(i)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(i) } }}>
            <rect x="46" y={start} width="422" height={y - start + 5} fill="transparent" className="phase-hit"/>
            {i === 3 && <>
              <rect x="57" y={start + 2} width="400" height="93" fill={'url(#' + pattern + ')'} opacity={highlighted ? .78 : .19}/>
              <rect x="135" y={start + 20} width="244" height="54" fill="var(--bg-canvas)"/>
              <text x="257" y={start + 40} textAnchor="middle" className="wait-title">SERVER WAIT</text>
              <text x="257" y={start + 66} textAnchor="middle" className="wait-time">{ms(time)}</text>
            </>}
            {i !== 3 && <>
              <text x="76" y={y-12}>{labels[i]}</text>
              <text x="438" y={y-12} textAnchor="end" fontWeight="600">{ms(time)}</text>
            </>}
            <motion.path d={'M' + x1 + ' ' + y + 'H' + x2} stroke="currentColor" strokeWidth={highlighted ? 2 : 1.4}
              initial={reduce ? false : { pathLength: 0 }} animate={{ pathLength: 1 }} transition={transition}/>
            <circle cx={x1} cy={y} r="4.5"/>
            <path d={'M' + x2 + ' ' + y + 'l' + (backward ? 10 : -10) + ' -5v10Z'}/>
            {!reduce && <motion.circle r="5" cy={y} fill="var(--brand)" initial={{ cx: x1, opacity: 0 }}
              animate={{ cx: x2, opacity: [0,1,1,0] }} transition={transition}/>}
          </g>
        })}
      </g>
      <g fill="var(--brand)" textAnchor="middle">
        <path d={'M473 ' + (center-half) + 'h8v' + (half*2) + 'h-8'} fill="none" stroke="var(--brand)" strokeWidth="1.6"/>
        <text x="531" y={center + 1} className="share">{Math.round(row.width)}%</text>
        <text x="531" y={center + 18} className="share-label">OF TOTAL</text>
      </g>
    </svg>
    <div className="anatomy-total">
      <span className="stamp">Total</span>
      <svg viewBox="0 0 500 8" preserveAspectRatio="none" aria-hidden="true">
        {rows.map((r,i) => <motion.rect key={r.phase} initial={false}
          animate={{ x: rows.slice(0,i).reduce((s,p) => s + p.width * 5, 0), width: r.width * 5 }}
          transition={{ duration: reduce ? 0 : .4, ease }} fill={active === i ? 'var(--brand)' : 'currentColor'}
          stroke="var(--bg-canvas)" strokeWidth="1.5" height="8"/>)}
      </svg>
      <strong aria-live="polite"><Roll value={ms(total)}/></strong>
    </div>
    <Switch label="Request preset" variant="presets" options={options} value={preset}
      render={option => {
        const [name, time] = option.split(' · ')
        return <>{name}<span className="separator"> · </span><span className="preset-time">{time}</span></>
      }} change={v => { setPreset(v); select(null) }}/>
  </figure>
}
