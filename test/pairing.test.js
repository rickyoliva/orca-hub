import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLaunchUrl, maskPairingCode, normalizePairingInput, normalizeTargetUrl } from '../src/pairing.js';

const SAMPLE_TOKEN = 'eyJ2IjoxLCJob3N0IjoicGxleCIsInRva2VuIjoiYWJjMTIzIn0';

test('normalizePairingInput handles all supported input formats', () => {
  assert.equal(normalizePairingInput(''), '');
  assert.equal(normalizePairingInput(`orca://pair?code=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`orca://pair#${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`https://hub.example.com/plex/#pairing=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`https://hub.example.com/plex/?pairing=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`https://hub.example.com/plex/#orca://pair?code=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`#pairing=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`pairing=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(SAMPLE_TOKEN), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`"${SAMPLE_TOKEN}"`), SAMPLE_TOKEN);
});

test('normalizePairingInput rejects malformed inputs', () => {
  assert.throws(() => normalizePairingInput('short'));
  assert.throws(() => normalizePairingInput('https://hub.example.com/plex/'));
  assert.throws(() => normalizePairingInput('orca://other?code=abcdefghijkl'));
  assert.throws(() => normalizePairingInput('has spaces inside token'));
});

test('normalizeTargetUrl enforces trailing slash on subpaths and strips query secrets', () => {
  assert.equal(normalizeTargetUrl('/plex'), '/plex/');
  assert.equal(normalizeTargetUrl('/plex/'), '/plex/');
  assert.equal(normalizeTargetUrl('/plex?pairing=secret123456'), '/plex/');
  assert.equal(normalizeTargetUrl('https://hub.example.com/plex'), 'https://hub.example.com/plex/');
  assert.equal(normalizeTargetUrl('https://hub.example.com/plex?code=leak&foo=1#old'), 'https://hub.example.com/plex/?foo=1');
  assert.throws(() => normalizeTargetUrl('//evil.example/plex'));
  assert.throws(() => normalizeTargetUrl('javascript:alert(1)'));
});

test('buildLaunchUrl always uses #pairing= fragment with trailing slash and never ?pairing=', () => {
  const fromRelative = buildLaunchUrl('/plex', `orca://pair?code=${SAMPLE_TOKEN}`, 'https://hub.example.com');
  assert.equal(fromRelative, `https://hub.example.com/plex/#pairing=${encodeURIComponent(SAMPLE_TOKEN)}`);
  assert.equal(fromRelative.includes('?pairing='), false);

  const fromFull = buildLaunchUrl('https://hub.example.com/mac', SAMPLE_TOKEN);
  assert.equal(fromFull, `https://hub.example.com/mac/#pairing=${encodeURIComponent(SAMPLE_TOKEN)}`);

  const withoutPairing = buildLaunchUrl('/s23u', '', 'https://hub.example.com');
  assert.equal(withoutPairing, 'https://hub.example.com/s23u/');
});

test('maskPairingCode hides sensitive token body', () => {
  assert.equal(maskPairingCode(''), '');
  assert.equal(maskPairingCode('short123'), '••••••••');
  assert.equal(maskPairingCode('abcdef1234567890wxyz'), '••••••••wxyz');
});
