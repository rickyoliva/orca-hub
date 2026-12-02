import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { atomicWriteFileSync, atomicWriteJsonSync, enforceModeSync, ensureDirSync } from './fs-utils.js';

const scryptAsync = promisify(crypto.scrypt);

const SCRYPT_PARAMS = {
  N: 32768,
  r: 8,
  p: 1,
  keylen: 64,
  maxmem: 64 * 1024 * 1024,
};

export const MIN_PASSWORD_LENGTH = 10;

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long`);
  }
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, SCRYPT_PARAMS.keylen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: SCRYPT_PARAMS.maxmem,
  });
  return {
    algorithm: 'scrypt',
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    keylen: SCRYPT_PARAMS.keylen,
    salt: salt.toString('base64'),
    hash: Buffer.from(derived).toString('base64'),
    updatedAt: new Date().toISOString(),
  };
}

export async function verifyPasswordHash(password, stored) {
  if (typeof password !== 'string' || !stored || stored.algorithm !== 'scrypt') {
    return false;
  }
  if (!stored.salt || !stored.hash) return false;
  const salt = Buffer.from(stored.salt, 'base64');
  const expected = Buffer.from(stored.hash, 'base64');
  const keylen = stored.keylen || expected.length;
  const N = stored.N || SCRYPT_PARAMS.N;
  const r = stored.r || SCRYPT_PARAMS.r;
  const p = stored.p || SCRYPT_PARAMS.p;
  const maxmem = Math.max(SCRYPT_PARAMS.maxmem, 256 * N * r);
  const derived = Buffer.from(await scryptAsync(password, salt, keylen, { N, r, p, maxmem }));
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function timingSafeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function defaultAuthData() {
  return {
    version: 1,
    userId: crypto.randomBytes(16).toString('base64url'),
    userName: 'owner',
    password: null,
    passkeys: [],
  };
}

export class AuthStore {
  constructor(authFile, bootstrapTokenFile) {
    this.authFile = authFile;
    this.bootstrapTokenFile = bootstrapTokenFile;
    this.state = defaultAuthData();
    this.lastMtimeMs = -1;
    ensureDirSync(path.dirname(this.authFile), 0o700);
    this._loadIfChanged(true);
    this._ensureBootstrapTokenState();
  }

  _loadIfChanged(force = false) {
    if (!fs.existsSync(this.authFile)) {
      if (force) {
        this.state = defaultAuthData();
        this.lastMtimeMs = -1;
      }
      return;
    }
    const stat = fs.statSync(this.authFile);
    if (!force && stat.mtimeMs === this.lastMtimeMs) {
      return;
    }
    const raw = fs.readFileSync(this.authFile, 'utf8');
    const parsed = JSON.parse(raw);
    this.state = {
      version: 1,
      userId: parsed.userId || crypto.randomBytes(16).toString('base64url'),
      userName: parsed.userName || 'owner',
      password: parsed.password || null,
      passkeys: Array.isArray(parsed.passkeys) ? parsed.passkeys : [],
    };
    this.lastMtimeMs = stat.mtimeMs;
    enforceModeSync(this.authFile, 0o600);
  }

  _save() {
    atomicWriteJsonSync(this.authFile, this.state, 0o600);
    const stat = fs.statSync(this.authFile);
    this.lastMtimeMs = stat.mtimeMs;
  }

  _ensureBootstrapTokenState() {
    if (this.isInitialized()) {
      this._removeBootstrapTokenFile();
      return null;
    }
    if (fs.existsSync(this.bootstrapTokenFile)) {
      const existing = fs.readFileSync(this.bootstrapTokenFile, 'utf8').trim();
      if (existing.length >= 32) {
        enforceModeSync(this.bootstrapTokenFile, 0o600);
        return existing;
      }
    }
    const token = crypto.randomBytes(32).toString('base64url');
    atomicWriteFileSync(this.bootstrapTokenFile, `${token}\n`, 0o600);
    return token;
  }

  _removeBootstrapTokenFile() {
    try {
      if (fs.existsSync(this.bootstrapTokenFile)) {
        fs.unlinkSync(this.bootstrapTokenFile);
      }
    } catch {
      // Ignore cleanup error
    }
  }

  isInitialized() {
    this._loadIfChanged();
    return Boolean(this.state.password && this.state.password.hash);
  }

  getBootstrapTokenPath() {
    this._loadIfChanged();
    if (!this.isInitialized()) {
      this._ensureBootstrapTokenState();
      return this.bootstrapTokenFile;
    }
    return null;
  }

  verifyBootstrapToken(candidate) {
    this._loadIfChanged();
    if (this.isInitialized()) return false;
    if (typeof candidate !== 'string' || !candidate.trim()) return false;
    if (!fs.existsSync(this.bootstrapTokenFile)) return false;
    const expected = fs.readFileSync(this.bootstrapTokenFile, 'utf8').trim();
    if (!expected) return false;
    return timingSafeStringEqual(candidate.trim(), expected);
  }

  async setPassword(newPassword) {
    this._loadIfChanged();
    const hashed = await hashPassword(newPassword);
    this.state.password = hashed;
    this._save();
    this._removeBootstrapTokenFile();
    return { updatedAt: hashed.updatedAt };
  }

  async verifyPassword(candidate) {
    this._loadIfChanged();
    if (!this.state.password) return false;
    return verifyPasswordHash(candidate, this.state.password);
  }

  getUserIdentity() {
    this._loadIfChanged();
    if (!this.state.userId) {
      this.state.userId = crypto.randomBytes(16).toString('base64url');
      this._save();
    }
    return {
      userIdBytes: new Uint8Array(Buffer.from(this.state.userId, 'base64url')),
      userName: this.state.userName || 'owner',
    };
  }

  listPasskeys() {
    this._loadIfChanged();
    return this.state.passkeys.map((pk) => ({
      id: pk.id,
      label: pk.label,
      rpId: pk.rpId,
      deviceType: pk.deviceType || 'singleDevice',
      backedUp: Boolean(pk.backedUp),
      transports: Array.isArray(pk.transports) ? pk.transports : [],
      createdAt: pk.createdAt,
      lastUsedAt: pk.lastUsedAt || null,
    }));
  }

  getRawPasskeys(rpIdFilter = null) {
    this._loadIfChanged();
    return this.state.passkeys
      .filter((pk) => (!rpIdFilter ? true : pk.rpId === rpIdFilter))
      .map((pk) => ({
        ...pk,
        publicKeyBytes: new Uint8Array(Buffer.from(pk.publicKey, 'base64url')),
      }));
  }

  getPasskeyById(credentialId) {
    this._loadIfChanged();
    const pk = this.state.passkeys.find((item) => item.id === credentialId);
    if (!pk) return null;
    return {
      ...pk,
      publicKeyBytes: new Uint8Array(Buffer.from(pk.publicKey, 'base64url')),
    };
  }

  addPasskey({ id, label, rpId, publicKeyBytes, counter, transports, deviceType, backedUp }) {
    this._loadIfChanged();
    const cleanLabel = String(label || '').trim().slice(0, 80) || 'Passkey';
    const existingIdx = this.state.passkeys.findIndex((p) => p.id === id);
    const now = new Date().toISOString();
    const record = {
      id,
      label: cleanLabel,
      rpId,
      publicKey: Buffer.from(publicKeyBytes).toString('base64url'),
      counter: Number.isFinite(counter) ? counter : 0,
      transports: Array.isArray(transports) ? transports : [],
      deviceType: deviceType || 'singleDevice',
      backedUp: Boolean(backedUp),
      createdAt: now,
      lastUsedAt: null,
    };
    if (existingIdx >= 0) {
      this.state.passkeys[existingIdx] = record;
    } else {
      this.state.passkeys.push(record);
    }
    this._save();
    return {
      id: record.id,
      label: record.label,
      rpId: record.rpId,
      deviceType: record.deviceType,
      backedUp: record.backedUp,
      transports: record.transports,
      createdAt: record.createdAt,
      lastUsedAt: record.lastUsedAt,
    };
  }

  recordPasskeyUsage(credentialId, newCounter) {
    this._loadIfChanged();
    const pk = this.state.passkeys.find((item) => item.id === credentialId);
    if (!pk) return false;
    if (Number.isFinite(newCounter)) {
      pk.counter = newCounter;
    }
    pk.lastUsedAt = new Date().toISOString();
    this._save();
    return true;
  }

  deletePasskey(credentialId) {
    this._loadIfChanged();
    const before = this.state.passkeys.length;
    this.state.passkeys = this.state.passkeys.filter((item) => item.id !== credentialId);
    if (this.state.passkeys.length === before) return false;
    this._save();
    return true;
  }
}
