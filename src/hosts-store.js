import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJsonSync, enforceModeSync, ensureDirSync } from './fs-utils.js';
import { maskPairingCode, normalizePairingInput, normalizeTargetUrl } from './pairing.js';

const RESERVED_SLUGS = new Set([
  'api',
  'vendor',
  'assets',
  'health',
  'healthz',
  'styles.css',
  'app.js',
  'favicon.svg',
  'favicon.ico',
]);

const VALID_ICONS = new Set(['server', 'laptop', 'smartphone', 'terminal', 'cpu', 'globe', 'cloud', 'box']);
const SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;
const ORCA_ENV_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,63}$/;

export function isLoopbackUpstream(upstream) {
  if (!upstream || typeof upstream !== 'string') return false;
  try {
    const parsed = new URL(upstream);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
}

export function getHostMintStrategy(host) {
  if (!host || typeof host !== 'object') {
    return { supported: false, mode: 'none', environment: '' };
  }
  const env = typeof host.orcaEnvironment === 'string' ? host.orcaEnvironment.trim() : '';
  if (env) {
    return {
      supported: true,
      mode: env.toLowerCase() === 'local' ? 'local' : 'environment',
      environment: env,
    };
  }
  if (isLoopbackUpstream(host.upstream)) {
    return {
      supported: true,
      mode: 'local',
      environment: '',
    };
  }
  return { supported: false, mode: 'none', environment: '' };
}

function normalizeOrcaEnvironment(rawEnv) {
  if (rawEnv === undefined || rawEnv === null) return '';
  if (typeof rawEnv !== 'string') {
    throw new Error('orcaEnvironment must be a string');
  }
  const trimmed = rawEnv.trim();
  if (!trimmed) return '';
  if (!ORCA_ENV_REGEX.test(trimmed)) {
    throw new Error('orcaEnvironment must start with a letter or digit and contain only safe identifier characters');
  }
  return trimmed;
}

export function createDefaultHostsPayload() {
  return {
    version: 1,
    hosts: [
      {
        id: 'plex',
        name: 'Plex',
        slug: 'plex',
        url: '/plex/',
        description: 'Local Orca runtime (127.0.0.1)',
        upstream: 'http://127.0.0.1:6768',
        pairingCode: '',
        icon: 'server',
        accent: '#38bdf8',
        enabled: true,
        requireAuth: false,
      },
      {
        id: 'mac',
        name: 'Mac',
        slug: 'mac',
        url: '/mac/',
        description: 'Remote Orca runtime via Tailscale (100.64.0.2)',
        upstream: '',
        pairingCode: '',
        icon: 'laptop',
        accent: '#a78bfa',
        enabled: true,
        requireAuth: false,
      },
      {
        id: 's23u',
        name: 'S23U',
        slug: 's23u',
        url: '/s23u/',
        description: 'Mobile Orca runtime via Tailscale (100.64.0.3)',
        upstream: '',
        pairingCode: '',
        icon: 'smartphone',
        accent: '#34d399',
        enabled: true,
        requireAuth: false,
      },
    ],
  };
}

function deriveSlug(rawSlug, rawUrl, rawName) {
  let candidate = String(rawSlug || '').trim().toLowerCase();
  if (!candidate && typeof rawUrl === 'string' && rawUrl.trim().startsWith('/')) {
    const firstSeg = rawUrl.trim().replace(/^\/+/, '').split('/')[0];
    candidate = firstSeg.toLowerCase();
  }
  if (!candidate && typeof rawName === 'string') {
    candidate = rawName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
  }
  return candidate;
}

function normalizeUpstream(rawUpstream) {
  if (rawUpstream === undefined || rawUpstream === null) return '';
  if (typeof rawUpstream !== 'string') {
    throw new Error('Upstream must be a string');
  }
  const trimmed = rawUpstream.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Upstream must be a valid http:// or https:// URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Upstream must use http:// or https://');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function validateAndNormalizeHost(input, existing = null) {
  if (!input || typeof input !== 'object') {
    throw new Error('Host entry must be an object');
  }

  const name = String(input.name ?? existing?.name ?? '').trim();
  if (!name || name.length > 64) {
    throw new Error('Host name is required (1–64 characters)');
  }

  const rawUrl = input.url ?? existing?.url;
  const url = normalizeTargetUrl(rawUrl);

  const slug = deriveSlug(input.slug ?? existing?.slug, url, name);
  if (slug) {
    if (!SLUG_REGEX.test(slug)) {
      throw new Error('Slug must start with a letter or digit and contain only lowercase a-z, 0-9, -, _');
    }
    if (RESERVED_SLUGS.has(slug)) {
      throw new Error(`Slug "${slug}" is reserved by orca-hub`);
    }
  }

  const id = String(input.id || existing?.id || slug || crypto.randomBytes(6).toString('hex')).trim();
  if (!id || id.length > 64) {
    throw new Error('Invalid host id');
  }

  const description = String(input.description ?? existing?.description ?? '').trim().slice(0, 180);
  const upstream = normalizeUpstream(
    input.upstream !== undefined ? input.upstream : existing?.upstream ?? ''
  );

  if (upstream && !slug) {
    throw new Error('A valid slug is required when upstream reverse-proxying is configured');
  }

  let pairingCode = existing?.pairingCode || '';
  if (input.pairingAction === 'clear') {
    pairingCode = '';
  } else if (input.pairingAction === 'replace') {
    pairingCode = normalizePairingInput(input.pairingCode ?? '');
  } else if (input.pairingAction === 'keep') {
    pairingCode = existing?.pairingCode || '';
  } else if (input.pairingCode !== undefined) {
    pairingCode = normalizePairingInput(input.pairingCode);
  }

  const iconRaw = String(input.icon ?? existing?.icon ?? 'server').trim().toLowerCase();
  const icon = VALID_ICONS.has(iconRaw) ? iconRaw : 'server';

  const accentRaw = String(input.accent ?? existing?.accent ?? '#38bdf8').trim();
  const accent = HEX_COLOR_REGEX.test(accentRaw) ? accentRaw : '#38bdf8';

  const enabled = input.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled ?? true);
  const requireAuth = input.requireAuth !== undefined ? Boolean(input.requireAuth) : (existing?.requireAuth ?? false);
  const orcaEnvironment = normalizeOrcaEnvironment(
    input.orcaEnvironment !== undefined ? input.orcaEnvironment : existing?.orcaEnvironment ?? ''
  );

  return {
    id,
    name,
    slug,
    url,
    description,
    upstream,
    orcaEnvironment,
    pairingCode,
    icon,
    accent,
    enabled,
    requireAuth,
  };
}

export class HostsStore {
  constructor(hostsFile) {
    this.hostsFile = hostsFile;
    this.hosts = [];
    this.lastStatKey = '';
    this.lastValidUpdatedAt = null;
    this.diskWarning = null;
    ensureDirSync(path.dirname(this.hostsFile), 0o700);
    this._seedIfMissing();
    this.reloadIfChanged(true);
  }

  _seedIfMissing() {
    if (!fs.existsSync(this.hostsFile)) {
      const seed = createDefaultHostsPayload();
      atomicWriteJsonSync(this.hostsFile, seed, 0o600);
    } else {
      enforceModeSync(this.hostsFile, 0o600);
    }
  }

  _getStatKey(stat) {
    return `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
  }

  reloadIfChanged(force = false) {
    if (!fs.existsSync(this.hostsFile)) {
      this.diskWarning = 'config/hosts.json was removed from disk; displaying last valid configuration in memory.';
      return;
    }

    let stat;
    try {
      stat = fs.statSync(this.hostsFile);
    } catch (err) {
      this.diskWarning = `Unable to stat config/hosts.json: ${err.message}`;
      return;
    }

    const statKey = this._getStatKey(stat);
    if (!force && statKey === this.lastStatKey) {
      return;
    }

    try {
      const raw = fs.readFileSync(this.hostsFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.hosts)) {
        throw new Error('Expected JSON object with a "hosts" array');
      }

      const seenIds = new Set();
      const seenSlugs = new Set();
      const normalized = [];

      for (let i = 0; i < parsed.hosts.length; i += 1) {
        const host = validateAndNormalizeHost(parsed.hosts[i], null);
        if (seenIds.has(host.id)) {
          throw new Error(`Duplicate host id "${host.id}" at index ${i}`);
        }
        seenIds.add(host.id);
        if (host.slug) {
          if (seenSlugs.has(host.slug)) {
            throw new Error(`Duplicate host slug "${host.slug}" at index ${i}`);
          }
          seenSlugs.add(host.slug);
        }
        normalized.push(host);
      }

      this.hosts = normalized;
      this.lastStatKey = statKey;
      this.lastValidUpdatedAt = new Date(stat.mtimeMs).toISOString();
      this.diskWarning = null;
      enforceModeSync(this.hostsFile, 0o600);
    } catch (err) {
      // Keep last valid state in memory and surface warning instead of crashing
      this.lastStatKey = statKey;
      this.diskWarning = `config/hosts.json failed validation (${err.message}). Keeping last valid configuration until fixed.`;
    }
  }

  _persist(nextHosts) {
    const payload = {
      version: 1,
      hosts: nextHosts,
    };
    atomicWriteJsonSync(this.hostsFile, payload, 0o600);
    const stat = fs.statSync(this.hostsFile);
    this.hosts = nextHosts;
    this.lastStatKey = this._getStatKey(stat);
    this.lastValidUpdatedAt = new Date(stat.mtimeMs).toISOString();
    this.diskWarning = null;
  }

  _assertNoDuplicates(hosts) {
    const ids = new Set();
    const slugs = new Set();
    for (const h of hosts) {
      if (ids.has(h.id)) throw new Error(`A host with id "${h.id}" already exists`);
      ids.add(h.id);
      if (h.slug) {
        if (slugs.has(h.slug)) throw new Error(`A host with slug "${h.slug}" already exists`);
        slugs.add(h.slug);
      }
    }
  }

  toPublicHost(host) {
    const mintStrategy = getHostMintStrategy(host);
    return {
      id: host.id,
      name: host.name,
      slug: host.slug,
      url: host.url,
      description: host.description,
      upstream: host.upstream,
      orcaEnvironment: host.orcaEnvironment || '',
      canAutoMint: mintStrategy.supported,
      mintMode: mintStrategy.mode,
      icon: host.icon,
      accent: host.accent,
      enabled: host.enabled,
      requireAuth: host.requireAuth,
      hasPairingCode: Boolean(host.pairingCode),
      pairingPreview: maskPairingCode(host.pairingCode),
    };
  }

  listForDashboard() {
    this.reloadIfChanged();
    return {
      hosts: this.hosts.map((h) => this.toPublicHost(h)),
      configPath: this.hostsFile,
      lastUpdatedAt: this.lastValidUpdatedAt,
      warning: this.diskWarning,
    };
  }

  getById(id) {
    this.reloadIfChanged();
    return this.hosts.find((h) => h.id === id) || null;
  }

  getProxyTargetBySlug(slug) {
    this.reloadIfChanged();
    if (!slug || RESERVED_SLUGS.has(slug)) return null;
    return this.hosts.find((h) => h.enabled && h.slug === slug && Boolean(h.upstream)) || null;
  }

  createHost(input) {
    this.reloadIfChanged();
    const host = validateAndNormalizeHost(input, null);
    const next = [...this.hosts, host];
    this._assertNoDuplicates(next);
    this._persist(next);
    return this.toPublicHost(host);
  }

  updateHost(id, input) {
    this.reloadIfChanged();
    const idx = this.hosts.findIndex((h) => h.id === id);
    if (idx < 0) return null;
    const existing = this.hosts[idx];
    const updated = validateAndNormalizeHost({ ...input, id: existing.id }, existing);
    const next = this.hosts.slice();
    next[idx] = updated;
    this._assertNoDuplicates(next);
    this._persist(next);
    return this.toPublicHost(updated);
  }

  deleteHost(id) {
    this.reloadIfChanged();
    const next = this.hosts.filter((h) => h.id !== id);
    if (next.length === this.hosts.length) return false;
    this._persist(next);
    return true;
  }

  reorderHosts(orderedIds) {
    this.reloadIfChanged();
    if (!Array.isArray(orderedIds)) {
      throw new Error('orderedIds must be an array');
    }
    const byId = new Map(this.hosts.map((h) => [h.id, h]));
    if (orderedIds.length !== this.hosts.length) {
      throw new Error('orderedIds must include every host exactly once');
    }
    const next = [];
    const seen = new Set();
    for (const id of orderedIds) {
      if (seen.has(id) || !byId.has(id)) {
        throw new Error(`Invalid or duplicate host id "${id}" in reorder payload`);
      }
      seen.add(id);
      next.push(byId.get(id));
    }
    this._persist(next);
    return next.map((h) => this.toPublicHost(h));
  }
}
