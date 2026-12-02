import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getHostMintStrategy } from './hosts-store.js';
import { normalizePairingInput, normalizeTargetUrl } from './pairing.js';

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveOrcaBinary(configuredBin = '') {
  if (configuredBin && typeof configuredBin === 'string' && configuredBin.trim()) {
    return configuredBin.trim();
  }
  const home = os.homedir();
  const candidates = [
    path.join(home, '.config', 'orca', 'cli', 'bin', 'orca'),
    path.join(home, '.local', 'bin', 'orca'),
  ];
  for (const candidate of candidates) {
    if (isExecutable(candidate)) {
      return candidate;
    }
  }
  return 'orca';
}

/**
 * Derive the WebSocket address passed to `orca pair --address <wsUrl>` from a host's
 * target URL and the Hub's public origin.
 * Example: targetUrl="/plex/", baseOrigin="https://ai.oliva.au" -> "wss://ai.oliva.au/plex"
 */
export function derivePairingAddress(targetUrl, baseOrigin = '', fallbackOrigin = '') {
  const normalizedTarget = normalizeTargetUrl(targetUrl);
  const origin = String(baseOrigin || fallbackOrigin || '').trim().replace(/\/+$/, '');
  const fullHttpUrl = normalizedTarget.startsWith('/')
    ? (origin ? `${origin}${normalizedTarget}` : '')
    : normalizedTarget;

  if (!fullHttpUrl) {
    return '';
  }

  let parsed;
  try {
    parsed = new URL(fullHttpUrl);
  } catch {
    return '';
  }

  const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const cleanPath = parsed.pathname.length > 1
    ? parsed.pathname.replace(/\/+$/, '')
    : '';
  return `${wsProto}//${parsed.host}${cleanPath}`;
}

function parseOrcaPairJson(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Handle any leading non-JSON output if present by scanning from first '{'
    const idx = trimmed.indexOf('{');
    if (idx >= 0) {
      try {
        return JSON.parse(trimmed.slice(idx));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function createPairingMinter(config = {}) {
  const orcaBin = resolveOrcaBinary(config.orcaBin);
  const timeoutMs = config.orcaPairTimeoutMs || 20_000;

  return {
    async mintPairingCode({ host, address = '', rotate = false }) {
      const strategy = getHostMintStrategy(host);
      if (!strategy.supported) {
        const err = new Error(
          `Auto-minting is not configured for ${host?.name || 'this host'}.`
        );
        err.code = 'AUTO_MINT_UNAVAILABLE';
        throw err;
      }

      const args = ['pair'];
      if (strategy.environment) {
        args.push('--environment', strategy.environment);
      }
      if (address) {
        args.push('--address', address);
      }
      if (rotate) {
        args.push('--rotate');
      }
      args.push('--json');

      const { stdout, stderr, exitErr } = await new Promise((resolve) => {
        execFile(
          orcaBin,
          args,
          {
            timeout: timeoutMs,
            maxBuffer: 1024 * 1024,
            env: {
              ...process.env,
              HOME: process.env.HOME || os.homedir(),
            },
          },
          (err, out, errOut) => {
            resolve({
              stdout: out || '',
              stderr: errOut || '',
              exitErr: err || null,
            });
          }
        );
      });

      const parsed = parseOrcaPairJson(stdout);
      if (parsed && parsed.ok === true && parsed.result) {
        if (parsed.result.available === false) {
          const err = new Error(`Orca host "${host.name}" reported pairing is unavailable.`);
          err.code = 'MINT_FAILED';
          throw err;
        }
        const rawCandidate =
          parsed.result.pairingUrl ||
          parsed.result.pairingCode ||
          parsed.result.code ||
          '';
        if (!rawCandidate) {
          const err = new Error(`Orca CLI returned no pairing code for "${host.name}".`);
          err.code = 'MINT_FAILED';
          throw err;
        }
        const pairingCode = normalizePairingInput(rawCandidate);
        return {
          pairingCode,
          endpoint: parsed.result.endpoint || address,
          deviceId: parsed.result.deviceId || '',
        };
      }

      if (parsed && parsed.ok === false && parsed.error?.message) {
        const err = new Error(`Failed to mint pairing code for "${host.name}": ${parsed.error.message}`);
        err.code = 'MINT_FAILED';
        throw err;
      }

      if (exitErr && exitErr.code === 'ENOENT') {
        const err = new Error('Orca CLI binary was not found on the Hub server.');
        err.code = 'MINT_FAILED';
        throw err;
      }

      if (exitErr && exitErr.killed) {
        const err = new Error(`Timed out minting a pairing code for "${host.name}".`);
        err.code = 'MINT_FAILED';
        throw err;
      }

      const fallbackDetail = String(stderr || exitErr?.message || 'Unknown error').split('\n')[0].trim().slice(0, 180);
      const err = new Error(`Failed to mint pairing code for "${host.name}": ${fallbackDetail}`);
      err.code = 'MINT_FAILED';
      throw err;
    },
  };
}
