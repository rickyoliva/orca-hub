import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { AuthStore, MIN_PASSWORD_LENGTH } from './auth-store.js';
import { loadConfig, ROOT_DIR } from './config.js';
import { DeviceStore, hashPairingCode } from './device-store.js';
import { getHostMintStrategy, HostsStore } from './hosts-store.js';
import { buildLaunchUrl, normalizeTargetUrl } from './pairing.js';
import { createPairingMinter, derivePairingAddress } from './pairing-minter.js';
import { matchProxyRoute, proxyHttpRequest, proxyWebSocketUpgrade } from './proxy.js';
import { RateLimiter } from './rate-limit.js';
import { SessionStore } from './session-store.js';
import { isRequestSecure, resolveRequestRp, WebAuthnManager } from './webauthn.js';

const MAX_BODY_BYTES = 256 * 1024;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const WEBAUTHN_BROWSER_BUNDLE = path.join(
  ROOT_DIR,
  'node_modules',
  '@simplewebauthn',
  'browser',
  'dist',
  'bundle',
  'index.umd.min.js'
);

const STATIC_FILES = new Map([
  ['/', { file: path.join(PUBLIC_DIR, 'index.html'), contentType: 'text/html; charset=utf-8', cacheControl: 'no-store' }],
  ['/index.html', { file: path.join(PUBLIC_DIR, 'index.html'), contentType: 'text/html; charset=utf-8', cacheControl: 'no-store' }],
  ['/styles.css', { file: path.join(PUBLIC_DIR, 'styles.css'), contentType: 'text/css; charset=utf-8', cacheControl: 'no-cache' }],
  ['/app.js', { file: path.join(PUBLIC_DIR, 'app.js'), contentType: 'application/javascript; charset=utf-8', cacheControl: 'no-cache' }],
  ['/favicon.svg', { file: path.join(PUBLIC_DIR, 'favicon.svg'), contentType: 'image/svg+xml', cacheControl: 'public, max-age=86400' }],
  ['/vendor/simplewebauthn-browser.js', { file: WEBAUTHN_BROWSER_BUNDLE, contentType: 'application/javascript; charset=utf-8', cacheControl: 'public, max-age=86400' }],
]);

function isTrustedProxyPeer(addr) {
  if (!addr || typeof addr !== 'string') return false;
  const normalized = addr.startsWith('::ffff:') ? addr.slice(7) : addr;
  if (normalized === '::1') return true;
  const parts = normalized.split('.');
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = nums;
  // Loopback 127.0.0.0/8
  if (a === 127) return true;
  // Tailscale CGNAT 100.64.0.0/10
  if (a === 100 && b >= 64 && b <= 127) return true;
  // RFC1918 private networks (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16)
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function getClientIp(req, config, isTrustedPeer) {
  if (config.trustProxy && isTrustedPeer) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
    const realIp = req.headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) {
      return realIp.trim();
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function buildSessionCookie(config, value, maxAgeSeconds, isSecure) {
  const attrs = [
    `${config.cookieName}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (isSecure || config.forceSecureCookie) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

function buildDeviceCookie(config, deviceId, isSecure) {
  const attrs = [
    `${config.deviceCookieName}=${encodeURIComponent(deviceId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(config.deviceCookieMaxAgeSec))}`,
  ];
  if (isSecure || config.forceSecureCookie) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

function buildCookieHeaders(cookies) {
  const valid = cookies.filter(Boolean);
  if (valid.length === 0) return {};
  return { 'Set-Cookie': valid.length === 1 ? valid[0] : valid };
}

function applySecurityHeaders(res, isApi = false) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  if (isApi) {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
  }
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  applySecurityHeaders(res, true);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        const err = new Error('Request payload too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('Expected JSON object body');
          err.statusCode = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch {
        const err = new Error('Invalid JSON request body');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function verifySameOrigin(req, rpContext, isSecure) {
  const originHeader = req.headers.origin;
  const refererHeader = req.headers.referer;
  const hostHeader = req.headers.host;

  const allowedOrigins = new Set(rpContext.expectedOrigins.map((o) => o.toLowerCase()));
  if (hostHeader) {
    allowedOrigins.add(`${isSecure ? 'https' : 'http'}://${hostHeader}`.toLowerCase());
    allowedOrigins.add(`https://${hostHeader}`.toLowerCase());
    if (rpContext.isLocalhost) {
      allowedOrigins.add(`http://${hostHeader}`.toLowerCase());
    }
  }

  if (originHeader) {
    const normalizedOrigin = String(originHeader).trim().replace(/\/+$/, '').toLowerCase();
    return allowedOrigins.has(normalizedOrigin);
  }

  if (refererHeader) {
    try {
      const refOrigin = new URL(refererHeader).origin.toLowerCase();
      return allowedOrigins.has(refOrigin);
    } catch {
      return false;
    }
  }

  // Allow non-browser / same-site clients without Origin/Referer only if JSON content-type
  return true;
}

function resolveBaseOrigin(req, config, isTrustedPeer) {
  const secure = isRequestSecure(req, config, isTrustedPeer);
  const host = (config.trustProxy && isTrustedPeer && req.headers['x-forwarded-host'])
    ? String(req.headers['x-forwarded-host']).split(',')[0].trim()
    : String(req.headers.host || '').trim();
  if (!host) return '';
  return `${secure ? 'https' : 'http'}://${host}`;
}

export function createApp(configOverrides = {}, options = {}) {
  const config = loadConfig(configOverrides);
  const authStore = new AuthStore(config.authFile, config.bootstrapTokenFile);
  const sessionStore = new SessionStore(config.sessionsFile, config.sessionTtlMs);
  const hostsStore = new HostsStore(config.hostsFile);
  const deviceStore = new DeviceStore(config.devicesFile);
  const pairingMinter = options.pairingMinter || createPairingMinter(config);
  const webauthn = new WebAuthnManager(authStore, config);

  const passwordLimiter = new RateLimiter({
    windowMs: config.rateLimitWindowMs,
    maxAttempts: config.rateLimitMaxAttempts,
  });
  const webauthnLimiter = new RateLimiter({
    windowMs: config.rateLimitWindowMs,
    maxAttempts: config.webauthnRateLimitMaxAttempts,
  });

  function getSessionContext(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[config.cookieName] || '';
    const session = token ? sessionStore.getByToken(token) : null;
    return { cookies, token, session };
  }

  function ensureDeviceContext(req, isSecure, { forceCookie = false } = {}) {
    const cookies = parseCookies(req.headers.cookie);
    const rawDeviceId = cookies[config.deviceCookieName] || '';
    const { device, isNew, shouldSetCookie } = deviceStore.ensureDevice(rawDeviceId, {
      userAgent: req.headers['user-agent'] || '',
    });
    const deviceCookie = (shouldSetCookie || forceCookie)
      ? buildDeviceCookie(config, device.id, isSecure)
      : null;
    return { device, isNew, deviceCookie };
  }

  function listHostsForDevice(device) {
    const base = hostsStore.listForDashboard();
    const enrichedHosts = base.hosts.map((host) => {
      const paired = device ? deviceStore.getPairedHost(device.id, host.id) : null;
      return {
        ...host,
        pairedOnThisDevice: Boolean(paired),
        pairedAt: paired?.pairedAt || null,
        lastLaunchedAt: paired?.lastLaunchedAt || null,
        pairedMode: paired?.mode || null,
      };
    });
    return {
      ...base,
      hosts: enrichedHosts,
      device: device
        ? {
            id: device.id,
            label: device.label,
          }
        : null,
    };
  }

  function requireAuth(req, res) {
    const ctx = getSessionContext(req);
    if (!ctx.session) {
      sendJson(res, 401, { error: 'Authentication required' });
      return null;
    }
    return ctx;
  }

  function requireCsrfAndOrigin(req, res, session, rpContext, isSecure) {
    if (!verifySameOrigin(req, rpContext, isSecure)) {
      sendJson(res, 403, { error: 'Cross-origin request rejected' });
      return false;
    }
    const csrfHeader = req.headers['x-csrf-token'];
    if (!sessionStore.verifyCsrf(session, String(csrfHeader || ''))) {
      sendJson(res, 403, { error: 'Invalid or missing CSRF token' });
      return false;
    }
    return true;
  }

  async function handleApi(req, res, url, { clientIp, isSecure, rpContext, isTrustedPeer }) {
    const method = (req.method || 'GET').toUpperCase();
    const pathname = url.pathname;

    // Origin check on all mutating API requests
    if (method !== 'GET' && method !== 'HEAD') {
      if (!verifySameOrigin(req, rpContext, isSecure)) {
        return sendJson(res, 403, { error: 'Cross-origin request rejected' });
      }
    }

    // 1. Auth status (safe unauthenticated metadata only — ZERO host/pairing data)
    if (method === 'GET' && pathname === '/api/auth/status') {
      const initialized = authStore.isInitialized();
      const { session } = getSessionContext(req);
      const rpPasskeys = authStore.getRawPasskeys(rpContext.rpId);

      if (!session) {
        return sendJson(res, 200, {
          authenticated: false,
          initialized,
          hasPasskeys: initialized && rpPasskeys.length > 0,
          rpId: rpContext.rpId,
          rpName: config.rpName,
        });
      }

      const { device, deviceCookie } = ensureDeviceContext(req, isSecure);

      return sendJson(
        res,
        200,
        {
          authenticated: true,
          initialized: true,
          hasPasskeys: rpPasskeys.length > 0,
          passkeyCount: authStore.listPasskeys().length,
          rpId: rpContext.rpId,
          rpName: config.rpName,
          origin: rpContext.primaryOrigin,
          csrfToken: session.csrfToken,
          device: {
            id: device.id,
            label: device.label,
            pairedHostIds: deviceStore.getPairedHostIds(device.id),
          },
          session: {
            id: session.id,
            authMethod: session.authMethod,
            createdAt: session.createdAt,
            lastSeenAt: session.lastSeenAt,
            expiresAt: session.expiresAt,
          },
        },
        buildCookieHeaders([deviceCookie])
      );
    }

    // 2. First-run bootstrap setup (gated by data/bootstrap-token.txt)
    if (method === 'POST' && pathname === '/api/auth/bootstrap') {
      if (authStore.isInitialized()) {
        return sendJson(res, 409, { error: 'Hub password is already initialized' });
      }
      const limit = passwordLimiter.check(`bootstrap:${clientIp}`);
      if (!limit.allowed) {
        return sendJson(
          res,
          429,
          { error: 'Too many setup attempts. Please wait before trying again.' },
          { 'Retry-After': String(limit.retryAfterSec) }
        );
      }

      const body = await readJsonBody(req);
      const bootstrapToken = String(body.bootstrapToken || '').trim();
      const password = String(body.password || '');

      if (!authStore.verifyBootstrapToken(bootstrapToken)) {
        passwordLimiter.recordAttempt(`bootstrap:${clientIp}`);
        return sendJson(res, 403, { error: 'Invalid bootstrap token' });
      }

      if (password.length < MIN_PASSWORD_LENGTH) {
        return sendJson(res, 400, {
          error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
        });
      }

      await authStore.setPassword(password);
      passwordLimiter.reset(`bootstrap:${clientIp}`);

      const { token, session } = sessionStore.create({
        authMethod: 'bootstrap',
        userAgent: req.headers['user-agent'] || '',
        ip: clientIp,
      });

      const cookie = buildSessionCookie(config, token, config.sessionTtlMs / 1000, isSecure);
      const { device, deviceCookie } = ensureDeviceContext(req, isSecure, { forceCookie: true });
      return sendJson(
        res,
        200,
        {
          authenticated: true,
          csrfToken: session.csrfToken,
          device: {
            id: device.id,
            label: device.label,
          },
          session: {
            id: session.id,
            authMethod: session.authMethod,
            createdAt: session.createdAt,
            expiresAt: session.expiresAt,
          },
        },
        buildCookieHeaders([cookie, deviceCookie])
      );
    }

    // 3. Password login
    if (method === 'POST' && pathname === '/api/auth/login') {
      if (!authStore.isInitialized()) {
        return sendJson(res, 409, { error: 'Hub is not initialized yet. Complete bootstrap setup first.' });
      }
      const limit = passwordLimiter.check(`login:${clientIp}`);
      if (!limit.allowed) {
        return sendJson(
          res,
          429,
          { error: 'Too many login attempts. Please wait and try again.' },
          { 'Retry-After': String(limit.retryAfterSec) }
        );
      }

      const body = await readJsonBody(req);
      const password = typeof body.password === 'string' ? body.password : '';
      const valid = await authStore.verifyPassword(password);
      if (!valid) {
        const nextLimit = passwordLimiter.recordAttempt(`login:${clientIp}`);
        const headers = nextLimit.retryAfterSec ? { 'Retry-After': String(nextLimit.retryAfterSec) } : {};
        return sendJson(res, 401, { error: 'Invalid password' }, headers);
      }

      passwordLimiter.reset(`login:${clientIp}`);
      const { token, session } = sessionStore.create({
        authMethod: 'password',
        userAgent: req.headers['user-agent'] || '',
        ip: clientIp,
      });

      const cookie = buildSessionCookie(config, token, config.sessionTtlMs / 1000, isSecure);
      const { device, deviceCookie } = ensureDeviceContext(req, isSecure, { forceCookie: true });
      return sendJson(
        res,
        200,
        {
          authenticated: true,
          csrfToken: session.csrfToken,
          device: {
            id: device.id,
            label: device.label,
          },
          session: {
            id: session.id,
            authMethod: session.authMethod,
            createdAt: session.createdAt,
            expiresAt: session.expiresAt,
          },
        },
        buildCookieHeaders([cookie, deviceCookie])
      );
    }

    // 4. WebAuthn passwordless authentication options
    if (method === 'POST' && pathname === '/api/webauthn/auth/options') {
      if (!authStore.isInitialized()) {
        return sendJson(res, 409, { error: 'Hub is not initialized yet' });
      }
      const limit = webauthnLimiter.check(`wa-auth:${clientIp}`);
      if (!limit.allowed) {
        return sendJson(
          res,
          429,
          { error: 'Too many passkey sign-in attempts. Please try again shortly.' },
          { 'Retry-After': String(limit.retryAfterSec) }
        );
      }

      const result = await webauthn.createAuthenticationOptions(rpContext);
      if (!result.available) {
        return sendJson(res, 404, { error: `No passkeys registered for ${rpContext.rpId}` });
      }
      return sendJson(res, 200, {
        challengeId: result.challengeId,
        options: result.options,
      });
    }

    // 5. WebAuthn passwordless authentication verify
    if (method === 'POST' && pathname === '/api/webauthn/auth/verify') {
      if (!authStore.isInitialized()) {
        return sendJson(res, 409, { error: 'Hub is not initialized yet' });
      }
      const limit = webauthnLimiter.check(`wa-auth:${clientIp}`);
      if (!limit.allowed) {
        return sendJson(
          res,
          429,
          { error: 'Too many passkey sign-in attempts. Please try again shortly.' },
          { 'Retry-After': String(limit.retryAfterSec) }
        );
      }

      const body = await readJsonBody(req);
      try {
        const result = await webauthn.verifyAuthentication({
          challengeId: body.challengeId,
          response: body.response,
        });
        webauthnLimiter.reset(`wa-auth:${clientIp}`);

        const { token, session } = sessionStore.create({
          authMethod: 'passkey',
          userAgent: req.headers['user-agent'] || '',
          ip: clientIp,
        });
        const cookie = buildSessionCookie(config, token, config.sessionTtlMs / 1000, isSecure);
        const { device, deviceCookie } = ensureDeviceContext(req, isSecure, { forceCookie: true });
        return sendJson(
          res,
          200,
          {
            authenticated: true,
            passkeyLabel: result.passkeyLabel,
            csrfToken: session.csrfToken,
            device: {
              id: device.id,
              label: device.label,
            },
            session: {
              id: session.id,
              authMethod: session.authMethod,
              createdAt: session.createdAt,
              expiresAt: session.expiresAt,
            },
          },
          buildCookieHeaders([cookie, deviceCookie])
        );
      } catch (err) {
        webauthnLimiter.recordAttempt(`wa-auth:${clientIp}`);
        return sendJson(res, 401, { error: err.message || 'Passkey verification failed' });
      }
    }

    // ===== ALL ROUTES BELOW REQUIRE AUTHENTICATION =====
    const authCtx = requireAuth(req, res);
    if (!authCtx) return;
    const { token, session } = authCtx;

    if (method !== 'GET' && method !== 'HEAD') {
      if (!requireCsrfAndOrigin(req, res, session, rpContext, isSecure)) return;
    }

    // 6. Logout
    if (method === 'POST' && pathname === '/api/auth/logout') {
      sessionStore.revokeByToken(token);
      const clearCookie = buildSessionCookie(config, '', 0, isSecure);
      return sendJson(res, 200, { authenticated: false }, { 'Set-Cookie': clearCookie });
    }

    // 7. Change password
    if (method === 'POST' && pathname === '/api/auth/password') {
      const body = await readJsonBody(req);
      const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
      const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

      const ok = await authStore.verifyPassword(currentPassword);
      if (!ok) {
        return sendJson(res, 401, { error: 'Current password is incorrect' });
      }
      if (newPassword.length < MIN_PASSWORD_LENGTH) {
        return sendJson(res, 400, {
          error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
        });
      }
      await authStore.setPassword(newPassword);
      const revoked = sessionStore.revokeOthers(session.id);
      return sendJson(res, 200, { ok: true, revokedOtherSessions: revoked });
    }

    // 8. Sessions management
    if (method === 'GET' && pathname === '/api/sessions') {
      return sendJson(res, 200, { sessions: sessionStore.listSafe(session.id) });
    }

    if (method === 'POST' && pathname === '/api/sessions/revoke-others') {
      const revoked = sessionStore.revokeOthers(session.id);
      return sendJson(res, 200, { ok: true, revoked });
    }

    // 9. Passkey management
    if (method === 'GET' && pathname === '/api/passkeys') {
      return sendJson(res, 200, {
        rpId: rpContext.rpId,
        passkeys: authStore.listPasskeys(),
      });
    }

    if (method === 'POST' && pathname === '/api/webauthn/register/options') {
      const result = await webauthn.createRegistrationOptions(rpContext, session.id);
      return sendJson(res, 200, result);
    }

    if (method === 'POST' && pathname === '/api/webauthn/register/verify') {
      const body = await readJsonBody(req);
      try {
        const result = await webauthn.verifyRegistration({
          challengeId: body.challengeId,
          response: body.response,
          label: body.label,
          sessionId: session.id,
        });
        return sendJson(res, 201, result);
      } catch (err) {
        return sendJson(res, 400, { error: err.message || 'Failed to register passkey' });
      }
    }

    const passkeyDeleteMatch = pathname.match(/^\/api\/passkeys\/([^/]+)$/);
    if (method === 'DELETE' && passkeyDeleteMatch) {
      const credentialId = decodeURIComponent(passkeyDeleteMatch[1]);
      const deleted = authStore.deletePasskey(credentialId);
      if (!deleted) {
        return sendJson(res, 404, { error: 'Passkey not found' });
      }
      return sendJson(res, 200, { ok: true });
    }

    // 10. Device tracking inspection
    if (method === 'GET' && pathname === '/api/devices') {
      const { device, deviceCookie } = ensureDeviceContext(req, isSecure);
      return sendJson(
        res,
        200,
        {
          currentDeviceId: device.id,
          devices: deviceStore.listSafe(device.id),
        },
        buildCookieHeaders([deviceCookie])
      );
    }

    // 11. Hosts CRUD + two-way config/hosts.json sync
    if (method === 'GET' && pathname === '/api/hosts') {
      const { device, deviceCookie } = ensureDeviceContext(req, isSecure);
      return sendJson(res, 200, listHostsForDevice(device), buildCookieHeaders([deviceCookie]));
    }

    if (method === 'POST' && pathname === '/api/hosts') {
      const { device, deviceCookie } = ensureDeviceContext(req, isSecure);
      const body = await readJsonBody(req);
      try {
        const host = hostsStore.createHost(body);
        return sendJson(res, 201, { host, ...listHostsForDevice(device) }, buildCookieHeaders([deviceCookie]));
      } catch (err) {
        return sendJson(res, 400, { error: err.message }, buildCookieHeaders([deviceCookie]));
      }
    }

    if (method === 'POST' && pathname === '/api/hosts/reorder') {
      const { device, deviceCookie } = ensureDeviceContext(req, isSecure);
      const body = await readJsonBody(req);
      try {
        hostsStore.reorderHosts(body.orderedIds);
        return sendJson(res, 200, listHostsForDevice(device), buildCookieHeaders([deviceCookie]));
      } catch (err) {
        return sendJson(res, 400, { error: err.message }, buildCookieHeaders([deviceCookie]));
      }
    }

    const hostLaunchMatch = pathname.match(/^\/api\/hosts\/([^/]+)\/launch$/);
    if (method === 'POST' && hostLaunchMatch) {
      const id = decodeURIComponent(hostLaunchMatch[1]);
      const host = hostsStore.getById(id);
      if (!host) {
        return sendJson(res, 404, { error: 'Host not found' });
      }
      const body = await readJsonBody(req);
      const forceRepair = Boolean(body.forceRepair);
      const allowWithoutPairing = Boolean(body.allowWithoutPairing);

      const { device, deviceCookie } = ensureDeviceContext(req, isSecure);
      const cookieHeaders = buildCookieHeaders([deviceCookie]);
      const baseOrigin = resolveBaseOrigin(req, config, isTrustedPeer);
      const targetUrl = normalizeTargetUrl(host.url);
      const targetWithoutPairing = buildLaunchUrl(targetUrl, '', baseOrigin);
      const strategy = getHostMintStrategy(host);
      const alreadyPaired = deviceStore.isHostPaired(device.id, host.id);

      // Fast path: this device already paired with this host -> open directly without minting a new code
      if (alreadyPaired && !forceRepair) {
        deviceStore.touchHostLaunch(device.id, host.id);
        return sendJson(
          res,
          200,
          {
            id: host.id,
            name: host.name,
            url: targetWithoutPairing,
            launchUrl: targetWithoutPairing,
            targetUrl: targetWithoutPairing,
            mode: 'already-paired',
            paired: true,
            minted: false,
            forceRepair: false,
            canAutoMint: strategy.supported,
            hasPairingCode: false,
          },
          cookieHeaders
        );
      }

      // Dynamic minting path: local host or configured orcaEnvironment
      if (strategy.supported) {
        const wsAddress = derivePairingAddress(targetUrl, baseOrigin, config.rpOrigins[0] || '');
        try {
          const minted = await pairingMinter.mintPairingCode({
            host,
            address: wsAddress,
            rotate: forceRepair,
          });
          const launchUrl = buildLaunchUrl(targetUrl, minted.pairingCode, baseOrigin);
          deviceStore.markHostPaired(device.id, host.id, { mode: 'minted' });
          return sendJson(
            res,
            200,
            {
              id: host.id,
              name: host.name,
              url: launchUrl,
              launchUrl,
              targetUrl: targetWithoutPairing,
              mode: 'minted',
              paired: true,
              minted: true,
              forceRepair,
              canAutoMint: true,
              hasPairingCode: true,
            },
            cookieHeaders
          );
        } catch (err) {
          return sendJson(
            res,
            502,
            {
              error: err.message || `Failed to mint pairing code for ${host.name}`,
              code: err.code || 'MINT_FAILED',
              targetUrl: targetWithoutPairing,
              canAutoMint: true,
            },
            cookieHeaders
          );
        }
      }

      // Remote host without auto-minting configured yet
      if (allowWithoutPairing) {
        return sendJson(
          res,
          200,
          {
            id: host.id,
            name: host.name,
            url: targetWithoutPairing,
            launchUrl: targetWithoutPairing,
            targetUrl: targetWithoutPairing,
            mode: 'direct',
            paired: alreadyPaired,
            minted: false,
            forceRepair,
            canAutoMint: false,
            hasPairingCode: false,
          },
          cookieHeaders
        );
      }

      // Allow a single-use manually configured static pairingCode if it hasn't been consumed yet
      if (host.pairingCode) {
        const codeHash = hashPairingCode(host.pairingCode);
        const alreadyConsumed = forceRepair
          ? deviceStore.hasAnyDeviceConsumedStaticCode(host.id, codeHash)
          : deviceStore.hasOtherDeviceConsumedStaticCode(host.id, codeHash, device.id);

        if (!alreadyConsumed) {
          const launchUrl = buildLaunchUrl(targetUrl, host.pairingCode, baseOrigin);
          deviceStore.markHostPaired(device.id, host.id, {
            mode: 'static',
            staticCodeHash: codeHash,
          });
          return sendJson(
            res,
            200,
            {
              id: host.id,
              name: host.name,
              url: launchUrl,
              launchUrl,
              targetUrl: targetWithoutPairing,
              mode: 'static',
              paired: true,
              minted: false,
              forceRepair,
              canAutoMint: false,
              hasPairingCode: true,
            },
            cookieHeaders
          );
        }

        return sendJson(
          res,
          422,
          {
            error: `Auto-minting is not configured for ${host.name} yet, and its saved pairing code was already used. Configure an Orca environment for automatic minting, paste a fresh pairing code in Edit Host, or launch directly.`,
            code: 'AUTO_MINT_UNAVAILABLE',
            reason: 'static_code_consumed',
            targetUrl: targetWithoutPairing,
            canAutoMint: false,
          },
          cookieHeaders
        );
      }

      return sendJson(
        res,
        422,
        {
          error: `Auto-minting is not configured for ${host.name} yet. Set an Orca environment in host settings to mint pairing codes automatically, paste a fresh pairing code manually, or launch directly.`,
          code: 'AUTO_MINT_UNAVAILABLE',
          reason: forceRepair ? 'repair_requires_auto_mint' : 'no_pairing_configured',
          targetUrl: targetWithoutPairing,
          canAutoMint: false,
        },
        cookieHeaders
      );
    }

    const hostRevealMatch = pathname.match(/^\/api\/hosts\/([^/]+)\/reveal$/);
    if (method === 'POST' && hostRevealMatch) {
      const id = decodeURIComponent(hostRevealMatch[1]);
      const host = hostsStore.getById(id);
      if (!host) {
        return sendJson(res, 404, { error: 'Host not found' });
      }
      return sendJson(res, 200, {
        id: host.id,
        pairingCode: host.pairingCode || '',
      });
    }

    const hostItemMatch = pathname.match(/^\/api\/hosts\/([^/]+)$/);
    if (hostItemMatch) {
      const id = decodeURIComponent(hostItemMatch[1]);
      if (method === 'PUT') {
        const { device, deviceCookie } = ensureDeviceContext(req, isSecure);
        const body = await readJsonBody(req);
        try {
          const host = hostsStore.updateHost(id, body);
          if (!host) {
            return sendJson(res, 404, { error: 'Host not found' }, buildCookieHeaders([deviceCookie]));
          }
          return sendJson(res, 200, { host, ...listHostsForDevice(device) }, buildCookieHeaders([deviceCookie]));
        } catch (err) {
          return sendJson(res, 400, { error: err.message }, buildCookieHeaders([deviceCookie]));
        }
      }
      if (method === 'DELETE') {
        const { device, deviceCookie } = ensureDeviceContext(req, isSecure);
        const deleted = hostsStore.deleteHost(id);
        if (!deleted) {
          return sendJson(res, 404, { error: 'Host not found' }, buildCookieHeaders([deviceCookie]));
        }
        deviceStore.removeHostFromAllDevices(id);
        return sendJson(res, 200, listHostsForDevice(device), buildCookieHeaders([deviceCookie]));
      }
    }

    return sendJson(res, 404, { error: 'Not found' });
  }

  function serveStatic(res, asset) {
    if (!fs.existsSync(asset.file)) {
      sendJson(res, 404, { error: 'Asset not found' });
      return;
    }
    const content = fs.readFileSync(asset.file);
    applySecurityHeaders(res, false);
    res.writeHead(200, {
      'Content-Type': asset.contentType,
      'Content-Length': content.length,
      'Cache-Control': asset.cacheControl,
    });
    res.end(content);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const isTrustedPeer = isTrustedProxyPeer(req.socket?.remoteAddress);
      const isSecure = isRequestSecure(req, config, isTrustedPeer);
      const clientIp = getClientIp(req, config, isTrustedPeer);
      const rpContext = resolveRequestRp(req, config, isTrustedPeer);
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

      if (url.pathname === '/healthz') {
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url, { clientIp, isSecure, rpContext, isTrustedPeer });
        return;
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && STATIC_FILES.has(url.pathname)) {
        serveStatic(res, STATIC_FILES.get(url.pathname));
        return;
      }

      // Optional subpath reverse-proxying (e.g. /plex/* -> http://127.0.0.1:6768)
      const proxyRoute = matchProxyRoute(url.pathname, hostsStore);
      if (proxyRoute) {
        if (config.proxyRequireAuth || proxyRoute.host.requireAuth) {
          const { session } = getSessionContext(req);
          if (!session) {
            return sendJson(res, 401, { error: 'Authentication required' });
          }
        }
        proxyHttpRequest(req, res, proxyRoute, url.search, {
          clientIp,
          proto: isSecure ? 'https' : 'http',
        });
        return;
      }

      applySecurityHeaders(res, false);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (err) {
      if (!res.headersSent) {
        const status = err.statusCode && Number.isInteger(err.statusCode) ? err.statusCode : 500;
        sendJson(res, status, {
          error: status >= 500 ? 'Internal server error' : err.message,
        });
      } else {
        res.destroy();
      }
    }
  });

  const activeSockets = new Set();

  server.on('upgrade', (req, socket, head) => {
    activeSockets.add(socket);
    socket.once('close', () => activeSockets.delete(socket));
    try {
      const isTrustedPeer = isTrustedProxyPeer(req.socket?.remoteAddress);
      const isSecure = isRequestSecure(req, config, isTrustedPeer);
      const clientIp = getClientIp(req, config, isTrustedPeer);
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

      const proxyRoute = matchProxyRoute(url.pathname, hostsStore);
      if (!proxyRoute) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }

      if (config.proxyRequireAuth || proxyRoute.host.requireAuth) {
        const { session } = getSessionContext(req);
        if (!session) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
          socket.destroy();
          return;
        }
      }

      proxyWebSocketUpgrade(req, socket, head, proxyRoute, url.search, {
        clientIp,
        proto: isSecure ? 'https' : 'http',
      });
    } catch {
      if (!socket.destroyed) {
        socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
      }
    }
  });

  return {
    server,
    config,
    stores: {
      authStore,
      sessionStore,
      hostsStore,
      deviceStore,
      webauthn,
    },
    listen(port = config.port, host = config.host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          const addr = server.address();
          resolve({
            host: typeof addr === 'object' && addr ? addr.address : host,
            port: typeof addr === 'object' && addr ? addr.port : port,
          });
        });
      });
    },
    close() {
      return new Promise((resolve, reject) => {
        for (const sock of activeSockets) {
          if (!sock.destroyed) sock.destroy();
        }
        activeSockets.clear();
        server.close((err) => (err ? reject(err) : resolve()));
        if (typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        }
      });
    },
  };
}
