import http from 'node:http';
import { once } from 'node:events';
import { duplexPair } from 'node:stream';
import { vi } from 'vitest';

// Normally exercise real loopback TCP. Restricted CI can carry the same Node HTTP
// requests and server responses over connected streams without binding a port.
let streams = false;

export function httpHarness() {
  const servers = new Map();
  let connector;
  function useStreams() {
    connector = vi.spyOn(http.Agent.prototype, 'createConnection').mockImplementation(options => {
      const server = servers.get(Number(options.port));
      if (!server) throw new Error('Unexpected connection');
      const [client, peer] = duplexPair();
      client.once('close', () => peer.destroy());
      peer.once('close', () => client.destroy());
      server.emit('connection', peer);
      return client;
    });
  }
  async function listen(server) {
    if (!streams) {
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
      } catch (error) {
        if (error.code !== 'EPERM') throw error;
        process.emitWarning('TCP listeners denied. Testing HTTP via duplexPair.');
        streams = true;
      }
    }
    if (streams && !connector) useStreams();
    const port = streams ? 30000 + servers.size : server.address().port;
    servers.set(port, server);
    return 'http://127.0.0.1:' + port;
  }
  async function close() {
    connector?.mockRestore();
    for (const server of servers.values()) {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  }
  return { listen, close };
}

export function api(url, body, method = body ? 'POST' : 'GET', headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      agent: false, method, headers: { 'content-type': 'application/json', ...headers }
    }, res => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers,
            data: !raw ? null : res.headers['content-type']?.includes('application/json') ? JSON.parse(raw) : raw });
        } catch {
          reject(new Error('Unexpected API response ' + res.statusCode));
        }
      });
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

export async function session(base) {
  const credentials = { email: 'operator@example.test', password: 'local-testing-only' };
  let result = await api(base + '/auth/register', credentials);
  if (result.status === 409) result = await api(base + '/auth/login', credentials);
  const cookie = result.headers['set-cookie'][0].split(';')[0];
  return {
    workspaceId: result.data.workspace.id,
    api: (url, body, method) => api(url, body, method, { cookie })
  };
}
