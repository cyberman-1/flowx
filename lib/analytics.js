const phases = ['dns', 'tcp', 'tls', 'ttfb', 'download'];

function round(value) {
  return Number(value.toFixed(2));
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const index = Math.ceil((p / 100) * sorted.length) - 1;
  return round(sorted[Math.max(0, Math.min(index, sorted.length - 1))]);
}

export function calculatePercentile(numbers, p) {
  return percentile(numbers.filter(Number.isFinite).sort((a, b) => a - b), p);
}

function average(values) {
  const measured = values.filter(Number.isFinite);
  return measured.length ? round(measured.reduce((a, b) => a + b, 0) / measured.length) : null;
}

export function freshness(monitor, lastCheckedAt, now) {
  const reference = lastCheckedAt ?? monitor.created_at;
  return { lastCheckedAt, isStale: !monitor.is_paused && now - reference > 2000 * monitor.interval_seconds };
}

// Input is newest first and filtered to the inclusive window. Freshness always uses
// the latest completed check, even when viewing a historical sample window.
export function calculateAnalytics(runs, window = { from: runs.at(-1)?.started_at ?? null, to: Date.now() }) {
  const totalRuns = runs.length;
  const successfulRuns = runs.filter(run => run.status === 'UP').length;
  const checkSuccessRate = totalRuns ? round(100 * successfulRuns / totalRuns) : null;
  const times = runs.map(run => run.total_ms).filter(Number.isFinite).sort((a,b) => a - b);
  return {
    window, totalRuns, successfulRuns, failedRuns: totalRuns - successfulRuns,
    timeWindow: { windowStart: window.from, windowEnd: window.to, totalRuns },
    checkSuccessRate, uptimePercent: checkSuccessRate, slaUptimePercent: checkSuccessRate,
    status: runs[0]?.status ?? 'NO_DATA',
    latency: {
      p50: percentile(times, 50), p90: percentile(times, 90), p95: percentile(times, 95),
      p99: percentile(times, 99), avg: average(times)
    },
    latestTimings: Object.fromEntries(phases.map(phase => [phase + '_ms', runs[0]?.[phase + '_ms'] ?? null])),
    phaseAverages: Object.fromEntries(phases.map(phase =>
      [phase, average(runs.map(run => run[phase + '_ms']))]))
  };
}

export function fleetAnalytics(runs, window) {
  const { latency, checkSuccessRate, timeWindow, totalRuns } = calculateAnalytics(runs, window);
  return { latency, checkSuccessRate, timeWindow, totalRuns, uptimePercent: checkSuccessRate,
    fleetP95Ms: latency.p95, fleetP99Ms: latency.p99 };
}

// Keep actual extrema and gaps in each bucket. A fixed stride can erase
// the very latency spike the operator came here to investigate.
export function latencyTrend(newestFirst) {
  const selected = [];
  const size = newestFirst.length <= 300 ? 1 : Math.ceil(newestFirst.length / 99);
  for (let start = 0; start < newestFirst.length; start += size) {
    let low, high, gap;
    const end = Math.min(newestFirst.length, start + size);
    for (let i = start; i < end; i++) {
      const value = newestFirst[i].total_ms;
      if (value == null) gap ??= i;
      else {
        if (low == null || value < newestFirst[low].total_ms) low = i;
        if (high == null || value >= newestFirst[high].total_ms) high = i;
      }
    }
    const indices = new Set([low, high, gap]);
    if (!start) indices.add(0);
    if (end === newestFirst.length) indices.add(end - 1);
    for (const i of [...indices].filter(Number.isInteger).sort((a,b) => a-b)) {
      const { started_at, total_ms, status } = newestFirst[i];
      selected.push({ started_at, total_ms, status });
    }
  }
  return selected.reverse();
}

export function fleetStatus(monitors) {
  const active = monitors.filter(m => !m.isPaused);
  const measured = active.filter(m => m.status !== 'NO_DATA');
  if (!measured.length) return 'NO_DATA';
  if (active.every(m => m.status === 'DOWN' || m.status === 'ERROR')) return 'OUTAGE';
  if (active.every(m => m.status === 'UP' && !m.isStale && !m.regression?.detected)) return 'ALL_OPERATIONAL';
  return 'DEGRADED';
}

// Baselines use only the most recent measured successes *before* the selected
// check. Never mix a failed or partially completed workflow into its reference.
const phaseKeys = phases.map(name => name + '_ms');
const fields = [...phaseKeys, 'total_ms'];
const difference = (a, b) => a == null || b == null ? null : Number((a - b).toFixed(6));

function median(values) {
  const measured = values.filter(Number.isFinite).sort((a,b) => a - b);
  if (!measured.length) return null;
  const mid = Math.floor(measured.length / 2);
  return measured.length % 2 ? measured[mid] : Number(((measured[mid - 1] + measured[mid]) / 2).toFixed(6));
}

export function detectRegression(latest, baseline) {
  baseline = baseline.filter(run => (run.status == null || run.status === 'UP') && Number.isFinite(run.total_ms));
  const baselineCount = baseline.length;
  if (baselineCount < 5) return { detected: false, insufficientBaseline: true, baselineCount };
  const totals = baseline.map(run => run.total_ms);
  const baselineMedianMs = median(totals);
  const baselineP95Ms = calculatePercentile(totals, 95);
  const phaseMedians = Object.fromEntries(phaseKeys.map(key => [key, median(baseline.map(run => run[key]))]));
  const latestMs = latest?.total_ms ?? null;
  const deltaMs = difference(latestMs, baselineMedianMs);
  const detected = latest?.status === 'UP' && latestMs != null && (
    (difference(latestMs, baselineMedianMs * 1.5) > 0 && deltaMs > 50) ||
    (difference(latestMs, baselineP95Ms * 1.25) >= 0 && difference(latestMs, baselineP95Ms) >= 50));
  let culpritPhase = null, culpritDeltaMs = null;
  if (detected) {
    for (const key of phaseKeys) {
      const increase = difference(latest[key], phaseMedians[key]);
      if (increase > (culpritDeltaMs ?? 0)) {
        culpritPhase = key;
        culpritDeltaMs = increase;
      }
    }
  }
  return { detected, insufficientBaseline: false, baselineCount, baselineMedianMs, baselineP95Ms,
    phaseMedians, latestMs, ratio: baselineMedianMs && latestMs != null ? round(latestMs / baselineMedianMs) : null,
    deltaMs, culpritPhase, culpritDeltaMs };
}

function compareFields(current, references) {
  return Object.fromEntries(fields.map(key => {
    const currentMs = current[key] ?? null;
    const referenceMs = median(references.map(row => row[key]));
    return [key, { currentMs, referenceMs, deltaMs: difference(currentMs, referenceMs) }];
  }));
}

function stepsOf(run) {
  return JSON.parse(run.step_results_json).map((step, index) => {
    const stepIndex = step.stepIndex ?? index + 1;
    const name = step.name ?? 'Step ' + stepIndex;
    const timings = Object.fromEntries(fields.map(key =>
      [key, step.timings?.[key.replace('_ms', 'Ms')] ?? step.timings?.[key] ?? null]));
    timings.total_ms ??= step.duration_ms ?? null;
    return { stepIndex, name, timings, status: step.passed ? 'PASSED' : 'FAILED',
      httpStatus: step.statusCode ?? null, assertions: step.assertions ?? [] };
  });
}

export function compareRuns(current, references) {
  const phases = compareFields(current, references);
  const prior = references.map(stepsOf);
  const steps = stepsOf(current).map(step => {
    // After a workflow edit, an unrelated step occupying the same slot is
    // not a useful reference. Preserve unknown measurements in that case.
    const matches = prior.map(list => list.find(s => s.stepIndex === step.stepIndex && s.name === step.name)).filter(Boolean);
    const phases = compareFields(step.timings, matches.map(s => s.timings));
    const { currentMs, referenceMs, deltaMs } = phases.total_ms;
    return { stepIndex: step.stepIndex, name: step.name, status: step.status, httpStatus: step.httpStatus,
      assertions: step.assertions, duration_ms: currentMs, referenceDurationMs: referenceMs, deltaMs,
      referenceCount: matches.length, referenceStatus: matches[0]?.status ?? null,
      referenceHttpStatus: matches[0]?.httpStatus ?? null,
      referenceAssertions: matches[0]?.assertions ?? [], phases };
  });
  return { phases, deltas: Object.fromEntries(fields.map(key => [key, phases[key].deltaMs])), steps };
}
