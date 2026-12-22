import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowRight, Check, LockKeyhole, RotateCcw, X } from 'lucide-react'
import { ease, ms, signed, spring, Switch } from '../shared/ui'
import Waterfall from '../shared/TimingChart'
import { Example } from './Anatomy'
import { scenarios } from './examples'

const options = scenarios.map(s => s.name)
const stages = ['Profile','Assert','Compare']

export default function Ledger() {
  const [scenario, setScenario] = useState(options[0])
  const [frame, setFrame] = useState<number | null>(null)
  const [replay, restart] = useState(0)
  const reduce = useReducedMotion()
  const { steps, extracted } = scenarios[options.indexOf(scenario)]
  const end = steps.length * 3 - 1
  const current = reduce ? frame == null ? end : Math.floor(frame / 3) * 3 + 2 : frame ?? end
  const index = Math.floor(current / 3)
  const stage = current % 3
  const step = steps[index]
  useEffect(() => {
    if (!replay || reduce) return
    const timers = Array.from({length: end}, (_, n) => window.setTimeout(() => setFrame(n+1), (n+1)*480))
    return () => timers.forEach(clearTimeout)
  }, [replay, reduce, end])
  function play(name: string) {
    setScenario(name)
    setFrame(reduce ? null : 0)
    restart(n => n + 1)
  }
  const rules = [
    { text: 'HTTP ' + step.response, failed: !!step.expected },
    { text: step.expected ? 'Expected ' + step.expected : step.field + (step.missing ? ' missing' : ' exists'), failed: !!step.missing || !!step.expected },
  ]
  return <section id="demo" className="wrap demo">
    <div className="fig-label"><span className="stamp"><b>Fig. 02</b> Multi-step trace ledger</span><Example/></div>
    <div className="ledger frame">
      <span className="registration" aria-hidden="true"/><span className="registration lower" aria-hidden="true"/>
      <div className="ledger-controls">
        <Switch label="Demo workflow" options={options} value={scenario} change={play} variant="tabs"/>
        <div className="stages stamp">{stages.map((s,i) => <span key={s} className={i === stage ? 'active' : ''}>{s}</span>)}</div>
        <button type="button" className="btn inverse small" onClick={() => play(scenario)}><RotateCcw size={14}/> Replay <ArrowRight size={15}/></button>
      </div>
      <div className="ledger-body">
        <div className="steps">
          <div className="stamp muted">Workflow / 0{steps.length} steps</div>
          {steps.map((s,i) => <button key={s.path} type="button" aria-pressed={index === i}
            onClick={() => { restart(0); setFrame(i*3+2) }}>
            {index === i && <motion.span className="step-marker" layoutId={reduce ? undefined : 'ledger-step'} transition={spring}/>}
            <span className="muted">0{i+1}</span><span><b>{s.method}</b> {s.path}</span>
            <span>{replay && i > index ? '—' : ms(s.total)}</span>
          </button>)}
          <div className="secret-chip"><LockKeyhole size={14}/>{extracted} → [redacted]</div>
        </div>
        <AnimatePresence initial={false} mode="wait">
          <motion.div className="step-view" key={step.path} initial={reduce ? false : { opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: reduce ? 0 : .15, ease }}>
            <div className="step-profile">
              <div className="flex justify-between items-center"><span className="stamp">Phase timing</span><b className="font-mono">{ms(step.total)}</b></div>
              <Waterfall timings={step.timings} total={step.total}/>
            </div>
            <div className="step-info" aria-live="polite">
              <p className="stamp muted">Assertions</p>
              {rules.map(({ text,failed }) => <p key={text} className="rule-test">
                {stage < 1 ? '…' : failed ? <X className="text-danger" aria-label="Fail" size={16}/> : <Check className="text-pass" aria-label="Pass" size={16}/>}
                {text}
              </p>)}
              <div className="baseline"><span className="stamp muted">vs. baseline · {ms(step.baseline)}</span>
                <strong className={step.total > step.baseline ? 'text-accent' : 'text-pass'}>{stage === 2 ? signed(step.total-step.baseline) : '—'}</strong>
              </div>
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  </section>
}
