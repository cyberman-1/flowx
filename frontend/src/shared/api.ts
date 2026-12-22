import { useCallback, useEffect, useState } from 'react'

export const message = (e: unknown) => e instanceof Error ? e.message : 'Please try again.'

export async function api<T = void>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch('/api/' + path, {
    credentials: 'same-origin', method, signal, cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (res.status === 401 && location.pathname.startsWith('/console')) location.replace('/signin')
  if (res.status === 204) return undefined as T
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(data?.error || 'Request failed (' + res.status + '). Try again.')
  if (data === null) throw new Error('Could not read the server response.')
  return data
}

// Each resource owns its requests. Keep the last result on refresh, never across keys.
export function useResource<T>(path: string | null, interval = 0, revision = 0) {
  const [result, set] = useState<{ key?: string; data?: T; error?: string }>({})
  const [version, update] = useState(0)
  const refresh = useCallback(() => update(v => v + 1), [])
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    let timer: number
    async function load(key: string) {
      try {
        const data = await api<T>(key, 'GET', undefined, controller.signal)
        if (!controller.signal.aborted) set({ key, data })
      } catch (e) {
        if (!controller.signal.aborted) set(old => ({ key, data: old.key === key ? old.data : undefined, error: message(e) }))
      } finally {
        if (interval && !controller.signal.aborted) timer = window.setTimeout(() => load(key), interval)
      }
    }
    load(path)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [path, version, interval, revision])
  return { ...(result.key === path ? result : {}), refresh }
}

export type Identity = { user: { email: string }; workspace: { name: string; slug: string } }
export type RunStatus = 'UP' | 'DOWN' | 'ERROR'
export type State = RunStatus | 'NO_DATA'
export type Component = {
  id: string; name: string; status: State; isPaused: boolean; isStale: boolean
  recentRuns: RunStatus[]; lastCheckedAt: number | null; regression: { detected: boolean }
}
export type Time = number | null
export type Point = { started_at: number; total_ms: Time; status: RunStatus }
export type Phase = 'dns' | 'tcp' | 'tls' | 'ttfb' | 'download'
export type Timings = Partial<Record<Phase | `${Phase}_ms`, Time>>
export type Monitor = Component & {
  method: string; targetUrl: string; intervalSeconds: number; failure_threshold: number
  is_public: boolean; stepCount: number; tls_days_remaining: Time; consecutive_failures: number
  analytics: {
    totalRuns: number; uptimePercent: Time; latestMs: Time; latestTimings: Timings
    latency: { p50: Time; p95: Time; p99: Time }
  }
  regression: {
    detected: boolean; baselineCount: number; baselineMedianMs?: Time; deltaMs?: Time
    culpritPhase?: string | null; culpritDeltaMs?: Time
  }
}
export type Fleet = { monitors: Monitor[]; fleetP95Ms: Time; fleetP99Ms: Time }
export type Log = {
  id: string; status: RunStatus; timestamp: string; totalMs: Time; httpStatus: Time
  error: string | null; steps: Array<{
    name: string; stepIndex: number; passed: boolean; statusCode: Time; error?: string
    timings: { totalMs: Time } | null; assertions?: { type: string; target: string | null; passed: boolean; error?: string }[]
    extractedFields?: {name: string}[]
  }>
}
export type Detail = Monitor & { trend: Point[]; logs: Log[] }
export type Comparison = {
  insufficientBaseline: boolean; referenceCount: number
  steps: Array<{
    name: string; stepIndex: number; status: string; duration_ms: Time; referenceDurationMs: Time; deltaMs: Time
    phases: Record<`${Phase}_ms`, {currentMs: Time; referenceMs: Time; deltaMs: Time}>
  }>
}
export type EventTimes = { status: 'OPEN' | 'RESOLVED'; opened_at: number; resolved_at: Time }
export type Incident = EventTimes & {
  id: string; monitor_id: string; failure_reason: string; consecutive_failures: number
}
export type Sheet = {
  name: string; slug: string; status: 'ALL_OPERATIONAL' | 'DEGRADED' | 'OUTAGE' | 'NO_DATA'
  lastUpdatedAt: Time; incidents: (EventTimes & {service: string})[]
  monitors: (Component & { uptimePercent: Time; dailyHistory: {start: number; states: (State | 'MAINT')[]} })[]
}
