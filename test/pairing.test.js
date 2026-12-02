import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLaunchUrl, maskPairingCode, normalizePairingInput, normalizeTargetUrl } from '../src/pairing.js';

const SAMPLE_TOKEN = 'eyJ2IjoxLCJob3N0IjoicGxleCIsInRva2VuIjoiYWJjMTIzIn0';

test('normalizePairingInput handles all supported input formats', () => {
  assert.equal(normalizePairingInput(''), '');
  assert.equal(normalizePairingInput(`orca://pair?code=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`orca://pair#${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`https://ai.oliva.au/plex/#pairing=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`https://ai.oliva.au/plex/?pairing=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`https://ai.oliva.au/plex/#orca://pair?code=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`#pairing=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`pairing=${SAMPLE_TOKEN}`), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(SAMPLE_TOKEN), SAMPLE_TOKEN);
  assert.equal(normalizePairingInput(`"${SAMPLE_TOKEN}"`), SAMPLE_TOKEN);
});

test('normalizePairingInput rejects malformed inputs', () => {
  assert.throws(() => normalizePairingInput('short'));
  assert.throws(() => normalizePairingInput('https://ai.oliva.au/plex/'));
  assert.throws(() => normalizePairingInput('orca://other?code=abcdefghijkl'));
  assert.throws(() => normalizePairingInput('has spaces inside token'));
});

test('normalizeTargetUrl enforces trailing slash on subpaths and strips query secrets', () => {
  assert.equal(normalizeTargetUrl('/plex'), '/plex/');
  assert.equal(normalizeTargetUrl('/plex/'), '/plex/');
  assert.equal(normalizeTargetUrl('/plex?pairing=secret123456'), '/plex/');
  assert.equal(normalizeTargetUrl('https://ai.oliva.au/plex'), 'https://ai.oliva.au/plex/');
  assert.equal(normalizeTargetUrl('https://ai.oliva.au/plex?code=leak&foo=1#old'), 'https://ai.oliva.au/plex/?foo=1');
  assert.throws(() => normalizeTargetUrl('//evil.example/plex'));
  assert.throws(() => normalizeTargetUrl('javascript:alert(1)'));
});

test('buildLaunchUrl always uses #pairing= fragment with trailing slash and never ?pairing=', () => {
  const fromRelative = buildLaunchUrl('/plex', `orca://pair?code=${SAMPLE_TOKEN}`, 'https://ai.oliva.au');
  assert.equal(fromRelative, `https://ai.oliva.au/plex/#pairing=${encodeURIComponent(SAMPLE_TOKEN)}`);
  assert.equal(fromRelative.includes('?pairing='), false);

  const fromFull = buildLaunchUrl('https://ai.oliva.au/mac', SAMPLE_TOKEN);
  assert.equal(fromFull, `https://ai.oliva.au/mac/#pairing=${encodeURIComponent(SAMPLE_TOKEN)}`);

  const withoutPairing = buildLaunchUrl('/s23u', '', 'https://ai.oliva.au');
  assert.equal(withoutPairing, 'https://ai.oliva.au/s23u/');
});

test('maskPairingCode hides sensitive token body', () => {
  assert.equal(maskPairingCode(''), '');
  assert.equal(maskPairingCode('short123'), '••••••••');
  assert.equal(maskPairingCode('abcdef1234567890wxyz'), '••••••••wxyz');
});
