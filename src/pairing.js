/**
 * Pairing link normalization and subpath-safe URL construction for Orca Web.
 *
 * Orca Web's client (`fr()` in web bundle) parses `#pairing=<code>` (or `#pair=`,
 * `#code=`, `#token=`) from `window.location.hash` and immediately strips the hash
 * with `hr()` after pairing. We ALWAYS emit `#pairing=<code>` fragments (never query
 * strings) so secrets are never sent in HTTP requests or logged by reverse proxies.
 */

const MAX_PAIRING_LENGTH = 132096;
const PAIRING_PARAM_KEYS = ['pairing', 'pair', 'code', 'token'];
const VALID_TOKEN_PATTERN = /^[A-Za-z0-9+/_=-]+$/;

/**
 * Extract a normalized raw pairing token from:
 * - empty string -> ""
 * - `orca://pair?code=...` or `orca://pair#...`
 * - Full HTTP(S) URL with `#pairing=...`, `#pair=...`, `#code=...`, `#token=...`, `#orca://pair?code=...`, or `?pairing=...`
 * - Fragment-only `#pairing=...` or `pairing=...`
 * - Raw base64 / base64url pairing token
 */
export function normalizePairingInput(rawInput) {
  if (rawInput === undefined || rawInput === null) return '';
  if (typeof rawInput !== 'string') {
    throw new Error('Pairing input must be a string');
  }

  let value = rawInput.trim();
  if (!value) return '';
  if (value.length > MAX_PAIRING_LENGTH) {
    throw new Error('Pairing code exceeds maximum allowed length');
  }

  // Strip surrounding angle brackets or quotes if copied from terminals/markdown
  if (
    (value.startsWith('<') && value.endsWith('>')) ||
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }

  if (!value) return '';

  // Case 1: orca://pair?code=... or orca://pair#...
  if (value.toLowerCase().startsWith('orca://')) {
    return extractFromOrcaUri(value);
  }

  // Case 2: Full http:// or https:// URL
  if (/^https?:\/\//i.test(value)) {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error('Invalid pairing URL');
    }
    const fromHash = extractFromHashString(parsed.hash);
    if (fromHash) return validateToken(fromHash);
    const fromQuery = extractFromSearchParams(parsed.searchParams);
    if (fromQuery) return validateToken(fromQuery);
    throw new Error('URL does not contain a pairing code in #pairing= or ?pairing=');
  }

  // Case 3: Fragment or key=value format (e.g. #pairing=... or pairing=...)
  if (value.startsWith('#')) {
    const fromHash = extractFromHashString(value);
    if (fromHash) return validateToken(fromHash);
    throw new Error('Empty pairing fragment');
  }

  for (const key of PAIRING_PARAM_KEYS) {
    if (value.toLowerCase().startsWith(`${key}=`)) {
      const params = new URLSearchParams(value);
      const extracted = extractFromSearchParams(params);
      if (extracted) return validateToken(extracted);
    }
  }

  // Case 4: Raw base64/base64url token
  return validateToken(value);
}

function extractFromOrcaUri(uri) {
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    throw new Error('Invalid orca:// pairing link');
  }
  if (parsed.protocol.toLowerCase() !== 'orca:' || parsed.hostname.toLowerCase() !== 'pair') {
    throw new Error('Expected an orca://pair link');
  }
  const code =
    extractFromSearchParams(parsed.searchParams) ||
    extractFromHashString(parsed.hash);
  if (!code) {
    throw new Error('orca://pair link is missing a code parameter');
  }
  return validateToken(code);
}

function extractFromSearchParams(params) {
  for (const key of PAIRING_PARAM_KEYS) {
    const val = params.get(key);
    if (val && val.trim()) {
      const trimmed = val.trim();
      if (trimmed.toLowerCase().startsWith('orca://')) {
        return extractFromOrcaUri(trimmed);
      }
      return trimmed;
    }
  }
  return '';
}

function extractFromHashString(hash) {
  const cleaned = String(hash || '').replace(/^#/, '').trim();
  if (!cleaned) return '';
  if (cleaned.toLowerCase().startsWith('orca://')) {
    return extractFromOrcaUri(cleaned);
  }
  if (cleaned.includes('=')) {
    const params = new URLSearchParams(cleaned);
    const extracted = extractFromSearchParams(params);
    if (extracted) return extracted;
  }
  return cleaned;
}

function validateToken(token) {
  const cleaned = token.trim();
  if (!cleaned) {
    throw new Error('Pairing code is empty');
  }
  if (/\s/.test(cleaned)) {
    throw new Error('Pairing code must not contain whitespace');
  }
  if (!VALID_TOKEN_PATTERN.test(cleaned)) {
    throw new Error('Pairing code contains invalid characters');
  }
  if (cleaned.length < 8) {
    throw new Error('Pairing code looks too short to be valid');
  }
  return cleaned;
}

/**
 * Ensure subpath URLs have a trailing slash before `#` so Orca Web's relative
 * `./assets/...` references resolve under `/<slug>/assets/...` instead of `/assets/...`.
 * Also strips any query string `?pairing=` or existing hash fragments.
 */
export function normalizeTargetUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Target URL is required');
  }
  const trimmed = rawUrl.trim();

  // Relative path like /plex or /plex/
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) {
      throw new Error('Protocol-relative URLs are not allowed');
    }
    const parsed = new URL(trimmed, 'https://placeholder.local');
    let pathname = parsed.pathname.replace(/\/{2,}/g, '/');
    if (!pathname.endsWith('/')) {
      pathname = `${pathname}/`;
    }
    // Strip any pairing query params just in case
    for (const key of PAIRING_PARAM_KEYS) {
      parsed.searchParams.delete(key);
    }
    const search = parsed.searchParams.toString();
    return search ? `${pathname}?${search}` : pathname;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Target URL must be a valid relative path (e.g. /plex/) or http(s) URL');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Target URL must use http://, https://, or a relative /path/');
  }

  // Strip any accidental pairing query params or hash fragments
  for (const key of PAIRING_PARAM_KEYS) {
    parsed.searchParams.delete(key);
  }
  parsed.hash = '';

  // Ensure trailing slash on path (root `/` already ends with `/`; `/plex` -> `/plex/`)
  if (!parsed.pathname.endsWith('/')) {
    parsed.pathname = `${parsed.pathname}/`;
  }

  return parsed.toString();
}

/**
 * Build the final launch URL for a host.
 * Always appends `#pairing=<encoded>` as a URL fragment (never `?pairing=`).
 */
export function buildLaunchUrl(targetUrl, pairingCode, baseOrigin = '') {
  const normalizedTarget = normalizeTargetUrl(targetUrl);
  const resolved = normalizedTarget.startsWith('/') && baseOrigin
    ? `${baseOrigin.replace(/\/+$/, '')}${normalizedTarget}`
    : normalizedTarget;

  const cleanCode = pairingCode ? normalizePairingInput(pairingCode) : '';
  if (!cleanCode) {
    return resolved;
  }
  return `${resolved}#pairing=${encodeURIComponent(cleanCode)}`;
}

/**
 * Return a non-sensitive masked preview of a pairing code for UI display.
 */
export function maskPairingCode(code) {
  if (!code || typeof code !== 'string') return '';
  const trimmed = code.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••';
  return `••••••••${trimmed.slice(-4)}`;
}
