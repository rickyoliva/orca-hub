import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteJsonSync, enforceModeSync, ensureDirSync } from './fs-utils.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidDeviceId(value) {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function deriveDeviceLabel(userAgent = '') {
  const ua = String(userAgent || '').trim();
  if (!ua) return 'Unknown browser';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox\//i.test(ua) || /FxiOS\//i.test(ua)) browser = 'Firefox';
  else if (/SamsungBrowser\//i.test(ua)) browser = 'Samsung Internet';
  else if (/CriOS\//i.test(ua) || /Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  let platform = '';
  if (/iPhone/i.test(ua)) platform = 'iPhone';
  else if (/iPad/i.test(ua)) platform = 'iPad';
  else if (/Android/i.test(ua)) platform = 'Android';
  else if (/CrOS/i.test(ua)) platform = 'ChromeOS';
  else if (/Mac OS X|Macintosh/i.test(ua)) platform = 'macOS';
  else if (/Windows/i.test(ua)) platform = 'Windows';
  else if (/Linux/i.test(ua)) platform = 'Linux';

  return platform ? `${browser} on ${platform}` : browser;
}

export function hashPairingCode(code) {
  return crypto.createHash('sha256').update(String(code || ''), 'utf8').digest('hex');
}

export class DeviceStore {
  constructor(devicesFile) {
    this.devicesFile = devicesFile;
    this.devices = new Map(); // deviceId -> device record
    ensureDirSync(path.dirname(this.devicesFile), 0o700);
    this._load();
  }

  _load() {
    if (!fs.existsSync(this.devicesFile)) {
      this._save();
      return;
    }
    try {
      const raw = fs.readFileSync(this.devicesFile, 'utf8');
      const parsed = JSON.parse(raw);
      const entries = parsed && typeof parsed.devices === 'object' && parsed.devices !== null
        ? Object.values(parsed.devices)
        : [];
      for (const item of entries) {
        if (!item || !isValidDeviceId(item.id)) continue;
        const id = item.id.toLowerCase();
        const pairedHosts = {};
        if (item.pairedHosts && typeof item.pairedHosts === 'object' && !Array.isArray(item.pairedHosts)) {
          for (const [hostId, meta] of Object.entries(item.pairedHosts)) {
            if (!hostId || !meta || typeof meta !== 'object') continue;
            pairedHosts[hostId] = {
              pairedAt: typeof meta.pairedAt === 'string' ? meta.pairedAt : new Date().toISOString(),
              lastLaunchedAt: typeof meta.lastLaunchedAt === 'string' ? meta.lastLaunchedAt : null,
              mode: typeof meta.mode === 'string' ? meta.mode : 'minted',
              ...(typeof meta.staticCodeHash === 'string' && meta.staticCodeHash
                ? { staticCodeHash: meta.staticCodeHash }
                : {}),
            };
          }
        }
        this.devices.set(id, {
          id,
          label: String(item.label || deriveDeviceLabel(item.userAgent)).slice(0, 80),
          userAgent: String(item.userAgent || '').slice(0, 240),
          createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
          lastSeenAt: typeof item.lastSeenAt === 'string' ? item.lastSeenAt : new Date().toISOString(),
          pairedHosts,
        });
      }
      enforceModeSync(this.devicesFile, 0o600);
    } catch {
      this.devices.clear();
    }
  }

  _save() {
    const devicesObj = {};
    for (const [id, record] of this.devices.entries()) {
      devicesObj[id] = record;
    }
    const payload = {
      version: 1,
      devices: devicesObj,
    };
    atomicWriteJsonSync(this.devicesFile, payload, 0o600);
  }

  get(deviceId) {
    if (!isValidDeviceId(deviceId)) return null;
    return this.devices.get(deviceId.toLowerCase()) || null;
  }

  ensureDevice(cookieDeviceId, { userAgent = '', label = '' } = {}) {
    const cleanUa = String(userAgent || '').trim().slice(0, 240);
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    if (isValidDeviceId(cookieDeviceId)) {
      const id = cookieDeviceId.toLowerCase();
      const existing = this.devices.get(id);
      if (existing) {
        let changed = false;
        if (cleanUa && cleanUa !== existing.userAgent) {
          existing.userAgent = cleanUa;
          if (!label) {
            existing.label = deriveDeviceLabel(cleanUa);
          }
          changed = true;
        }
        if (label && label.trim() && label.trim().slice(0, 80) !== existing.label) {
          existing.label = label.trim().slice(0, 80);
          changed = true;
        }
        if (now - Date.parse(existing.lastSeenAt || 0) > 60_000) {
          existing.lastSeenAt = nowIso;
          changed = true;
        }
        if (changed) this._save();
        return { device: existing, isNew: false, shouldSetCookie: false };
      }

      // Valid UUID from cookie but absent from disk (e.g. devices.json recreated): preserve ID
      const recreated = {
        id,
        label: (label && label.trim() ? label.trim() : deriveDeviceLabel(cleanUa)).slice(0, 80),
        userAgent: cleanUa,
        createdAt: nowIso,
        lastSeenAt: nowIso,
        pairedHosts: {},
      };
      this.devices.set(id, recreated);
      this._save();
      return { device: recreated, isNew: true, shouldSetCookie: true };
    }

    const id = crypto.randomUUID();
    const created = {
      id,
      label: (label && label.trim() ? label.trim() : deriveDeviceLabel(cleanUa)).slice(0, 80),
      userAgent: cleanUa,
      createdAt: nowIso,
      lastSeenAt: nowIso,
      pairedHosts: {},
    };
    this.devices.set(id, created);
    this._save();
    return { device: created, isNew: true, shouldSetCookie: true };
  }

  isHostPaired(deviceId, hostId) {
    const device = this.get(deviceId);
    if (!device || !hostId) return false;
    return Object.prototype.hasOwnProperty.call(device.pairedHosts, hostId);
  }

  getPairedHost(deviceId, hostId) {
    const device = this.get(deviceId);
    if (!device || !hostId) return null;
    if (!Object.prototype.hasOwnProperty.call(device.pairedHosts, hostId)) return null;
    return device.pairedHosts[hostId];
  }

  getPairedHostIds(deviceId) {
    const device = this.get(deviceId);
    if (!device) return [];
    return Object.keys(device.pairedHosts);
  }

  hasOtherDeviceConsumedStaticCode(hostId, staticCodeHash, currentDeviceId = '') {
    if (!hostId || !staticCodeHash) return false;
    const normalizedCurrent = isValidDeviceId(currentDeviceId) ? currentDeviceId.toLowerCase() : '';
    for (const device of this.devices.values()) {
      if (device.id === normalizedCurrent) continue;
      const entry = Object.prototype.hasOwnProperty.call(device.pairedHosts, hostId)
        ? device.pairedHosts[hostId]
        : null;
      if (entry && entry.staticCodeHash === staticCodeHash) {
        return true;
      }
    }
    return false;
  }

  hasAnyDeviceConsumedStaticCode(hostId, staticCodeHash) {
    if (!hostId || !staticCodeHash) return false;
    for (const device of this.devices.values()) {
      const entry = Object.prototype.hasOwnProperty.call(device.pairedHosts, hostId)
        ? device.pairedHosts[hostId]
        : null;
      if (entry && entry.staticCodeHash === staticCodeHash) {
        return true;
      }
    }
    return false;
  }

  markHostPaired(deviceId, hostId, { mode = 'minted', staticCodeHash = '' } = {}) {
    const device = this.get(deviceId);
    if (!device || !hostId) return null;
    const nowIso = new Date().toISOString();
    const entry = {
      pairedAt: nowIso,
      lastLaunchedAt: nowIso,
      mode,
      ...(staticCodeHash ? { staticCodeHash } : {}),
    };
    device.pairedHosts[hostId] = entry;
    device.lastSeenAt = nowIso;
    this._save();
    return entry;
  }

  touchHostLaunch(deviceId, hostId) {
    const device = this.get(deviceId);
    if (!device || !hostId) return null;
    if (!Object.prototype.hasOwnProperty.call(device.pairedHosts, hostId)) return null;
    const nowIso = new Date().toISOString();
    device.pairedHosts[hostId].lastLaunchedAt = nowIso;
    device.lastSeenAt = nowIso;
    this._save();
    return device.pairedHosts[hostId];
  }

  unmarkHostPaired(deviceId, hostId) {
    const device = this.get(deviceId);
    if (!device || !hostId) return false;
    if (!Object.prototype.hasOwnProperty.call(device.pairedHosts, hostId)) return false;
    delete device.pairedHosts[hostId];
    this._save();
    return true;
  }

  removeHostFromAllDevices(hostId) {
    if (!hostId) return 0;
    let removed = 0;
    for (const device of this.devices.values()) {
      if (Object.prototype.hasOwnProperty.call(device.pairedHosts, hostId)) {
        delete device.pairedHosts[hostId];
        removed += 1;
      }
    }
    if (removed > 0) this._save();
    return removed;
  }

  listSafe(currentDeviceId = '') {
    const normalizedCurrent = isValidDeviceId(currentDeviceId) ? currentDeviceId.toLowerCase() : '';
    return Array.from(this.devices.values()).map((d) => ({
      id: d.id,
      current: d.id === normalizedCurrent,
      label: d.label,
      userAgent: d.userAgent,
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt,
      pairedHostIds: Object.keys(d.pairedHosts),
    }));
  }
}
