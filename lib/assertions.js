import { isDeepStrictEqual } from 'node:util';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validStatus = value => Number.isInteger(value) && value >= 100 && value <= 599;
const list = value => Array.isArray(value) ? value : [value];
const invalid = () => { throw new Error('Invalid assertion'); };

// Accept both the original map shorthand and an ordered list of typed rules.
function unpack(assertions) {
  if (Array.isArray(assertions)) return assertions;
  if (!object(assertions)) invalid();
  return Object.entries(assertions).flatMap(([type, rule]) => {
    if (type === 'status' || type === 'max_latency_ms') return [{ type, value: rule }];
    if (type === 'json_path_exists') return list(rule).map(path => ({ type, path: path?.path ?? path }));
    if (!['json', 'json_path_equals', 'header_contains'].includes(type)) invalid();
    const field = type === 'header_contains' ? 'name' : 'path';
    if (type !== 'json' && (Array.isArray(rule) ||
        (object(rule) && Object.hasOwn(rule, 'value') && (Object.hasOwn(rule, field) ||
          (type === 'header_contains' && Object.hasOwn(rule, 'header')))))) {
      return list(rule).map(item => ({ ...item, type }));
    }
    if (!object(rule)) invalid();
    return Object.entries(rule).map(([key, value]) =>
      ({ type: type === 'json' ? 'json_path_equals' : type, [field]: key, value }));
  });
}

function normalize(rule) {
  if (!object(rule)) invalid();
  const { type, value, path } = rule;
  if (type === 'status') {
    let range = Object.hasOwn(rule, 'value') ? value : rule;
    if (typeof range === 'string' && /^\d{3}-\d{3}$/.test(range)) range = range.split('-').map(Number);
    if (Array.isArray(range) && range.length !== 2) invalid();
    const [min, max] = Array.isArray(range) ? range : object(range) ? [range.min,range.max] : [range,range];
    if (!validStatus(min) || !validStatus(max) || min > max) invalid();
    return { type, min, max };
  }
  if (type === 'max_latency_ms' && Number.isFinite(value) && value >= 0) return { type, value };
  if (type === 'header_contains') {
    const name = rule.name ?? rule.header;
    if (typeof name === 'string' && /^[\w-]+$/.test(name) && typeof value === 'string' && value.length) {
      return { type, name, value };
    }
  }
  if (typeof path === 'string' && path.trim()) {
    if (type === 'json_path_exists') return { type, path };
    if (type === 'json_path_equals' && value !== undefined) return { type, path, value };
  }
  invalid();
}

export function assertionsFor(step) {
  const rules = unpack(step.assertions === undefined ? {} : step.assertions).map(normalize);
  if (!rules.some(rule => rule.type === 'status')) {
    rules.unshift(normalize({ type: 'status', value: step.expectedStatus ?? 200 }));
  }
  if (!rules.some(rule => rule.type === 'max_latency_ms')) {
    rules.push(normalize({ type: 'max_latency_ms', value: step.maxTotalMs ?? 5000 }));
  }
  return rules;
}

export function getNestedValue(obj, path) {
  if (path === '$') return obj;
  return path.replace(/^\$\.?/, '').replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '').split('.')
    .reduce((value, key) => value != null && Object.hasOwn(value, key) ? value[key] : undefined, obj);
}

// Only include assertion labels and outcomes in history. Header values,
// expected JSON and observed response data may all contain credentials.
function evaluate(rule, profile, json) {
  const { type, min, max, value, name, path } = rule;
  const { statusCode, timings, headers } = profile;
  switch (type) {
    case 'status':
      if (statusCode < min || statusCode > max) {
        return 'HTTP status assertion failed. Expected ' + (min === max ? min : min + '–' + max) + ', received ' + statusCode + '.';
      }
      break;
    case 'max_latency_ms':
      if (timings.totalMs == null) return 'Latency assertion failed. Total time was not measured.';
      if (timings.totalMs > value) return 'Latency assertion failed. ' + timings.totalMs + ' ms exceeded ' + value + ' ms.';
      break;
    case 'header_contains': {
      const header = name.toLowerCase();
      if (!Object.hasOwn(headers, header) || !String(headers[header]).includes(value)) {
        return 'Header assertion failed. Missing or mismatched ' + name + '.';
      }
      break;
    }
    case 'json_path_exists':
    case 'json_path_equals':
      if (json === undefined) return 'JSON assertion failed. Response is not valid JSON.';
      if (getNestedValue(json, path) === undefined) return 'JSON assertion failed. Missing path ' + path + '.';
      if (type === 'json_path_equals' && !isDeepStrictEqual(getNestedValue(json, path), value)) {
        return 'JSON assertion failed at ' + path + '. Value did not match.';
      }
  }
  return null;
}

export function checkResponse(step, profile, context, result) {
  const assertions = assertionsFor(step);
  const rules = Object.entries(step.extract ?? {});
  let json;
  if (rules.length || assertions.some(rule => rule.type.startsWith('json_'))) {
    try { json = JSON.parse(profile.body); }
    catch { /* Report parse failure alongside the other assertion outcomes. */ }
  }
  result.assertions = assertions.map(rule => {
    const error = evaluate(rule, profile, json);
    return { type: rule.type, target: rule.path ?? rule.name ?? null, passed: !error, error };
  });
  const failure = result.assertions.find(item => !item.passed);
  if (failure) return failure.error;
  if (rules.length && json === undefined) return 'Response is not valid JSON';
  for (const [name, rule] of rules) {
    const value = getNestedValue(json, typeof rule === 'string' ? rule : rule.path);
    if (value == null && rule.required !== false) return 'Required extraction field missing for ' + name + '.';
    if (value != null) {
      context[name] = value;
      (result.extractedFields ??= []).push({ name, value: '[redacted]' });
    }
  }
  return null;
}
