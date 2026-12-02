#!/usr/bin/env node
import { AuthStore, MIN_PASSWORD_LENGTH } from '../src/auth-store.js';
import { loadConfig } from '../src/config.js';

function readHiddenLine(prompt) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    let value = '';

    stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    const cleanup = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
    };

    const onData = (ch) => {
      for (const char of ch) {
        if (char === '\r' || char === '\n') {
          cleanup();
          stdout.write('\n');
          resolve(value);
          return;
        }
        if (char === '\u0003') {
          cleanup();
          stdout.write('\n');
          reject(new Error('Aborted'));
          return;
        }
        if (char === '\u007f' || char === '\b') {
          if (value.length > 0) value = value.slice(0, -1);
          continue;
        }
        value += char;
      }
    };

    stdin.on('data', onData);
  });
}

function readFromPipedStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => {
      const text = chunks.join('').replace(/\r?\n$/, '');
      resolve(text);
    });
    process.stdin.on('error', reject);
  });
}

async function main() {
  const config = loadConfig();
  const authStore = new AuthStore(config.authFile, config.bootstrapTokenFile);

  let password;
  if (process.stdin.isTTY) {
    password = await readHiddenLine(`Enter new Orca Hub password (min ${MIN_PASSWORD_LENGTH} chars): `);
    const confirm = await readHiddenLine('Confirm password: ');
    if (password !== confirm) {
      console.error('Error: Passwords do not match.');
      process.exit(1);
    }
  } else {
    password = await readFromPipedStdin();
  }

  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    console.error(`Error: Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
    process.exit(1);
  }

  await authStore.setPassword(password);
  console.log(`Password hash updated in ${config.authFile} (mode 0600).`);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
