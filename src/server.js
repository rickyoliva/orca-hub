import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.js';
import { ROOT_DIR } from './config.js';

function loadDotEnvIfPresent() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnvIfPresent();

const app = createApp();
const { host, port } = await app.listen();

console.log(`Orca Hub listening on http://${host}:${port}`);
console.log(`Config file: ${app.config.hostsFile}`);
console.log(`WebAuthn RP: ${app.config.rpId} (${app.config.rpOrigins.join(', ')})`);

if (!app.stores.authStore.isInitialized()) {
  const bootstrapPath = app.stores.authStore.getBootstrapTokenPath();
  console.log('');
  console.log('First-run setup required (no password configured yet):');
  console.log(`  1. Run: npm run set-password`);
  console.log(`  2. Or open the web UI and enter the one-time token from:`);
  console.log(`     ${bootstrapPath}`);
  console.log('');
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down Orca Hub...`);
  try {
    await app.close();
  } finally {
    process.exit(0);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
