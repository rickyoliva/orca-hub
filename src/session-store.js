import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJsonSync, enforceModeSync, ensureDirSync } from './fs-utils.js';

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class SessionStore {
  constructor(sessionsFile, ttlMs) {
    this.sessionsFile = sessionsFile;
    this.ttlMs = ttlMs;
    this.sessions = new Map(); // tokenHash -> session record
    ensureDirSync(path.dirname(this.sessionsFile), 0o700);
    this._load();
  }

  _load() {
    if (!fs.existsSync(this.sessionsFile)) {
      this._save();
      return;
    }
    try {
      const raw = fs.readFileSync(this.sessionsFile, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed.sessions) ? parsed.sessions : [];
      const now = Date.now();
      for (const item of list) {
        if (item && item.tokenHash && item.expiresAt && Date.parse(item.expiresAt) > now) {
          this.sessions.set(item.tokenHash, item);
        }
      }
      enforceModeSync(this.sessionsFile, 0o600);
    } catch {
      this.sessions.clear();
    }
  }

  _save() {
    const payload = {
      version: 1,
      sessions: Array.from(this.sessions.values()),
    };
    atomicWriteJsonSync(this.sessionsFile, payload, 0o600);
  }

  pruneExpired() {
    const now = Date.now();
    let changed = false;
    for (const [tokenHash, session] of this.sessions.entries()) {
      if (Date.parse(session.expiresAt) <= now) {
        this.sessions.delete(tokenHash);
        changed = true;
      }
    }
    if (changed) this._save();
  }

  create({ authMethod = 'password', userAgent = '', ip = '' } = {}) {
    this.pruneExpired();
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const now = Date.now();
    const record = {
      id: crypto.randomBytes(12).toString('hex'),
      tokenHash,
      csrfToken: crypto.randomBytes(32).toString('base64url'),
      authMethod,
      userAgent: String(userAgent || '').slice(0, 200),
      ip: String(ip || '').slice(0, 64),
      createdAt: new Date(now).toISOString(),
      lastSeenAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.ttlMs).toISOString(),
    };
    this.sessions.set(tokenHash, record);
    this._save();
    return { token: rawToken, session: record };
  }

  getByToken(rawToken) {
    if (typeof rawToken !== 'string' || rawToken.length < 16) return null;
    const tokenHash = hashToken(rawToken);
    const session = this.sessions.get(tokenHash);
    if (!session) return null;
    if (Date.parse(session.expiresAt) <= Date.now()) {
      this.sessions.delete(tokenHash);
      this._save();
      return null;
    }
    // Touch lastSeenAt at most once per 60s to avoid excessive disk writes
    const now = Date.now();
    if (now - Date.parse(session.lastSeenAt) > 60_000) {
      session.lastSeenAt = new Date(now).toISOString();
      this._save();
    }
    return session;
  }

  verifyCsrf(session, candidateToken) {
    if (!session || typeof candidateToken !== 'string') return false;
    return timingSafeHexEqual(session.csrfToken, candidateToken);
  }

  revokeByToken(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken) return false;
    const tokenHash = hashToken(rawToken);
    const deleted = this.sessions.delete(tokenHash);
    if (deleted) this._save();
    return deleted;
  }

  revokeOthers(currentSessionId) {
    let removed = 0;
    for (const [tokenHash, session] of this.sessions.entries()) {
      if (session.id !== currentSessionId) {
        this.sessions.delete(tokenHash);
        removed += 1;
      }
    }
    if (removed > 0) this._save();
    return removed;
  }

  revokeAll() {
    const count = this.sessions.size;
    this.sessions.clear();
    if (count > 0) this._save();
    return count;
  }

  listSafe(currentSessionId) {
    this.pruneExpired();
    return Array.from(this.sessions.values()).map((s) => ({
      id: s.id,
      current: s.id === currentSessionId,
      authMethod: s.authMethod,
      userAgent: s.userAgent,
      ip: s.ip,
      createdAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      expiresAt: s.expiresAt,
    }));
  }
}
