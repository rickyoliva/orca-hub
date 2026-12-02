import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseIntPositive(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number.parseInt(String(value), 10);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

export function loadConfig(overrides = {}) {
  const env = { ...process.env, ...overrides };
  const dataDir = path.resolve(ROOT_DIR, env.DATA_DIR || 'data');
  const configDir = path.resolve(ROOT_DIR, env.CONFIG_DIR || 'config');
  const rpOriginRaw = env.RP_ORIGIN || 'http://localhost:6769';
  const rpOrigins = rpOriginRaw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const sessionTtlDays = parseIntPositive(env.SESSION_TTL_DAYS, 30);
  const sessionTtlMs = env.SESSION_TTL_MS
    ? parseIntPositive(env.SESSION_TTL_MS, sessionTtlDays * 24 * 60 * 60 * 1000)
    : sessionTtlDays * 24 * 60 * 60 * 1000;

  return {
    host: env.HOST || '127.0.0.1',
    port: env.PORT !== undefined ? Number.parseInt(String(env.PORT), 10) : 6769,
    dataDir,
    configDir,
    hostsFile: path.join(configDir, 'hosts.json'),
    authFile: path.join(dataDir, 'auth.json'),
    sessionsFile: path.join(dataDir, 'sessions.json'),
    devicesFile: path.join(dataDir, 'devices.json'),
    bootstrapTokenFile: path.join(dataDir, 'bootstrap-token.txt'),
    rpName: env.RP_NAME || 'Orca Hub',
    rpId: (env.RP_ID || 'localhost').trim().toLowerCase(),
    rpOrigins,
    allowLocalhostRp: parseBool(env.ALLOW_LOCALHOST_RP, true),
    trustProxy: parseBool(env.TRUST_PROXY, true),
    forceSecureCookie: parseBool(env.FORCE_SECURE_COOKIE, false),
    proxyRequireAuth: parseBool(env.PROXY_REQUIRE_AUTH, false),
    sessionTtlMs,
    cookieName: env.COOKIE_NAME || 'orca_hub_session',
    deviceCookieName: env.DEVICE_COOKIE_NAME || 'orca_hub_device',
    deviceCookieMaxAgeSec: parseIntPositive(env.DEVICE_COOKIE_MAX_AGE_DAYS, 365) * 24 * 60 * 60,
    orcaBin: String(env.ORCA_BIN || '').trim(),
    orcaPairTimeoutMs: parseIntPositive(env.ORCA_PAIR_TIMEOUT_MS, 20_000),
    rateLimitWindowMs: parseIntPositive(env.RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    rateLimitMaxAttempts: parseIntPositive(env.RATE_LIMIT_MAX_ATTEMPTS, 10),
    webauthnRateLimitMaxAttempts: parseIntPositive(env.WEBAUTHN_RATE_LIMIT_MAX_ATTEMPTS, 25),
    challengeTtlMs: parseIntPositive(env.CHALLENGE_TTL_MS, 5 * 60 * 1000),
  };
}
