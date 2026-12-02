import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';

function makeTempDirs() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-hub-test-'));
  return {
    base,
    dataDir: path.join(base, 'data'),
    configDir: path.join(base, 'config'),
  };
}

function extractCookie(res) {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) return '';
  return setCookie.split(';')[0];
}

test('unauthenticated access wall, bootstrap, password login, rate limiting, CSRF, sessions, and two-way hosts.json sync', async (t) => {
  const dirs = makeTempDirs();
  const mintedToken = 'bWludGVkLWZyZXNoLXBhaXJpbmctdG9rZW4tMDAwMQ';
  const app = createApp(
    {
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: dirs.dataDir,
      CONFIG_DIR: dirs.configDir,
      RATE_LIMIT_MAX_ATTEMPTS: '3',
      RATE_LIMIT_WINDOW_MS: '60000',
    },
    {
      pairingMinter: {
        async mintPairingCode({ address }) {
          return { pairingCode: mintedToken, endpoint: address, deviceId: 'mock-device' };
        },
      },
    }
  );
  const { port } = await app.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await app.close();
    fs.rmSync(dirs.base, { recursive: true, force: true });
  });

  // 1. Seeded config/hosts.json exists with 0600 permissions
  const hostsStat = fs.statSync(app.config.hostsFile);
  assert.equal(hostsStat.mode & 0o777, 0o600);

  // 2. Unauthenticated API calls return 401 and public shell leaks ZERO host/pairing data
  const unauthHosts = await fetch(`${baseUrl}/api/hosts`);
  assert.equal(unauthHosts.status, 401);
  assert.equal((await fetch(`${baseUrl}/api/passkeys`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/sessions`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/hosts/plex/launch`, { method: 'POST' })).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/hosts/plex/reveal`, { method: 'POST' })).status, 401);

  const indexHtml = await (await fetch(`${baseUrl}/`)).text();
  const appJs = await (await fetch(`${baseUrl}/app.js`)).text();
  const statusRes = await (await fetch(`${baseUrl}/api/auth/status`)).json();

  assert.equal(statusRes.authenticated, false);
  assert.equal(statusRes.initialized, false);
  for (const text of [indexHtml, appJs, JSON.stringify(statusRes)]) {
    assert.equal(/\/plex\b|\/mac\b|\/s23u\b|100\.87\.123\.126|oliva\.au/i.test(text), false);
  }

  // 3. Bootstrap token file exists at 0600 and gates first-run setup
  const bootstrapStat = fs.statSync(app.config.bootstrapTokenFile);
  assert.equal(bootstrapStat.mode & 0o777, 0o600);
  const bootstrapToken = fs.readFileSync(app.config.bootstrapTokenFile, 'utf8').trim();
  assert.ok(bootstrapToken.length >= 32);

  const badBootstrap = await fetch(`${baseUrl}/api/auth/bootstrap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bootstrapToken: 'wrong-token', password: 'super-secret-password-1' }),
  });
  assert.equal(badBootstrap.status, 403);

  const goodBootstrap = await fetch(`${baseUrl}/api/auth/bootstrap`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-Proto': 'https',
    },
    body: JSON.stringify({ bootstrapToken, password: 'super-secret-password-1' }),
  });
  assert.equal(goodBootstrap.status, 200);
  const setCookieHeader = goodBootstrap.headers.get('set-cookie') || '';
  assert.match(setCookieHeader, /HttpOnly/i);
  assert.match(setCookieHeader, /SameSite=Lax/i);
  assert.match(setCookieHeader, /Secure/i);
  assert.equal(fs.existsSync(app.config.bootstrapTokenFile), false, 'bootstrap token should be deleted after setup');
  assert.equal(fs.statSync(app.config.authFile).mode & 0o777, 0o600);
  assert.equal(fs.statSync(app.config.sessionsFile).mode & 0o777, 0o600);

  const bootJson = await goodBootstrap.json();
  let cookie = extractCookie(goodBootstrap);
  let csrfToken = bootJson.csrfToken;
  assert.ok(cookie && csrfToken);

  // 4. CSRF protection blocks mutations without X-CSRF-Token or with bad Origin
  const noCsrf = await fetch(`${baseUrl}/api/hosts/plex/launch`, {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(noCsrf.status, 403);

  const badOrigin = await fetch(`${baseUrl}/api/hosts/plex/launch`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'X-CSRF-Token': csrfToken,
      Origin: 'https://evil.example',
    },
  });
  assert.equal(badOrigin.status, 403);

  // 5. Two-way config/hosts.json sync: Dashboard -> Disk (atomic 0600)
  const rawPairingToken = 'b3JjYS1wYWlyaW5nLXRva2VuLTEyMzQ1Njc4OTA';
  const updateRes = await fetch(`${baseUrl}/api/hosts/plex`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookie,
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      name: 'Plex',
      slug: 'plex',
      url: '/plex',
      description: 'Updated via dashboard',
      upstream: 'http://127.0.0.1:6768',
      pairingAction: 'replace',
      pairingCode: `orca://pair?code=${rawPairingToken}`,
    }),
  });
  assert.equal(updateRes.status, 200);
  const updatedList = await updateRes.json();
  const plexCard = updatedList.hosts.find((h) => h.id === 'plex');
  assert.equal(plexCard.url, '/plex/');
  assert.equal(plexCard.hasPairingCode, true);
  assert.equal(plexCard.pairingPreview, '••••••••4OTA');
  assert.equal(plexCard.pairingCode, undefined, 'GET/list responses must not expose raw pairingCode');

  // Verify on disk
  assert.equal(fs.statSync(app.config.hostsFile).mode & 0o777, 0o600);
  const diskData = JSON.parse(fs.readFileSync(app.config.hostsFile, 'utf8'));
  assert.equal(diskData.hosts[0].pairingCode, rawPairingToken);

  // Launch for local host dynamically mints a fresh pairing code into #pairing= fragment
  const launchRes = await fetch(`${baseUrl}/api/hosts/plex/launch`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'X-CSRF-Token': csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
  });
  assert.equal(launchRes.status, 200);
  const launchData = await launchRes.json();
  assert.equal(launchData.url, `https://hub.example.com/plex/#pairing=${mintedToken}`);
  assert.equal(launchData.launchUrl, `https://hub.example.com/plex/#pairing=${mintedToken}`);
  assert.equal(launchData.launchUrl.includes('?pairing='), false);
  assert.equal(launchData.mode, 'minted');

  // Reveal returns raw pairingCode explicitly on demand
  const revealRes = await fetch(`${baseUrl}/api/hosts/plex/reveal`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrfToken },
  });
  assert.equal((await revealRes.json()).pairingCode, rawPairingToken);

  // 6. Two-way config/hosts.json sync: Disk -> Dashboard live reload without restart
  diskData.hosts.push({
    id: 'studio',
    name: 'Studio',
    slug: 'studio',
    url: '/studio',
    description: 'Added externally via SSH',
    upstream: '',
    pairingCode: 'ZXh0ZXJuYWwtdG9rZW4tOTg3NjU0MzIx',
    icon: 'cpu',
    accent: '#fbbf24',
    enabled: true,
    requireAuth: false,
  });
  fs.writeFileSync(app.config.hostsFile, JSON.stringify(diskData, null, 2), { mode: 0o600 });

  const reloaded = await (await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } })).json();
  assert.equal(reloaded.warning, null);
  const studio = reloaded.hosts.find((h) => h.id === 'studio');
  assert.ok(studio, 'externally added host must appear immediately');
  assert.equal(studio.url, '/studio/');
  assert.equal(studio.hasPairingCode, true);

  // 7. Malformed JSON on disk retains last valid state + surfaces warning banner
  fs.writeFileSync(app.config.hostsFile, '{ broken json !!!', { mode: 0o600 });
  const degraded = await (await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } })).json();
  assert.ok(degraded.warning && degraded.warning.includes('failed validation'));
  assert.equal(degraded.hosts.length, reloaded.hosts.length, 'last valid hosts should be preserved');

  // Fix disk file -> warning clears automatically
  fs.writeFileSync(app.config.hostsFile, JSON.stringify(diskData, null, 2), { mode: 0o600 });
  const recovered = await (await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } })).json();
  assert.equal(recovered.warning, null);

  // 8. Logout invalidates session
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-CSRF-Token': csrfToken },
  });
  assert.equal(logoutRes.status, 200);
  assert.equal((await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } })).status, 401);

  // 9. Password login + rate limiting (max 3 attempts configured)
  for (let i = 0; i < 3; i += 1) {
    const fail = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.42' },
      body: JSON.stringify({ password: 'wrong-password-attempt' }),
    });
    assert.equal(fail.status, 401);
  }
  const limited = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.42' },
    body: JSON.stringify({ password: 'super-secret-password-1' }),
  });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);

  // Different IP can still log in cleanly
  const okLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.99' },
    body: JSON.stringify({ password: 'super-secret-password-1' }),
  });
  assert.equal(okLogin.status, 200);
  cookie = extractCookie(okLogin);
  csrfToken = (await okLogin.json()).csrfToken;
  assert.equal((await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: cookie } })).status, 200);

  // 10. CLI scripts/set-password.mjs updates password via stdin and takes effect immediately
  await new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [path.resolve('scripts/set-password.mjs')],
      {
        env: {
          ...process.env,
          DATA_DIR: dirs.dataDir,
          CONFIG_DIR: dirs.configDir,
        },
      },
      (err, stdout) => {
        if (err) return reject(err);
        assert.match(stdout, /Password hash updated/);
        resolve();
      }
    );
    child.stdin.end('brand-new-cli-password-2\n');
  });

  const newPassLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.100' },
    body: JSON.stringify({ password: 'brand-new-cli-password-2' }),
  });
  assert.equal(newPassLogin.status, 200);
});
