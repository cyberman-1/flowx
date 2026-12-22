import { checkResponse } from './assertions.js';
export { getNestedValue } from './assertions.js';
import { profileEndpoint } from './network.js';
import { ProbeError } from './security.js';

const transient = new Set(['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ECONNREFUSED', 'EPIPE', 'ENETUNREACH']);

export function interpolate(value, context) {
  if (typeof value !== 'string') return value;
  return value.replace(/{{([^{}]+)}}/g, (_, key) => {
    if (!Object.hasOwn(context, key)) throw new ProbeError('Missing transaction variable');
    return String(context[key]);
  });
}

function expand(value, context) {
  if (Array.isArray(value)) return value.map(item => expand(item, context));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, context)]));
  }
  return interpolate(value, context);
}

export async function runTransaction(steps, { allowPrivateNetwork = false } = {}) {
  const context = Object.create(null);
  const results = [];
  if (!steps.length) throw new Error('Transaction requires at least one step');
  // Interpolation needs the original value until the workflow stops. Scrub
  // secret variables on every exit, including failures in subsequent steps.
  function finish(success, extra = {}) {
    for (const step of steps) {
      for (const [name, rule] of Object.entries(step.extract ?? {})) {
        if (rule?.secret && Object.hasOwn(context, name)) context[name] = '[redacted]';
      }
    }
    return { success, ...extra, steps: results, context };
  }
  for (const [index, step] of steps.entries()) {
    // Only allowlisted diagnostic fields can enter history. Never log or serialize
    // request headers, interpolated URLs, request/response bodies or extracted values.
    const result = { stepIndex: index + 1, name: step.name || `Step ${index + 1}`, passed: false, statusCode: null, timings: null };
    results.push(result);
    try {
      const headers = expand(step.headers ?? {}, context);
      let body = expand(step.body, context);
      if (body != null && typeof body !== 'string') {
        body = JSON.stringify(body);
        if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
          headers['content-type'] = 'application/json';
        }
      }
      const profile = await profileEndpoint(interpolate(step.url, context), {
        method: step.method, headers, body, timeoutMs: step.timeoutMs, allowPrivateNetwork
      });
      result.statusCode = profile.statusCode;
      result.tlsValidTo = profile.tlsValidTo;
      result.timings = profile.timings;
      result.error = checkResponse(step, profile, context, result);
      if (result.error) return finish(false);
      result.passed = true;
    } catch (err) {
      const retryable = transient.has(err.code);
      result.error = err instanceof ProbeError ? err.message :
        retryable ? 'Network error: ' + err.code : 'Network or request error';
      return finish(false, { error: true, retryable });
    }
  }
  return finish(true);
}
