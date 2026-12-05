import { execFile } from 'node:child_process';

export function execFileP(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.message += `\n${stderr || ''}`;
        reject(err);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function slugify(str) {
  const s = String(str || 'video')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'video';
}

export async function retry(fn, { attempts = 3, delay = 4000, label = '' } = {}) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      return await fn(i);
    } catch (err) {
      lastErr = err;
      console.warn(`[retry] ${label} falhou (${i}/${attempts}): ${err.message}`);
      if (i < attempts) await sleep(delay);
    }
  }
  throw lastErr;
}
