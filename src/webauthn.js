import crypto from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';

function parseHostHeader(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') {
    return { hostname: '', port: '' };
  }
  try {
    const parsed = new URL(`http://${hostHeader.trim()}`);
    return {
      hostname: parsed.hostname.toLowerCase(),
      port: parsed.port || '',
    };
  } catch {
    return { hostname: '', port: '' };
  }
}

export function isRequestSecure(req, config, isTrustedPeer) {
  if (req.socket && req.socket.encrypted) return true;
  if (config.trustProxy && isTrustedPeer) {
    const proto = String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (proto === 'https') return true;
  }
  return false;
}

export function resolveRequestRp(req, config, isTrustedPeer) {
  const hostHeader = (config.trustProxy && isTrustedPeer && req.headers['x-forwarded-host'])
    ? String(req.headers['x-forwarded-host']).split(',')[0].trim()
    : String(req.headers.host || '').trim();

  const { hostname, port } = parseHostHeader(hostHeader);
  const secure = isRequestSecure(req, config, isTrustedPeer);
  const scheme = secure ? 'https' : 'http';

  if (config.allowLocalhostRp && (hostname === 'localhost' || hostname === '127.0.0.1')) {
    // WebAuthn requires a domain name (not raw IP); map localhost directly and allow localhost origin
    const effectiveRpId = 'localhost';
    const originHost = port ? `${hostname}:${port}` : hostname;
    const expectedOrigins = [`${scheme}://${originHost}`];
    if (hostname === '127.0.0.1') {
      expectedOrigins.push(`${scheme}://localhost${port ? `:${port}` : ''}`);
    }
    return {
      rpId: effectiveRpId,
      expectedOrigins,
      primaryOrigin: expectedOrigins[0],
      isLocalhost: true,
    };
  }

  return {
    rpId: config.rpId,
    expectedOrigins: config.rpOrigins.slice(),
    primaryOrigin: config.rpOrigins[0] || `https://${config.rpId}`,
    isLocalhost: false,
  };
}

export class WebAuthnManager {
  constructor(authStore, config) {
    this.authStore = authStore;
    this.config = config;
    this.challenges = new Map(); // challengeId -> { challenge, type, rpId, expectedOrigins, sessionId, expiresAt }
  }

  _pruneChallenges() {
    const now = Date.now();
    for (const [id, entry] of this.challenges.entries()) {
      if (entry.expiresAt <= now) {
        this.challenges.delete(id);
      }
    }
  }

  _storeChallenge({ challenge, type, rpId, expectedOrigins, sessionId = null }) {
    this._pruneChallenges();
    const challengeId = crypto.randomBytes(24).toString('base64url');
    this.challenges.set(challengeId, {
      challenge,
      type,
      rpId,
      expectedOrigins,
      sessionId,
      expiresAt: Date.now() + this.config.challengeTtlMs,
    });
    return challengeId;
  }

  _consumeChallenge(challengeId, expectedType, expectedSessionId = null) {
    this._pruneChallenges();
    if (!challengeId || typeof challengeId !== 'string') return null;
    const entry = this.challenges.get(challengeId);
    // Always delete immediately so challenges are strictly single-use
    this.challenges.delete(challengeId);
    if (!entry) return null;
    if (entry.type !== expectedType) return null;
    if (entry.expiresAt <= Date.now()) return null;
    if (expectedSessionId !== null && entry.sessionId !== expectedSessionId) return null;
    return entry;
  }

  async createRegistrationOptions(rpContext, sessionId) {
    const identity = this.authStore.getUserIdentity();
    const existingPasskeys = this.authStore.getRawPasskeys(rpContext.rpId);

    const options = await generateRegistrationOptions({
      rpName: this.config.rpName,
      rpID: rpContext.rpId,
      userName: identity.userName,
      userDisplayName: this.config.rpName,
      userID: identity.userIdBytes,
      attestationType: 'none',
      excludeCredentials: existingPasskeys.map((pk) => ({
        id: pk.id,
        transports: pk.transports,
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
      timeout: 60_000,
    });

    const challengeId = this._storeChallenge({
      challenge: options.challenge,
      type: 'registration',
      rpId: rpContext.rpId,
      expectedOrigins: rpContext.expectedOrigins,
      sessionId,
    });

    return { challengeId, options };
  }

  async verifyRegistration({ challengeId, response, label, sessionId }) {
    const pending = this._consumeChallenge(challengeId, 'registration', sessionId);
    if (!pending) {
      throw new Error('Registration challenge expired or invalid. Please try again.');
    }

    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: pending.expectedOrigins,
      expectedRPID: pending.rpId,
      requireUserVerification: false,
    });

    if (!verification.verified || !verification.registrationInfo) {
      throw new Error('Passkey registration could not be verified');
    }

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const saved = this.authStore.addPasskey({
      id: credential.id,
      label: label || 'Passkey',
      rpId: pending.rpId,
      publicKeyBytes: credential.publicKey,
      counter: credential.counter,
      transports: credential.transports || response?.response?.transports || [],
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
    });

    return { verified: true, passkey: saved };
  }

  async createAuthenticationOptions(rpContext) {
    const passkeys = this.authStore.getRawPasskeys(rpContext.rpId);
    if (passkeys.length === 0) {
      return { challengeId: null, options: null, available: false };
    }

    const options = await generateAuthenticationOptions({
      rpID: rpContext.rpId,
      allowCredentials: passkeys.map((pk) => ({
        id: pk.id,
        transports: pk.transports,
      })),
      userVerification: 'preferred',
      timeout: 60_000,
    });

    const challengeId = this._storeChallenge({
      challenge: options.challenge,
      type: 'authentication',
      rpId: rpContext.rpId,
      expectedOrigins: rpContext.expectedOrigins,
    });

    return { challengeId, options, available: true };
  }

  async verifyAuthentication({ challengeId, response }) {
    const pending = this._consumeChallenge(challengeId, 'authentication', null);
    if (!pending) {
      throw new Error('Authentication challenge expired or invalid. Please try again.');
    }

    const credentialId = response?.id;
    if (!credentialId || typeof credentialId !== 'string') {
      throw new Error('Missing credential ID');
    }

    const stored = this.authStore.getPasskeyById(credentialId);
    if (!stored || stored.rpId !== pending.rpId) {
      throw new Error('Passkey is not registered for this domain');
    }

    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: pending.challenge,
      expectedOrigin: pending.expectedOrigins,
      expectedRPID: pending.rpId,
      requireUserVerification: false,
      credential: {
        id: stored.id,
        publicKey: stored.publicKeyBytes,
        counter: stored.counter,
        transports: stored.transports,
      },
    });

    if (!verification.verified) {
      throw new Error('Passkey verification failed');
    }

    this.authStore.recordPasskeyUsage(stored.id, verification.authenticationInfo.newCounter);
    return {
      verified: true,
      passkeyId: stored.id,
      passkeyLabel: stored.label,
    };
  }
}
