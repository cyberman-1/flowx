import type { Timings, Time, Phase } from './api'

export const phases: Phase[] = ['dns', 'tcp', 'tls', 'ttfb', 'download']
export const phaseNames = ['DNS', 'TCP', 'TLS', 'Server wait', 'Download']
export function waterfallPhases(timings: Timings, elapsedMs?: Time) {
  const rows = phases.map(phase => {
    const key = `${phase}_ms` as const;
    const sample = Object.hasOwn(timings, key) ? timings[key] : timings[phase];
    const ms = sample != null && Number.isFinite(sample) && sample >= 0 ? sample : null;
    return { phase, ms, label: ms == null ? 'N/A' : ms + ' ms' };
  });
  const total = elapsedMs ?? rows.reduce((sum, { ms }) => sum + (ms ?? 0), 0);
  return rows.map(entry => ({
    ...entry, width: total && entry.ms != null ? 100 * entry.ms / total : 0
  }));
}
