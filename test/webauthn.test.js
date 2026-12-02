import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';

/**
 * Minimal CBOR encoder sufficient for constructing a standards-compliant
 * WebAuthn "none" attestationObject and COSE ES256 (P-256) public key in tests.
 */
function cborEncode(val) {
  if (typeof val === 'number') {
    if (val >= 0) {
      return cborHeader(0, val);
    }
    return cborHeader(1, -1 - val);
  }
  if (typeof val === 'string') {
    const buf = Buffer.from(val, 'utf8');
    return Buffer.concat([cborHeader(3, buf.length), buf]);
  }
  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    const buf = Buffer.from(val);
    return Buffer.concat([cborHeader(2, buf.length), buf]);
  }
  if (val instanceof Map) {
    const parts = [cborHeader(5, val.size)];
    for (const [k, v] of val.entries()) {
      parts.push(cborEncode(k), cborEncode(v));
    }
    return Buffer.concat(parts);
  }
  if (val && typeof val === 'object') {
    const entries = Object.entries(val);
    const parts = [cborHeader(5, entries.length)];
    for (const [k, v] of entries) {
      parts.push(cborEncode(k), cborEncode(v));
    }
    return Buffer.concat(parts);
  }
  throw new Error(`Unsupported CBOR type: ${typeof val}`);
}

function cborHeader(major, length) {
  const prefix = major << 5;
  if (length < 24) return Buffer.from([prefix | length]);
  if (length < 256) return Buffer.from([prefix | 24, length]);
  const buf = Buffer.alloc(3);
  buf[0] = prefix | 25;
  buf.writeUInt16BE(length, 1);
  return buf;
}

class VirtualAuthenticator {
  constructor() {
    this.keyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    this.credentialId = crypto.randomBytes(32);
    this.counter = 0;

    const jwk = this.keyPair.publicKey.export({ format: 'jwk' });
    const x = Buffer.from(jwk.x, 'base64url');
    const y = Buffer.from(jwk.y, 'base64url');
    // COSE EC2 P-256 ES256 key map: {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}
    const coseMap = new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, x],
      [-3, y],
    ]);
    this.cosePublicKey = cborEncode(coseMap);
  }

  createRegistrationResponse({ challenge, rpId, origin }) {
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.create',
        challenge,
        origin,
        crossOrigin: false,
      }),
      'utf8'
    );

    const rpIdHash = crypto.createHash('sha256').update(rpId).digest();
    const flags = Buffer.from([0x45]); // UP (0x01) | UV (0x04) | AT (0x40)
    const signCount = Buffer.alloc(4);
    signCount.writeUInt32BE(this.counter, 0);
    const aaguid = Buffer.alloc(16, 0);
    const credIdLen = Buffer.alloc(2);
    credIdLen.writeUInt16BE(this.credentialId.length, 0);

    const authData = Buffer.concat([
      rpIdHash,
      flags,
      signCount,
      aaguid,
      credIdLen,
      this.credentialId,
      this.cosePublicKey,
    ]);

    const attestationObject = cborEncode({
      fmt: 'none',
      attStmt: {},
      authData,
    });

    const idB64 = this.credentialId.toString('base64url');
    return {
      id: idB64,
      rawId: idB64,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: clientDataJSON.toString('base64url'),
        attestationObject: attestationObject.toString('base64url'),
        transports: ['internal'],
      },
    };
  }

  createAuthenticationResponse({ challenge, rpId, origin }) {
    this.counter += 1;
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge,
        origin,
        crossOrigin: false,
      }),
      'utf8'
    );
    const clientDataHash = crypto.createHash('sha256').update(clientDataJSON).digest();
    const rpIdHash = crypto.createHash('sha256').update(rpId).digest();
    const flags = Buffer.from([0x05]); // UP | UV
    const signCount = Buffer.alloc(4);
    signCount.writeUInt32BE(this.counter, 0);

    const authenticatorData = Buffer.concat([rpIdHash, flags, signCount]);
    const signature = crypto.sign('sha256', Buffer.concat([authenticatorData, clientDataHash]), this.keyPair.privateKey);

    const idB64 = this.credentialId.toString('base64url');
    return {
      id: idB64,
      rawId: idB64,
      type: 'public-key',
      clientExtensionResults: {},
      response: {
        clientDataJSON: clientDataJSON.toString('base64url'),
        authenticatorData: authenticatorData.toString('base64url'),
        signature: signature.toString('base64url'),
      },
    };
  }
}

test('full WebAuthn passkey registration, passwordless authentication, replay protection, and revocation', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-hub-wa-'));
  const app = createApp({
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: path.join(base, 'data'),
    CONFIG_DIR: path.join(base, 'config'),
    RP_ID: 'hub.example.com',
    RP_ORIGIN: 'https://hub.example.com',
    ALLOW_LOCALHOST_RP: 'true',
  });
  await app.stores.authStore.setPassword('master-password-1234');
  const { port } = await app.listen(0, '127.0.0.1');
  const baseUrl = `http://localhost:${port}`;
  const origin = `http://localhost:${port}`;

  t.after(async () => {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  });

  // Dynamic RP check: localhost vs production hub.example.com
  const localStatus = await (await fetch(`${baseUrl}/api/auth/status`)).json();
  assert.equal(localStatus.rpId, 'localhost');

  const prodStatus = await (
    await fetch(`${baseUrl}/api/auth/status`, {
      headers: { 'X-Forwarded-Host': 'hub.example.com', 'X-Forwarded-Proto': 'https' },
    })
  ).json();
  assert.equal(prodStatus.rpId, 'hub.example.com');

  // Sign in with password first so we can register a passkey
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ password: 'master-password-1234' }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  const { csrfToken } = await loginRes.json();

  // 1. Begin registration
  const regOptRes = await fetch(`${baseUrl}/api/webauthn/register/options`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrfToken, Origin: origin },
  });
  assert.equal(regOptRes.status, 200);
  const { challengeId: regChallengeId, options: regOptions } = await regOptRes.json();
  assert.equal(regOptions.rp.id, 'localhost');
  assert.ok(regOptions.challenge);

  // 2. Verify registration using VirtualAuthenticator
  const authenticator = new VirtualAuthenticator();
  const attestation = authenticator.createRegistrationResponse({
    challenge: regOptions.challenge,
    rpId: 'localhost',
    origin,
  });

  const regVerifyRes = await fetch(`${baseUrl}/api/webauthn/register/verify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookie,
      'X-CSRF-Token': csrfToken,
      Origin: origin,
    },
    body: JSON.stringify({
      challengeId: regChallengeId,
      label: 'MacBook Touch ID',
      response: attestation,
    }),
  });
  assert.equal(regVerifyRes.status, 201);
  const { passkey } = await regVerifyRes.json();
  assert.equal(passkey.label, 'MacBook Touch ID');
  assert.equal(passkey.rpId, 'localhost');
  assert.equal(passkey.lastUsedAt, null);

  // Unauthenticated status now advertises passkeys available on localhost
  const unauthStatus = await (await fetch(`${baseUrl}/api/auth/status`)).json();
  assert.equal(unauthStatus.hasPasskeys, true);

  // 3. Passwordless WebAuthn authentication flow
  const authOptRes = await fetch(`${baseUrl}/api/webauthn/auth/options`, {
    method: 'POST',
    headers: { Origin: origin },
  });
  assert.equal(authOptRes.status, 200);
  const { challengeId: authChallengeId, options: authOptions } = await authOptRes.json();
  assert.equal(authOptions.rpId, 'localhost');
  assert.equal(authOptions.allowCredentials.length, 1);

  const assertion = authenticator.createAuthenticationResponse({
    challenge: authOptions.challenge,
    rpId: 'localhost',
    origin,
  });

  const authVerifyRes = await fetch(`${baseUrl}/api/webauthn/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({
      challengeId: authChallengeId,
      response: assertion,
    }),
  });
  assert.equal(authVerifyRes.status, 200);
  const authData = await authVerifyRes.json();
  assert.equal(authData.authenticated, true);
  assert.equal(authData.passkeyLabel, 'MacBook Touch ID');
  const passkeyCookie = (authVerifyRes.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(passkeyCookie);

  // 4. Replaying the exact same challenge must fail
  const replayRes = await fetch(`${baseUrl}/api/webauthn/auth/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({
      challengeId: authChallengeId,
      response: assertion,
    }),
  });
  assert.equal(replayRes.status, 401);

  // 5. Passkey list reflects lastUsedAt timestamp and supports deletion
  const pkList = await (await fetch(`${baseUrl}/api/passkeys`, { headers: { Cookie: passkeyCookie } })).json();
  assert.equal(pkList.passkeys.length, 1);
  assert.ok(pkList.passkeys[0].lastUsedAt, 'lastUsedAt should be recorded after passkey login');

  const delRes = await fetch(`${baseUrl}/api/passkeys/${encodeURIComponent(passkey.id)}`, {
    method: 'DELETE',
    headers: {
      Cookie: passkeyCookie,
      'X-CSRF-Token': authData.csrfToken,
      Origin: origin,
    },
  });
  assert.equal(delRes.status, 200);
  const afterDel = await (await fetch(`${baseUrl}/api/passkeys`, { headers: { Cookie: passkeyCookie } })).json();
  assert.equal(afterDel.passkeys.length, 0);
});
