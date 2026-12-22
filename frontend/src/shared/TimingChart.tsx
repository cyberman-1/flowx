import { motion, useReducedMotion } from 'motion/react'
import { ease, ms } from './ui'
import { phaseNames, waterfallPhases } from './waterfall'
import type { Time, Timings } from './api'

export default function Waterfall({ timings, total }: {timings: Timings; total: Time}) {
  const reduce = useReducedMotion()
  const rows = waterfallPhases(timings, total)
  const duration = total ?? rows.reduce((sum, row) => sum + (row.ms ?? 0), 0)
  return <div className="waterfall">
    <div className="water-grid">
      <div className="water-scale">{duration === 0 ? <span>{ms(total)}</span> : [0,1,2,3,4].map(i => <span key={i}>{ms(Number((i*duration/4).toFixed(2)))}</span>)}</div>
      <svg viewBox="0 0 400 100" preserveAspectRatio="none" aria-hidden="true">
        {[0,100,200,300,400].map(x => <path key={x} d={'M' + x + ' 0v100'} stroke="var(--border-subtle)" vectorEffect="non-scaling-stroke" />)}
        {rows.map(({phase,width}, i) =>
          <motion.rect key={phase} initial={reduce ? false : { width: 0 }}
            animate={{ x: 4 * rows.slice(0,i).reduce((s,p) => s+p.width,0), width: width*4 }}
            y={i*20+6} height={8} fill={i === 3 ? 'var(--phase-wait)' : 'var(--phase-' + phase + ')'}
            transition={{ duration: reduce ? 0 : .36, delay: reduce ? 0 : .05*i, ease }}/>)}
      </svg>
    </div>
    {rows.map(({ phase, ms: time }, i) => <div key={phase} className="water-row">
      <span>{phaseNames[i]}</span><b>{ms(time)}</b>
    </div>)}
  </div>
}
