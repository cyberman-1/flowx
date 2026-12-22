import { useEffect, useState } from 'react'
import { ArrowRight, ArrowUpRight, Check, Copy, Menu, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { AnimatePresence, motion, useReducedMotion, useScroll, useTransform } from 'motion/react'
import { Brand, CreateAccount, ease, ms, Reveal, Roll, spring, Switch, useTitle } from '../shared/ui'
import { phaseNames, waterfallPhases } from '../shared/waterfall'
import Anatomy, { Example } from './Anatomy'
import Ledger from './Ledger'
import { presets } from './examples'

const sections = { demo: 'Demo', how: 'How it works', scenarios: 'Scenarios', architecture: 'Architecture' }

function Header() {
  const { scrollYProgress } = useScroll()
  const progress = useTransform(scrollYProgress, [0,1], [0,1])
  const [active, setActive] = useState('')
  const [available, setAvailable] = useState<boolean | null>(null)
  useEffect(() => {
    // A successful response requires a SQLite lookup even when no checks are public.
    const controller = new AbortController()
    let timer: number
    async function probe() {
      const response = await fetch('/api/public/status/default', {
        method: 'HEAD', credentials: 'omit', cache: 'no-store', signal: controller.signal,
      }).catch(() => null)
      if (controller.signal.aborted) return
      setAvailable(response?.ok ?? false)
      timer = window.setTimeout(probe, 60000)
    }
    probe()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [])
  const [open, setOpen] = useState(false)
  const reduce = useReducedMotion()
  useEffect(() => {
    if (open) document.querySelector<HTMLAnchorElement>('#sections a')?.focus()
  }, [open])
  useEffect(() => {
    const targets = Object.keys(sections).map(id => document.getElementById(id)!)
    const read = () => setActive(targets.findLast(t => t.getBoundingClientRect().top <= 130)?.id ?? '')
    read()
    window.addEventListener('scroll', read, { passive: true })
    return () => window.removeEventListener('scroll', read)
  }, [])
  return <header className="top" onKeyDown={e => { if (e.key === 'Escape') { setOpen(false); document.getElementById('menu-toggle')?.focus() } }}>
    <div className="wrap top-inner">
      <Brand/>
      <nav id="sections" aria-label="Sections" className={open ? 'expanded' : ''}>
        {Object.entries(sections).map(([id,label]) => <a key={id} href={'#' + id} onClick={() => setOpen(false)} aria-current={active === id ? 'location' : undefined}>
          {label}{active === id && <motion.span layoutId={reduce ? undefined : 'landing-nav'} transition={spring}/>}
        </a>)}
      </nav>
      <span className="stamp wal" role="status" data-online={available}><i/>
        {available === false ? 'Offline' : 'SQLite WAL'}
      </span>
      <Link to="/signin" className="signin">Sign in</Link>
      <a className="btn small inverse" href="/console">Open console <ArrowRight size={16}/></a>
      <button type="button" id="menu-toggle" className="icon-button" aria-expanded={open} aria-label="Section menu" aria-controls="sections" onClick={() => setOpen(!open)}>{open ? <X/> : <Menu/>}</button>
    </div>
    {!reduce && <motion.div className="progress" style={{ scaleX: progress }}/>}
  </header>
}

function Contrast() {
  const [view, setView] = useState('Basic pinger')
  const basic = view === 'Basic pinger'
  return <section className="surface-dark band">
    <div className="wrap split">
      <h2>No silent writes.<br/>No fake 100%.<br/>No blind pings.</h2>
      <div className="contrast-demo">
        <div className="flex items-center flex-wrap justify-between gap-4">
          <Example/><Switch label="Diagnostic comparison" options={['Basic pinger', 'FlowX']} value={view} change={setView}/>
        </div>
        <div className="contrast-readout">
          <Roll value={basic ? '200' : '5'}/>
          <div><p className="stamp">{basic ? 'HTTP status' : 'Measured phases'}</p>
            <p>{basic ? 'OK · Response received' : 'DNS / TCP / TLS / Wait / Download'}</p>
          </div>
        </div>
        <p className="mono-line">{basic ? 'GET /checkout → 200 OK' : 'GET /checkout → Server wait took 1,620 of 1,842 ms'}</p>
      </div>
    </div>
  </section>
}

function Profile() {
  const [active, setActive] = useState(3)
  const rows = waterfallPhases(presets[2].timings)
  return <div className="profile-specimen">
    <div className="flex justify-between font-mono text-sm"><span>{phaseNames[active]} · {ms(rows[active].ms)}</span><span>{ms(presets[2].total)}</span></div>
    <div>{rows.map(({phase, width}, i) => <button type="button" key={phase} aria-pressed={i === active} aria-label={phaseNames[i]}
      onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onClick={() => setActive(i)}
      style={{ flexGrow: width }}/>)}</div>
  </div>
}
function Redaction() {
  const [redact, toggle] = useState(true)
  return <div className="flex flex-wrap items-center justify-between gap-4">
    <code>{'{ "token": "'}<b className="text-accent">{redact ? '[redacted]' : 'demo_token'}</b>{'" }'}</code>
    <button type="button" className="btn small" onClick={() => toggle(!redact)}>{redact ? 'Show example' : 'Redact'}</button>
  </div>
}
function Transition() {
  const [state, change] = useState('DOWN')
  return <div className="machine">
    <Switch label="Incident state" variant="states" options={['UP','DOWN','RESOLVED']} value={state} change={change}/>
    <p>{state === 'UP' ? 'Check passed' : state === 'DOWN' ? 'Threshold reached · Incident opened' : 'Recovery confirmed · Incident closed'}</p>
  </div>
}

function Chapters() {
  return <section className="wrap chapters" id="how" aria-label="How it works">
    {[
      {label: 'Profile', copy: 'Measure every phase of a request, from DNS lookup to the last byte.', specimen: <Profile/>},
      {label: 'Assert', copy: 'Check status codes, headers and JSON values. Pass secrets between steps and redact them in history.', specimen: <Redaction/>},
      {label: 'Alert', copy: 'Set a failure threshold. Send one alert when an incident opens and another when the service recovers.', specimen: <Transition/>},
    ].map(({label,copy,specimen},i) => <Reveal key={label}>
      <article className="chapter">
        <span aria-hidden="true">0{i+1}</span>
        <div><h2>{label}</h2><p>{copy}</p></div>
        <div className="specimen"><Example/>{specimen}</div>
      </article>
    </Reveal>)}
  </section>
}

const cases = [
  { label: 'Checkout APIs', trace: ['POST /auth/login     200    212 ms','GET  /cart           200    148 ms','POST /orders         201  1,842 ms'], title: 'A slow order write.', text: 'The order succeeded. Server wait took 1,620 ms, up 142 ms from baseline. Start with the order handler and its database calls.' },
  { label: 'Auth pipelines', trace: ['POST /session        200     96 ms','POST /refresh        200    125 ms','$.token              MISSING'], title: 'A missing token.', text: 'The refresh endpoint returned 200 without a token. A JSON path assertion stops the workflow before the next authenticated request.' },
  { label: 'Webhooks', trace: ['POST /payments       201    182 ms','POST /hooks/paid     503    310 ms','Expected HTTP        202'], title: 'A failed handoff.', text: 'The payment was created, but the receiver was unavailable. A failed status assertion identifies the webhook step without repeating the payment.' },
  { label: 'Status pages', trace: ['Checkout             UP','Payments             DOWN','Public status        DEGRADED'], title: 'A partial outage.', text: 'Publish the affected service and its incident timeline. Target URLs, headers and internal failure details stay private.' },
]
function Scenarios() {
  const [name, set] = useState(cases[0].label)
  const item = cases.find(c => c.label === name)!
  const reduce = useReducedMotion()
  return <section id="scenarios" className="surface-dark band">
    <div className="wrap">
      <h2>Built for real failures.</h2>
      <Switch label="Failure scenarios" variant="tabs" options={cases.map(c => c.label)} value={name} change={set}/>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={name} initial={reduce ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }} transition={{ duration: reduce ? 0 : .2, ease }} className="split case">
          <div><Example/>{item.trace.map((line,i) => <pre key={line} className={i === item.trace.length-1 ? 'text-danger' : ''}>{line}</pre>)}</div>
          <div><h3>{item.title}</h3><p>{item.text}</p></div>
        </motion.div>
      </AnimatePresence>
    </div>
  </section>
}

const setup = ['npm run build:ui','npm start']
function Architecture() {
  const reduce = useReducedMotion()
  const [copied,set] = useState('')
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => set(''), 2400)
    return () => clearTimeout(timer)
  }, [copied])
  async function copy() {
    try {
      await navigator.clipboard.writeText(setup.join('\n'))
      set('Copied')
    } catch {
      // Leave the exact commands selected when the browser blocks clipboard access.
      const block = document.getElementById('commands')!
      const range = document.createRange()
      range.selectNodeContents(block)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      set('Text selected')
    }
  }
  return <section id="architecture" className="wrap band">
    <h2>Inside your server.</h2>
    <div className="split">
      <svg className="pipeline" viewBox="0 0 580 230" role="img" aria-label="The scheduler starts a single-pass runner with SSRF guard. SQLite WAL stores results, the incident engine triggers HMAC webhooks.">
        {[[130,51,52],[392,51,44],[380,177,56]].map(([x,y,w],i) =>
          <g key={i}><path d={'M'+x+' '+y+'h'+w} stroke="currentColor"/><path d={'M'+(x+w)+' '+y+'l-8 -4v8Z'}/>
            {!reduce && <motion.rect x={x} y={y-4} width="8" height="8" fill="var(--brand)" initial={{opacity:0}}
              whileInView={{x:[0,w], opacity:[0,1,1,0]}} viewport={{once:true,amount:.2}} transition={{duration:.68,delay:i===2 ? 2.08 : i*.72,ease}}/>}
          </g>)}
        <path d="M507 87V114H265V142" fill="none" stroke="currentColor"/>
        <path d="M265 142l-4 -9h8Z"/>
        {!reduce && <motion.rect x="503" y="83" width="8" height="8" fill="var(--brand)" initial={{opacity:0}}
          whileInView={{x:[0,0,-242,-242],y:[0,27,27,55],opacity:[0,1,1,0]}} viewport={{once:true,amount:.2}} transition={{duration:.72,delay:1.35,ease}}/>}
        {[[1,16,129],[182,16,210],[436,16,142],[150,142,230],[436,142,142]].map(([x,y,w],i) => <g key={x+'-'+y}>
          <rect x={x} y={y} width={w} height="70" stroke="currentColor" fill={i===2 ? 'currentColor' : 'var(--bg-canvas)'}/>
          <text x={x+w/2} y={y+(i===1 ? 30 : 40)} fill={i===2 ? 'var(--bg-canvas)' : 'currentColor'}>{['Scheduler','Single-Pass Runner','SQLite WAL','Incident Engine','HMAC Webhooks'][i]}</text>
        </g>)}
        <text x="287" y="67">&amp; SSRF Guard</text>
      </svg>
      <div className="surface-dark terminal">
        <div><h3>Local setup</h3>
          <button type="button" onClick={copy} className="btn small" aria-live="polite">
            {copied || 'Copy'}{copied === 'Copied' ? <motion.span initial={reduce ? false : {scale:.7}} animate={{scale:1}} transition={spring}><Check size={16}/></motion.span> : <Copy size={16}/>}
          </button></div>
        <p className="text-muted text-sm">Run from the FlowX project root with dependencies installed.</p>
        <div id="commands">{setup.map(cmd => <code key={cmd}>{cmd}</code>)}</div>
      </div>
    </div>
  </section>
}

export default function Landing() {
  useTitle('Self-hosted API monitoring')
  return <div className="landing">
    <a className="skip" href="#main">Skip to content</a>
    <Header/>
    <main id="main">
      <section className="wrap hero">
        <div className="intro">
          <div className="stamp kicker">Self-hosted API monitoring</div>
          <h1>Requests fail.<br/>Pinpoint why<span className="text-accent">.</span></h1>
          <p>Trace every phase of a request, assert responses, and catch regressions across multi-step API workflows.</p>
          <div className="actions"><CreateAccount/><Link className="btn" to="/sample">View sample status <ArrowUpRight size={17}/></Link></div>
        </div>
        <Anatomy/>
      </section>
      <Ledger/>
      <Contrast/>
      <Chapters/>
      <Scenarios/>
      <Architecture/>
      <section className="surface-dark closing">
        <div className="wrap">
          <Reveal><h2>Your APIs.<br/>Honest history<span className="text-accent">.</span></h2></Reveal>
          <CreateAccount/>
          <footer><Brand/><span className="stamp">Self-hosted API monitoring</span><Link to="/signin">Sign in</Link></footer>
        </div>
      </section>
    </main>
  </div>
}
