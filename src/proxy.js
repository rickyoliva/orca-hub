import http from 'node:http';
import https from 'node:https';

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/**
 * Match a request pathname against configured hosts with `upstream`.
 * Returns `{ host, exactSlugWithoutSlash, strippedPath }` or `null`.
 */
export function matchProxyRoute(pathname, hostsStore) {
  if (!pathname || !pathname.startsWith('/')) return null;
  const trimmed = pathname.slice(1);
  if (!trimmed) return null;
  const slashIdx = trimmed.indexOf('/');
  const slug = (slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx)).toLowerCase();
  const host = hostsStore.getProxyTargetBySlug(slug);
  if (!host) return null;

  if (slashIdx === -1) {
    return {
      host,
      exactSlugWithoutSlash: true,
      strippedPath: '/',
    };
  }

  const remainder = trimmed.slice(slashIdx); // starts with '/'
  return {
    host,
    exactSlugWithoutSlash: false,
    strippedPath: remainder || '/',
  };
}

function buildUpstreamUrl(upstreamBase, strippedPath, search) {
  const base = new URL(upstreamBase);
  const basePath = base.pathname.replace(/\/+$/, '');
  const fullPath = `${basePath}${strippedPath}${search || ''}` || '/';
  return {
    protocol: base.protocol,
    hostname: base.hostname,
    port: base.port || (base.protocol === 'https:' ? 443 : 80),
    path: fullPath,
    hostHeader: base.host,
  };
}

function buildForwardHeaders(req, upstreamHost, clientIp, proto, isUpgrade = false) {
  const headers = {};
  const connectionTokens = new Set(
    String(req.headers.connection || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );

  for (const [rawKey, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const key = rawKey.toLowerCase();
    if (!isUpgrade && (HOP_BY_HOP_HEADERS.has(key) || connectionTokens.has(key))) {
      continue;
    }
    if (key === 'host') continue;
    headers[rawKey] = value;
  }

  headers.host = upstreamHost;
  const prevXff = req.headers['x-forwarded-for'];
  headers['x-forwarded-for'] = prevXff ? `${prevXff}, ${clientIp}` : clientIp;
  headers['x-forwarded-proto'] = proto;
  const forwardedHost = req.headers['x-forwarded-host'] || req.headers.host;
  if (forwardedHost) {
    headers['x-forwarded-host'] = forwardedHost;
  }

  if (isUpgrade) {
    headers.connection = 'Upgrade';
    if (req.headers.upgrade) {
      headers.upgrade = req.headers.upgrade;
    }
  }

  return headers;
}

export function proxyHttpRequest(req, res, route, search, { clientIp, proto }) {
  // Redirect /<slug> -> /<slug>/ so Orca Web's relative ./assets/... URLs resolve under /<slug>/
  if (route.exactSlugWithoutSlash) {
    const location = `/${route.host.slug}/${search || ''}`;
    res.writeHead(308, { Location: location, 'Cache-Control': 'no-store' });
    res.end();
    return;
  }

  const target = buildUpstreamUrl(route.host.upstream, route.strippedPath, search);
  const transport = target.protocol === 'https:' ? https : http;
  const headers = buildForwardHeaders(req, target.hostHeader, clientIp, proto, false);

  const proxyReq = transport.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: req.method,
      path: target.path,
      headers,
    },
    (proxyRes) => {
      const responseHeaders = { ...proxyRes.headers };
      // Rewrite root-relative redirects from upstream to stay under /<slug>/
      if (
        responseHeaders.location &&
        typeof responseHeaders.location === 'string' &&
        responseHeaders.location.startsWith('/') &&
        !responseHeaders.location.startsWith('//') &&
        !responseHeaders.location.startsWith(`/${route.host.slug}/`)
      ) {
        responseHeaders.location = `/${route.host.slug}${responseHeaders.location}`;
      }
      res.writeHead(proxyRes.statusCode || 502, responseHeaders);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ error: `Upstream host "${route.host.name}" is unreachable` }));
    } else {
      res.destroy();
    }
  });

  req.on('aborted', () => {
    proxyReq.destroy();
  });

  req.pipe(proxyReq);
}

export function proxyWebSocketUpgrade(req, clientSocket, head, route, search, { clientIp, proto }) {
  const target = buildUpstreamUrl(route.host.upstream, route.strippedPath, search);
  const transport = target.protocol === 'https:' ? https : http;
  const headers = buildForwardHeaders(req, target.hostHeader, clientIp, proto, true);

  const proxyReq = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port,
    method: req.method || 'GET',
    path: target.path,
    headers,
  });

  proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
    const statusLine = `HTTP/1.1 ${proxyRes.statusCode || 101} ${proxyRes.statusMessage || 'Switching Protocols'}\r\n`;
    const headerLines = [];
    for (let i = 0; i < proxyRes.rawHeaders.length; i += 2) {
      headerLines.push(`${proxyRes.rawHeaders[i]}: ${proxyRes.rawHeaders[i + 1]}\r\n`);
    }
    clientSocket.write(`${statusLine}${headerLines.join('')}\r\n`);
    if (proxyHead && proxyHead.length > 0) {
      clientSocket.write(proxyHead);
    }
    if (head && head.length > 0) {
      proxySocket.write(head);
    }

    clientSocket.setNoDelay(true);
    proxySocket.setNoDelay(true);
    clientSocket.setTimeout(0);
    proxySocket.setTimeout(0);

    proxySocket.pipe(clientSocket);
    clientSocket.pipe(proxySocket);

    const cleanup = () => {
      if (!clientSocket.destroyed) clientSocket.destroy();
      if (!proxySocket.destroyed) proxySocket.destroy();
    };
    proxySocket.on('error', cleanup);
    clientSocket.on('error', cleanup);
    proxySocket.on('close', cleanup);
    clientSocket.on('close', cleanup);
  });

  proxyReq.on('response', (proxyRes) => {
    // Upstream declined upgrade with a regular HTTP response
    const statusLine = `HTTP/1.1 ${proxyRes.statusCode || 502} ${proxyRes.statusMessage || 'Bad Gateway'}\r\n`;
    const headerLines = [];
    for (let i = 0; i < proxyRes.rawHeaders.length; i += 2) {
      headerLines.push(`${proxyRes.rawHeaders[i]}: ${proxyRes.rawHeaders[i + 1]}\r\n`);
    }
    clientSocket.write(`${statusLine}${headerLines.join('')}\r\n`);
    proxyRes.pipe(clientSocket);
  });

  proxyReq.on('error', () => {
    if (!clientSocket.destroyed) {
      clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      clientSocket.destroy();
    }
  });

  proxyReq.end();
}
