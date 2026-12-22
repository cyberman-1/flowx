import http from 'node:http';
import https from 'node:https';
import { parseTarget, ProbeError, requestHeaders, resolveTarget } from './security.js';

const redirects = new Set([301, 302, 303, 307, 308]);
const elapsed = (start, end) => start == null || end == null ? null : Number((end - start).toFixed(2));

async function requestHop(url, { method, headers, body, signal, allowPrivateNetwork }) {
  const start = performance.now();
  const target = await resolveTarget(url, allowPrivateNetwork);
  signal.throwIfAborted();
  const resolved = performance.now();
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let connected, secured;
    const req = transport.request(url, {
      method, headers, signal, agent: false,
      family: target.family, autoSelectFamily: false,
      lookup: (_host, _options, cb) => cb(null, target.address, target.family)
    }, res => {
      const received = performance.now();
      // Reading the peer on the response also covers already-negotiated sockets.
      const expiry = res.socket.encrypted ? Date.parse(res.socket.getPeerCertificate()?.valid_to) : null;
      const tlsValidTo = Number.isFinite(expiry) ? expiry : null;
      res.on('error', reject);
      if (redirects.has(res.statusCode) && res.headers.location) {
        resolve({ location: res.headers.location, statusCode: res.statusCode, tlsValidTo });
        res.destroy();
        return;
      }
      const chunks = [];
      let bytes = 0;
      res.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 2 * 1024 * 1024) {
          reject(new ProbeError('Response exceeds 2 MiB'));
          res.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const end = performance.now();
        resolve({
          tlsValidTo, headers: res.headers, statusCode: res.statusCode, contentLengthBytes: bytes, body: Buffer.concat(chunks).toString(),
          timings: {
            dnsMs: target.literal ? null : elapsed(start, resolved),
            tcpMs: elapsed(resolved, connected), tlsMs: elapsed(connected, secured),
            ttfbMs: elapsed(secured ?? connected ?? resolved, received),
            downloadMs: elapsed(received, end), totalMs: elapsed(start, end)
          }
        });
      });
    });
    req.once('socket', socket => {
      socket.once('connect', () => { connected = performance.now(); });
      socket.once('secureConnect', () => { secured = performance.now(); });
    });
    req.once('error', reject);
    req.end(body);
  });
}

export async function profileEndpoint(raw, options = {}) {
  let url = parseTarget(raw);
  let { method = 'GET', body, timeoutMs = 10000 } = options;
  let headers = requestHeaders(options.headers);
  const controller = new AbortController();
  const { signal } = controller;
  let timer, earliestExpiry = null;
  // A single deadline covers DNS, every redirect and the entire streamed body.
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new ProbeError('Request deadline exceeded');
      error.code = 'ETIMEDOUT';
      reject(error);
      controller.abort(error);
    }, timeoutMs);
  });
  const start = performance.now();
  try {
    for (let hop = 0; hop <= 5; hop++) {
      const result = await Promise.race([deadline, requestHop(url, {
        method, headers, body, signal, allowPrivateNetwork: hop === 0 && options.allowPrivateNetwork
      })]);
      if (result.tlsValidTo != null) earliestExpiry = Math.min(earliestExpiry ?? Infinity, result.tlsValidTo);
      if (!result.location) {
        result.tlsValidTo = earliestExpiry;
        if (hop) result.timings.totalMs = elapsed(start, performance.now());
        return result;
      }
      if (options.rejectRedirects) throw new ProbeError('Webhook redirects are blocked');
      const next = parseTarget(result.location, url);
      if ((result.statusCode === 303 && method !== 'HEAD') ||
          ([301, 302].includes(result.statusCode) && method === 'POST')) {
        method = 'GET';
        body = undefined;
        delete headers['content-type'];
      }
      if (next.origin !== url.origin) {
        if (body != null) throw new ProbeError('Blocked cross-origin body redirect');
        headers = {};
      }
      url = next;
    }
    throw new ProbeError('Too many redirects');
  } finally {
    clearTimeout(timer);
  }
}
