import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';

function rawWebSocketUpgrade({ host = '127.0.0.1', port, reqPath, sendPayload = '' }) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.connect(port, host, () => {
      socket.write(
        `GET ${reqPath} HTTP/1.1\r\n` +
        `Host: ${host}:${port}\r\n` +
        `Upgrade: websocket\r\n` +
        `Connection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${key}\r\n` +
        `Sec-WebSocket-Version: 13\r\n\r\n`
      );
    });

    let buffer = Buffer.alloc(0);
    let headersParsed = false;
    let statusLine = '';
    let headersText = '';

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('WebSocket upgrade timed out'));
    }, 5000);

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!headersParsed) {
        const sep = buffer.indexOf('\r\n\r\n');
        if (sep === -1) return;
        headersParsed = true;
        headersText = buffer.subarray(0, sep).toString('utf8');
        statusLine = headersText.split('\r\n')[0];
        buffer = buffer.subarray(sep + 4);
        if (!sendPayload) {
          clearTimeout(timer);
          socket.destroy();
          resolve({ statusLine, headersText, body: buffer.toString('utf8') });
          return;
        }
        socket.write(sendPayload);
      }

      if (sendPayload && buffer.length >= sendPayload.length) {
        clearTimeout(timer);
        const echoed = buffer.toString('utf8');
        socket.destroy();
        resolve({ statusLine, headersText, body: echoed });
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

test('subpath reverse proxy redirects /plex -> /plex/, strips prefix for assets, and upgrades WebSockets', async (t) => {
  // Start mock Orca upstream server
  const upstream = http.createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><script type="module" src="./assets/mock-web.js"></script>');
      return;
    }
    if (req.url === '/assets/mock-web.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end('console.log("mock-orca-bundle");');
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  const upstreamSockets = new Set();
  upstream.on('upgrade', (req, socket) => {
    upstreamSockets.add(socket);
    socket.once('close', () => upstreamSockets.delete(socket));
    socket.on('error', () => {});
    assert.equal(req.url, '/', 'upstream should receive stripped "/" path on WebSocket upgrade');
    const wsKey = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    socket.on('data', (chunk) => socket.write(chunk));
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-hub-proxy-'));
  const configDir = path.join(base, 'config');
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(
    path.join(configDir, 'hosts.json'),
    JSON.stringify({
      version: 1,
      hosts: [
        {
          id: 'plex',
          name: 'Plex',
          slug: 'plex',
          url: '/plex/',
          description: 'Mock upstream',
          upstream: `http://127.0.0.1:${upstreamPort}`,
          pairingCode: '',
          icon: 'server',
          accent: '#38bdf8',
          enabled: true,
          requireAuth: false,
        },
        {
          id: 'gated',
          name: 'Gated',
          slug: 'gated',
          url: '/gated/',
          description: 'Auth-gated upstream',
          upstream: `http://127.0.0.1:${upstreamPort}`,
          pairingCode: '',
          icon: 'server',
          accent: '#a78bfa',
          enabled: true,
          requireAuth: true,
        },
      ],
    }),
    { mode: 0o600 }
  );

  const app = createApp({
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: path.join(base, 'data'),
    CONFIG_DIR: configDir,
  });
  const { port } = await app.listen(0, '127.0.0.1');

  t.after(async () => {
    await app.close();
    for (const sock of upstreamSockets) {
      if (!sock.destroyed) sock.destroy();
    }
    await new Promise((resolve) => {
      upstream.close(resolve);
      upstream.closeAllConnections?.();
    });
    fs.rmSync(base, { recursive: true, force: true });
  });

  // 1. /plex redirects to /plex/
  const redirectRes = await fetch(`http://127.0.0.1:${port}/plex`, { redirect: 'manual' });
  assert.equal(redirectRes.status, 308);
  assert.equal(redirectRes.headers.get('location'), '/plex/');

  // 2. /plex/ returns HTML and relative ./assets/mock-web.js resolves cleanly under /plex/assets/
  const htmlRes = await fetch(`http://127.0.0.1:${port}/plex/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /\.\/assets\/mock-web\.js/);

  const resolvedAssetUrl = new URL('./assets/mock-web.js', `http://127.0.0.1:${port}/plex/`).toString();
  assert.equal(resolvedAssetUrl, `http://127.0.0.1:${port}/plex/assets/mock-web.js`);
  const assetRes = await fetch(resolvedAssetUrl);
  assert.equal(assetRes.status, 200);
  assert.match(await assetRes.text(), /mock-orca-bundle/);

  // 3. WebSocket upgrade strips /plex -> / and pipes data bidirectionally
  const wsResult = await rawWebSocketUpgrade({
    port,
    reqPath: '/plex/',
    sendPayload: 'PING-ORCA-WS',
  });
  assert.match(wsResult.statusLine, /^HTTP\/1\.1 101 /);
  assert.equal(wsResult.body, 'PING-ORCA-WS');

  // 4. Per-host requireAuth: true blocks unauthenticated HTTP requests with 401
  const gatedRes = await fetch(`http://127.0.0.1:${port}/gated/`);
  assert.equal(gatedRes.status, 401);
});

test('live subpath proxy verification against local 127.0.0.1:6768 Orca Web server', async (t) => {
  // Check if local Orca Web server is listening on 127.0.0.1:6768 (read-only check)
  let liveReachable = false;
  try {
    const probe = await fetch('http://127.0.0.1:6768/', { signal: AbortSignal.timeout(1500) });
    liveReachable = probe.ok;
  } catch {
    liveReachable = false;
  }
  if (!liveReachable) {
    t.skip('Local Orca Web server on 127.0.0.1:6768 is not running');
    return;
  }

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-hub-live-'));
  const app = createApp({
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: path.join(base, 'data'),
    CONFIG_DIR: path.join(base, 'config'),
  });
  const { port } = await app.listen(0, '127.0.0.1');

  t.after(async () => {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  });

  // 1. /plex redirects to /plex/
  const redir = await fetch(`http://127.0.0.1:${port}/plex`, { redirect: 'manual' });
  assert.equal(redir.status, 308);
  assert.equal(redir.headers.get('location'), '/plex/');

  // 2. /plex/ returns real Orca Web HTML
  const htmlRes = await fetch(`http://127.0.0.1:${port}/plex/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.match(html, /<title>Orca Web<\/title>/);

  // 3. Extract first ./assets/... JS bundle from real Orca Web HTML and verify it loads under /plex/
  const scriptMatch = html.match(/src="(\.\/assets\/[^"]+\.js)"/);
  assert.ok(scriptMatch, 'Orca Web HTML should include a relative ./assets/*.js script');
  const assetUrl = new URL(scriptMatch[1], `http://127.0.0.1:${port}/plex/`).toString();
  const assetRes = await fetch(assetUrl);
  assert.equal(assetRes.status, 200);
  assert.match(assetRes.headers.get('content-type') || '', /javascript/i);
  const jsBody = await assetRes.text();
  assert.ok(jsBody.length > 1000);

  // 4. Real WebSocket upgrade through /plex/ reaches 127.0.0.1:6768 and gets 101 Switching Protocols
  const wsRes = await rawWebSocketUpgrade({ port, reqPath: '/plex/' });
  assert.match(wsRes.statusLine, /^HTTP\/1\.1 101 /);
});
