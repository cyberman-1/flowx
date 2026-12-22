import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import dns from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';

export class ProbeError extends Error {}

export function parseTarget(raw, base) {
  let url;
  try {
    url = new URL(raw, base);
  } catch {
    throw new ProbeError('Invalid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new ProbeError('Blocked URL protocol or credentials');
  }
  url.hash = '';
  return url;
}

function isPublic(address) {
  const ip = ipaddr.process(address);
  if (ip.range() !== 'unicast') return false;
  // Exclude IPv4-compatible, translation and special-purpose IPv6 prefixes.
  return ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3);
}

export async function resolveTarget(url, allowPrivateNetwork = false) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(hostname);
  const records = family ? [{ address: hostname, family }] : await dns.lookup(hostname, { all: true });
  const testing = process.env.NODE_ENV === 'test' && allowPrivateNetwork === true;
  if (!records.length || (!testing && records.some(r => !isPublic(r.address)))) {
    throw new ProbeError('Blocked private or special network address');
  }
  // Connect only to this verified address. Do not resolve the name again.
  return { ...records[0], literal: Boolean(family) };
}

export function requestHeaders(headers = {}) {
  const result = Object.create(null);
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (['host', 'connection', 'transfer-encoding', 'content-length', 'upgrade', 'proxy-authorization'].includes(name)) {
      throw new ProbeError('Forbidden request header');
    }
    result[name] = value;
  }
  return result;
}


let warned = false;
export function encryptionKey() {
  const value = process.env.FLOWX_ENCRYPTION_KEY;
  if (!value) {
    if (process.env.NODE_ENV === 'production') throw new Error('FLOWX_ENCRYPTION_KEY is required in production');
    if (!warned) process.emitWarning('Using the development encryption key. Set FLOWX_ENCRYPTION_KEY before deployment.');
    warned = true;
    return createHash('sha256').update('FlowX local development only').digest();
  }
  const key = Buffer.from(value, /^[a-f\d]{64}$/i.test(value) ? 'hex' : Buffer.byteLength(value) === 32 ? 'utf8' : 'base64');
  if (key.length !== 32) throw new Error('FLOWX_ENCRYPTION_KEY must encode 32 bytes');
  return key;
}

export function encryptSecret(secret, workspace, id) {
  if (!secret) return null;
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce);
  cipher.setAAD(Buffer.from(workspace + '/' + id));
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return 'v1.' + Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64url');
}

export function httpSecurity(req, res, next) {
  res.set({
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin'
  });
  res.vary('Origin');
  const origin = req.get('Origin');
  const trusted = (process.env.FLOWX_ALLOWED_ORIGINS ?? '').split(',').map(s => s.trim());
  if (origin && origin !== req.protocol + '://' + req.get('Host')) {
    if (!/^https?:\/\//.test(origin) || !trusted.includes(origin)) {
      return res.status(403).json({ error: 'Origin not permitted' });
    }
    res.set({
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Idempotency-Key'
    });
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
}
