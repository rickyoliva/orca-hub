import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { deriveDeviceLabel, DeviceStore, isValidDeviceId } from '../src/device-store.js';
import { getHostMintStrategy } from '../src/hosts-store.js';
import { createPairingMinter, derivePairingAddress } from '../src/pairing-minter.js';

function makeTempDirs() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orca-hub-device-test-'));
  return {
    base,
    dataDir: path.join(base, 'data'),
    configDir: path.join(base, 'config'),
  };
}

function parseSetCookieMap(res) {
  const rawList = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  const map = new Map();
  for (const header of rawList) {
    const firstPart = header.split(';')[0];
    const eq = firstPart.indexOf('=');
    if (eq <= 0) continue;
    const name = firstPart.slice(0, eq).trim();
    const value = decodeURIComponent(firstPart.slice(eq + 1).trim());
    map.set(name, { value, raw: header });
  }
  return map;
}

function buildCookieHeader(cookieMap) {
  return Array.from(cookieMap.entries())
    .map(([k, v]) => `${k}=${encodeURIComponent(v.value)}`)
    .join('; ');
}

test('DeviceStore persists 0600 data/devices.json, derives labels, and tracks per-device paired hosts', (t) => {
  const dirs = makeTempDirs();
  t.after(() => fs.rmSync(dirs.base, { recursive: true, force: true }));

  const devicesFile = path.join(dirs.dataDir, 'devices.json');
  const store = new DeviceStore(devicesFile);
  assert.equal(fs.statSync(devicesFile).mode & 0o777, 0o600);

  assert.equal(deriveDeviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'), 'Chrome on macOS');
  assert.equal(deriveDeviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'), 'Safari on iPhone');
  assert.equal(deriveDeviceLabel(''), 'Unknown browser');

  const { device, isNew, shouldSetCookie } = store.ensureDevice('', {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/132.0',
  });
  assert.equal(isNew, true);
  assert.equal(shouldSetCookie, true);
  assert.equal(isValidDeviceId(device.id), true);
  assert.equal(device.label, 'Firefox on Linux');
  assert.equal(store.isHostPaired(device.id, 'plex'), false);

  store.markHostPaired(device.id, 'plex', { mode: 'minted' });
  assert.equal(store.isHostPaired(device.id, 'plex'), true);

  // Reload from disk into a fresh instance
  const reloaded = new DeviceStore(devicesFile);
  assert.equal(reloaded.isHostPaired(device.id, 'plex'), true);
  assert.deepEqual(reloaded.getPairedHostIds(device.id), ['plex']);
  assert.equal(reloaded.get(device.id).label, 'Firefox on Linux');

  // Calling ensureDevice again with existing ID does not re-issue cookie
  const again = reloaded.ensureDevice(device.id, { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/132.0' });
  assert.equal(again.isNew, false);
  assert.equal(again.shouldSetCookie, false);
  assert.equal(again.device.id, device.id);
});

test('derivePairingAddress and getHostMintStrategy handle local, environment, and remote hosts', () => {
  assert.equal(derivePairingAddress('/plex/', 'https://ai.oliva.au'), 'wss://ai.oliva.au/plex');
  assert.equal(derivePairingAddress('/plex', 'https://ai.oliva.au/'), 'wss://ai.oliva.au/plex');
  assert.equal(derivePairingAddress('http://localhost:6769/plex/'), 'ws://localhost:6769/plex');
  assert.equal(derivePairingAddress('https://hub.example.com/'), 'wss://hub.example.com');

  assert.deepEqual(
    getHostMintStrategy({ upstream: 'http://127.0.0.1:6768', orcaEnvironment: '' }),
    { supported: true, mode: 'local', environment: '' }
  );
  assert.deepEqual(
    getHostMintStrategy({ upstream: 'http://100.64.0.2:6768', orcaEnvironment: 'macbook' }),
    { supported: true, mode: 'environment', environment: 'macbook' }
  );
  assert.deepEqual(
    getHostMintStrategy({ upstream: 'http://100.64.0.2:6768', orcaEnvironment: '' }),
    { supported: false, mode: 'none', environment: '' }
  );
});

test('createPairingMinter invokes orca CLI with exact args for local, --environment, and --rotate', async (t) => {
  const dirs = makeTempDirs();
  t.after(() => fs.rmSync(dirs.base, { recursive: true, force: true }));

  const argsLogFile = path.join(dirs.base, 'args.log');
  const mockOrca = path.join(dirs.base, 'mock-orca.sh');
  const sampleCode = 'bW9jay1vcmNhLXBhaXJpbmctdG9rZW4tOTk5OQ';

  fs.writeFileSync(
    mockOrca,
    `#!/usr/bin/env sh
echo "$*" >> "${argsLogFile}"
if echo "$*" | grep -q "broken-env"; then
  echo '{"ok":false,"error":{"code":"invalid_argument","message":"Unknown Orca server"}}'
  exit 1
fi
echo '{"ok":true,"result":{"available":true,"pairingUrl":"orca://pair?code=${sampleCode}","endpoint":"wss://hub.example.com/plex","deviceId":"dev-1"}}'
`,
    { mode: 0o700 }
  );

  const minter = createPairingMinter({ orcaBin: mockOrca, orcaPairTimeoutMs: 5000 });

  // 1. Local host without rotate
  const r1 = await minter.mintPairingCode({
    host: { id: 'plex', name: 'Plex', upstream: 'http://127.0.0.1:6768', orcaEnvironment: '' },
    address: 'wss://hub.example.com/plex',
    rotate: false,
  });
  assert.equal(r1.pairingCode, sampleCode);

  // 2. Remote host with orcaEnvironment and rotate
  const r2 = await minter.mintPairingCode({
    host: { id: 'mac', name: 'Mac', upstream: 'http://100.64.0.2:6768', orcaEnvironment: 'mac-office' },
    address: 'wss://hub.example.com/mac',
    rotate: true,
  });
  assert.equal(r2.pairingCode, sampleCode);

  // 3. Error JSON surfaces clean error message
  await assert.rejects(
    () => minter.mintPairingCode({
      host: { id: 'bad', name: 'Bad', upstream: '', orcaEnvironment: 'broken-env' },
      address: 'wss://hub.example.com/bad',
      rotate: false,
    }),
    /Unknown Orca server/
  );

  const lines = fs.readFileSync(argsLogFile, 'utf8').trim().split('\n');
  assert.equal(lines[0], 'pair --address wss://hub.example.com/plex --json');
  assert.equal(lines[1], 'pair --environment mac-office --address wss://hub.example.com/mac --rotate --json');
  assert.equal(lines[2], 'pair --environment broken-env --address wss://hub.example.com/bad --json');
});

test('per-device cookie tracking, already-paired vs fresh-mint launch paths, forceRepair, and remote fallback', async (t) => {
  const dirs = makeTempDirs();
  const mintCalls = [];
  let mintSeq = 0;

  const app = createApp(
    {
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: dirs.dataDir,
      CONFIG_DIR: dirs.configDir,
      RP_ORIGIN: 'https://hub.example.com',
    },
    {
      pairingMinter: {
        async mintPairingCode({ host, address, rotate }) {
          mintSeq += 1;
          mintCalls.push({ hostId: host.id, orcaEnvironment: host.orcaEnvironment || '', address, rotate });
          return {
            pairingCode: `ZnJlc2gtbWludGVkLWNvZGUtMDAw${mintSeq}`,
            endpoint: address,
            deviceId: `orca-dev-${mintSeq}`,
          };
        },
      },
    }
  );

  await app.stores.authStore.setPassword('strong-test-password-123');
  const { port } = await app.listen(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await app.close();
    fs.rmSync(dirs.base, { recursive: true, force: true });
  });

  // Unauthenticated /api/auth/status must NOT set orca_hub_device cookie or expose device info
  const unauthStatusRes = await fetch(`${baseUrl}/api/auth/status`);
  assert.equal(parseSetCookieMap(unauthStatusRes).has('orca_hub_device'), false);
  const unauthStatus = await unauthStatusRes.json();
  assert.equal(unauthStatus.device, undefined);
  assert.equal((await fetch(`${baseUrl}/api/devices`)).status, 401);

  async function loginBrowser(userAgent, existingDeviceCookie = null) {
    const headers = {
      'Content-Type': 'application/json',
      'User-Agent': userAgent,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    };
    if (existingDeviceCookie) {
      headers.Cookie = `orca_hub_device=${encodeURIComponent(existingDeviceCookie)}`;
    }
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ password: 'strong-test-password-123' }),
    });
    assert.equal(res.status, 200);
    const cookies = parseSetCookieMap(res);
    assert.ok(cookies.has('orca_hub_session'));
    assert.ok(cookies.has('orca_hub_device'));
    assert.match(cookies.get('orca_hub_device').raw, /HttpOnly/i);
    assert.match(cookies.get('orca_hub_device').raw, /SameSite=Lax/i);
    assert.match(cookies.get('orca_hub_device').raw, /Secure/i);
    assert.equal(isValidDeviceId(cookies.get('orca_hub_device').value), true);
    const data = await res.json();
    return {
      cookies,
      cookieHeader: buildCookieHeader(cookies),
      deviceId: cookies.get('orca_hub_device').value,
      csrfToken: data.csrfToken,
      data,
    };
  }

  // 1. Device A (Phone) logs in
  const phone = await loginBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1');
  assert.equal(phone.data.device.label, 'Safari on iPhone');
  assert.equal(fs.statSync(app.config.devicesFile).mode & 0o777, 0o600);

  // Before launching, GET /api/hosts reports pairedOnThisDevice: false and canAutoMint: true for plex
  const phoneHostsBefore = await (
    await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: phone.cookieHeader } })
  ).json();
  const plexBefore = phoneHostsBefore.hosts.find((h) => h.id === 'plex');
  assert.equal(plexBefore.pairedOnThisDevice, false);
  assert.equal(plexBefore.canAutoMint, true);

  // 2. Device A first launch on local host `plex` -> mints fresh code #1 (rotate: false)
  const phoneLaunch1 = await fetch(`${baseUrl}/api/hosts/plex/launch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: phone.cookieHeader,
      'X-CSRF-Token': phone.csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
    body: JSON.stringify({}),
  });
  assert.equal(phoneLaunch1.status, 200);
  const phoneLaunch1Data = await phoneLaunch1.json();
  assert.equal(phoneLaunch1Data.mode, 'minted');
  assert.equal(phoneLaunch1Data.minted, true);
  assert.equal(phoneLaunch1Data.paired, true);
  assert.equal(phoneLaunch1Data.url, 'https://hub.example.com/plex/#pairing=ZnJlc2gtbWludGVkLWNvZGUtMDAw1');
  assert.equal(phoneLaunch1Data.launchUrl, phoneLaunch1Data.url);
  assert.equal(mintCalls.length, 1);
  assert.deepEqual(mintCalls[0], {
    hostId: 'plex',
    orcaEnvironment: '',
    address: 'wss://hub.example.com/plex',
    rotate: false,
  });

  // 3. Device A second launch on `plex` -> already paired, returns bare URL without minting!
  const phoneLaunch2 = await fetch(`${baseUrl}/api/hosts/plex/launch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: phone.cookieHeader,
      'X-CSRF-Token': phone.csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
    body: JSON.stringify({}),
  });
  assert.equal(phoneLaunch2.status, 200);
  const phoneLaunch2Data = await phoneLaunch2.json();
  assert.equal(phoneLaunch2Data.mode, 'already-paired');
  assert.equal(phoneLaunch2Data.minted, false);
  assert.equal(phoneLaunch2Data.paired, true);
  assert.equal(phoneLaunch2Data.url, 'https://hub.example.com/plex/');
  assert.equal(phoneLaunch2Data.url.includes('#pairing='), false);
  assert.equal(mintCalls.length, 1, 'already-paired launch must not invoke minter');

  // 4. Device A logs out and logs back in keeping orca_hub_device cookie -> STILL marked paired!
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Cookie: phone.cookieHeader, 'X-CSRF-Token': phone.csrfToken },
  });
  assert.equal(logoutRes.status, 200);
  assert.equal(parseSetCookieMap(logoutRes).has('orca_hub_device'), false, 'logout must not clear device cookie');

  const phoneRelogin = await loginBrowser(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
    phone.deviceId
  );
  assert.equal(phoneRelogin.deviceId, phone.deviceId);
  const phoneHostsAfterRelogin = await (
    await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: phoneRelogin.cookieHeader } })
  ).json();
  assert.equal(phoneHostsAfterRelogin.hosts.find((h) => h.id === 'plex').pairedOnThisDevice, true);

  // 5. Device B (Work laptop) logs in -> distinct deviceId -> NOT paired with plex -> mints fresh code #2!
  const laptop = await loginBrowser('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Chrome/131.0.0.0 Safari/537.36');
  assert.notEqual(laptop.deviceId, phone.deviceId);
  assert.equal(laptop.data.device.label, 'Chrome on macOS');

  const laptopHosts = await (
    await fetch(`${baseUrl}/api/hosts`, { headers: { Cookie: laptop.cookieHeader } })
  ).json();
  assert.equal(laptopHosts.hosts.find((h) => h.id === 'plex').pairedOnThisDevice, false);

  const laptopLaunch1 = await fetch(`${baseUrl}/api/hosts/plex/launch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: laptop.cookieHeader,
      'X-CSRF-Token': laptop.csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
    body: JSON.stringify({}),
  });
  assert.equal(laptopLaunch1.status, 200);
  const laptopLaunch1Data = await laptopLaunch1.json();
  assert.equal(laptopLaunch1Data.mode, 'minted');
  assert.equal(laptopLaunch1Data.url, 'https://hub.example.com/plex/#pairing=ZnJlc2gtbWludGVkLWNvZGUtMDAw2');
  assert.equal(mintCalls.length, 2);

  // 6. Device A triggers forceRepair: true -> mints fresh code #3 with rotate: true
  const phoneRepair = await fetch(`${baseUrl}/api/hosts/plex/launch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: phoneRelogin.cookieHeader,
      'X-CSRF-Token': phoneRelogin.csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
    body: JSON.stringify({ forceRepair: true }),
  });
  assert.equal(phoneRepair.status, 200);
  const phoneRepairData = await phoneRepair.json();
  assert.equal(phoneRepairData.mode, 'minted');
  assert.equal(phoneRepairData.forceRepair, true);
  assert.equal(phoneRepairData.url, 'https://hub.example.com/plex/#pairing=ZnJlc2gtbWludGVkLWNvZGUtMDAw3');
  assert.equal(mintCalls.length, 3);
  assert.deepEqual(mintCalls[2], {
    hostId: 'plex',
    orcaEnvironment: '',
    address: 'wss://hub.example.com/plex',
    rotate: true,
  });

  // 7. Remote host `mac` configured with `orcaEnvironment` auto-mints with that environment
  const updateMacRes = await fetch(`${baseUrl}/api/hosts/mac`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Cookie: laptop.cookieHeader,
      'X-CSRF-Token': laptop.csrfToken,
    },
    body: JSON.stringify({
      upstream: 'http://100.64.0.2:6768',
      orcaEnvironment: 'mac-office',
    }),
  });
  assert.equal(updateMacRes.status, 200);
  const macUpdated = (await updateMacRes.json()).host;
  assert.equal(macUpdated.orcaEnvironment, 'mac-office');
  assert.equal(macUpdated.canAutoMint, true);

  const macLaunch = await fetch(`${baseUrl}/api/hosts/mac/launch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: laptop.cookieHeader,
      'X-CSRF-Token': laptop.csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
    body: JSON.stringify({}),
  });
  assert.equal(macLaunch.status, 200);
  const macLaunchData = await macLaunch.json();
  assert.equal(macLaunchData.mode, 'minted');
  assert.equal(macLaunchData.url, 'https://hub.example.com/mac/#pairing=ZnJlc2gtbWludGVkLWNvZGUtMDAw4');
  assert.deepEqual(mintCalls[3], {
    hostId: 'mac',
    orcaEnvironment: 'mac-office',
    address: 'wss://hub.example.com/mac',
    rotate: false,
  });

  // 8. Remote host `s23u` WITHOUT orcaEnvironment or pairingCode returns clean 422 fallback
  const s23uLaunchFail = await fetch(`${baseUrl}/api/hosts/s23u/launch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: laptop.cookieHeader,
      'X-CSRF-Token': laptop.csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
    body: JSON.stringify({}),
  });
  assert.equal(s23uLaunchFail.status, 422);
  const s23uErr = await s23uLaunchFail.json();
  assert.equal(s23uErr.code, 'AUTO_MINT_UNAVAILABLE');
  assert.match(s23uErr.error, /Auto-minting is not configured/);

  // Direct launch fallback works when allowWithoutPairing: true
  const s23uDirect = await fetch(`${baseUrl}/api/hosts/s23u/launch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: laptop.cookieHeader,
      'X-CSRF-Token': laptop.csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
    body: JSON.stringify({ allowWithoutPairing: true }),
  });
  assert.equal(s23uDirect.status, 200);
  const s23uDirectData = await s23uDirect.json();
  assert.equal(s23uDirectData.mode, 'direct');
  assert.equal(s23uDirectData.url, 'https://hub.example.com/s23u/');

  // 9. Remote host with manual single-use static pairingCode: works once, blocks reuse on 2nd device
  const staticToken = 'c3RhdGljLXNpbmdsZS11c2UtdG9rZW4tNzc3Nw';
  await fetch(`${baseUrl}/api/hosts/s23u`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Cookie: laptop.cookieHeader,
      'X-CSRF-Token': laptop.csrfToken,
    },
    body: JSON.stringify({
      pairingAction: 'replace',
      pairingCode: `orca://pair?code=${staticToken}`,
    }),
  });

  // Device B (laptop) consumes the static code
  const s23uStatic1 = await fetch(`${baseUrl}/api/hosts/s23u/launch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: laptop.cookieHeader,
      'X-CSRF-Token': laptop.csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
    body: JSON.stringify({}),
  });
  assert.equal(s23uStatic1.status, 200);
  const s23uStatic1Data = await s23uStatic1.json();
  assert.equal(s23uStatic1Data.mode, 'static');
  assert.equal(s23uStatic1Data.url, `https://hub.example.com/s23u/#pairing=${staticToken}`);

  // Device B second launch -> already-paired bare URL
  const s23uStaticAgain = await fetch(`${baseUrl}/api/hosts/s23u/launch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: laptop.cookieHeader,
      'X-CSRF-Token': laptop.csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
    body: JSON.stringify({}),
  });
  assert.equal(s23uStaticAgain.status, 200);
  assert.equal((await s23uStaticAgain.json()).mode, 'already-paired');

  // Device A (phone) tries to launch s23u -> static code already consumed, returns clean 422!
  const s23uSecondDevice = await fetch(`${baseUrl}/api/hosts/s23u/launch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: phoneRelogin.cookieHeader,
      'X-CSRF-Token': phoneRelogin.csrfToken,
      'X-Forwarded-Proto': 'https',
      'X-Forwarded-Host': 'hub.example.com',
    },
    body: JSON.stringify({}),
  });
  assert.equal(s23uSecondDevice.status, 422);
  const s23uSecondErr = await s23uSecondDevice.json();
  assert.equal(s23uSecondErr.code, 'AUTO_MINT_UNAVAILABLE');
  assert.equal(s23uSecondErr.reason, 'static_code_consumed');

  // GET /api/devices lists both tracked devices
  const devicesRes = await (
    await fetch(`${baseUrl}/api/devices`, { headers: { Cookie: laptop.cookieHeader } })
  ).json();
  assert.equal(devicesRes.devices.length, 2);
  const currentDev = devicesRes.devices.find((d) => d.current);
  assert.equal(currentDev.id, laptop.deviceId);
  assert.deepEqual(currentDev.pairedHostIds.sort(), ['mac', 'plex', 's23u']);
});
