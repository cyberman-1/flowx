export function waterfallPhases(timings, elapsedMs) {
  const phases = ['dns', 'tcp', 'tls', 'ttfb', 'download'].map(phase => {
    const key = phase + '_ms';
    const sample = Object.hasOwn(timings, key) ? timings[key] : timings[phase];
    const ms = Number.isFinite(sample) && sample >= 0 ? sample : null;
    return { phase, ms, label: ms == null ? 'N/A' : ms + ' ms' };
  });
  const total = elapsedMs ?? phases.reduce((sum, { ms }) => sum + (ms ?? 0), 0);
  return phases.map(entry => ({
    ...entry, width: total && entry.ms != null ? 100 * entry.ms / total : 0
  }));
}
