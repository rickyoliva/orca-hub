import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function ensureDirSync(dirPath, mode = 0o700) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode });
  }
  try {
    fs.chmodSync(dirPath, mode);
  } catch {
    // Ignore on filesystems that don't support POSIX modes
  }
}

export function atomicWriteFileSync(filePath, content, mode = 0o600) {
  const dir = path.dirname(filePath);
  ensureDirSync(dir, 0o700);
  const tmpName = `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  const fd = fs.openSync(tmpPath, 'w', mode);
  try {
    fs.writeFileSync(fd, content, { encoding: 'utf8' });
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.chmodSync(tmpPath, mode);
  } catch {
    // Ignore on non-POSIX filesystems
  }
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    // Ignore on non-POSIX filesystems
  }
}

export function atomicWriteJsonSync(filePath, data, mode = 0o600) {
  const formatted = `${JSON.stringify(data, null, 2)}\n`;
  atomicWriteFileSync(filePath, formatted, mode);
}

export function enforceModeSync(filePath, mode = 0o600) {
  if (!fs.existsSync(filePath)) return;
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    // Ignore on non-POSIX filesystems
  }
}
