import { useEffect, useId, useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowRight, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { Component, Time } from './api'

export const ease = [0.22, 1, 0.36, 1] as const
export const spring = { type: 'spring', stiffness: 380, damping: 34 } as const
export const number = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 6 })
export const ms = (n?: Time) => n == null ? 'N/A' : number(n) + ' ms'
export const signed = (n?: Time) => (n != null && n > 0 ? '+' : '') + ms(n)
export const percent = (n: Time) => n === null ? 'No data' : number(n) + '%'
export const date = (n: Time | string) => n == null ? 'Never' : new Date(n).toISOString().replace('T',' ').replace('Z',' UTC')
export function statusOf(m: Component) {
  if (m.isPaused) return 'Paused'
  if (m.status === 'ERROR' || m.status === 'DOWN') return 'Down'
  if (m.status === 'NO_DATA') return 'No data'
  if (m.regression.detected) return 'Regressed'
  return m.isStale ? 'Stale' : 'Healthy'
}

export function Brand() {
  return <Link to="/" aria-label="FlowX home" className="brand"><img src="/mark.svg" width="36" height="36" alt=""/>FlowX</Link>
}
export function CreateAccount() {
  return <Link to="/register" className="btn primary">Create account <ArrowRight size={18}/></Link>
}

export function Switch<T extends string>({ label, options, value, change, variant = '', render }: {
  label: string; options: readonly T[]; value: T; change: (value: T) => void; variant?: string; render?: (value: T) => ReactNode
}) {
  const id = useId()
  const reduce = useReducedMotion()
  return <div role="group" aria-label={label} className={'switch ' + variant}>
    {options.map(option => <button type="button" key={option} aria-label={option} aria-pressed={option === value} onClick={() => change(option)}>
      {value === option && <motion.span className="indicator" layoutId={reduce ? undefined : label + id} transition={spring}/>}
      <span>{render ? render(option) : option}</span>
    </button>)}
  </div>
}

export function Roll({ value }: { value: string }) {
  const reduce = useReducedMotion()
  if (reduce) return <span className="roll"><span>{value}</span></span>
  return <span className="roll"><AnimatePresence initial={false}>
    <motion.span key={value} initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '-100%' }} transition={{ ease, duration: .4 }}>{value}</motion.span>
  </AnimatePresence></span>
}

export function Reveal({ children }: { children: ReactNode }) {
  const reduce = useReducedMotion()
  return <motion.div initial={reduce ? false : { opacity: 0, y: 14 }} whileInView={{ opacity: 1, y: 0 }}
    viewport={{ once: true, amount: 0.2 }} transition={{ duration: .48, ease }}>{children}</motion.div>
}

export function Notice({ error, refresh }: {error?: string; refresh?: () => void}) {
  const reduce = useReducedMotion()
  return <AnimatePresence>{error && <motion.div role="alert" className="notice"
    initial={reduce ? false : { opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
    transition={{ duration: reduce ? 0 : .2, ease }}>
    {error} {refresh && <button className="underline" type="button" onClick={refresh}>Retry</button>}
  </motion.div>}</AnimatePresence>
}
export function Loading() {
  return <p className="stamp py-8" role="status">Loading…</p>
}

const dialog = () => document.getElementById('drawer') as HTMLDialogElement
export function Drawer({ title, close, children, side = 'right' }: {
  title: string; close: () => void; children: ReactNode; side?: 'right' | 'left'
}) {
  const reduce = useReducedMotion()
  const x = side === 'left' ? '-100%' : '100%'
  useLayoutEffect(() => {
    const node = dialog()
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    const node = dialog()
    function dismiss(e: Event) {
      if (e.target !== node) return
      e.preventDefault()
      close()
    }
    node.addEventListener('cancel', dismiss)
    node.addEventListener('click', dismiss)
    return () => {
      node.removeEventListener('cancel', dismiss)
      node.removeEventListener('click', dismiss)
    }
  }, [close])
  return createPortal(<motion.div className={'drawer ' + side} initial={reduce ? false : { x, opacity: .5 }}
    animate={{ x: 0, opacity: 1 }} exit={reduce ? undefined : { x, opacity: 0 }} transition={spring}>
    <div className="drawer-head"><h2 id="drawer-title">{title}</h2>
      <button className="icon-button" type="button" aria-label="Close drawer" onClick={close}><X/></button>
    </div>{children}
  </motion.div>, dialog())
}

export function useTitle(title: string) {
  useEffect(() => { document.title = title + ' — FlowX' }, [title])
}

export function useTask() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function run(task: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await task() }
    catch (e) { setError(e instanceof Error ? e.message : 'Please try again.') }
    finally { setBusy(false) }
  }
  return {run, busy, error}
}
