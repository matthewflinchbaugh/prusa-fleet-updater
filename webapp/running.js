// Lets a second start find the program that is already running and show its page again.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { profileFolder } from './browser.js';

export const HOME = dirname(profileFolder()); // this program's own folder for the current user account
const file = (home) => join(home, 'running.json');
export const proof = (key, nonce) => createHmac('sha256', key).update(nonce).digest('hex');

/** Only this user account can read the file, because it holds the private address. */
export async function remember({ port, key }, home = HOME) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const tmp = `${file(home)}.${process.pid}`;
  await writeFile(tmp, JSON.stringify({ pid: process.pid, port, key }), { mode: 0o600 });
  await rename(tmp, file(home));
}
/** Removes the file, unless a newer start has already replaced it. */
export async function forget({ key }, home = HOME) {
  if ((await load(home))?.key === key) await rm(file(home), { force: true });
}
const load = async (home) => { try { return JSON.parse(await readFile(file(home), 'utf8')); } catch { return null; } };

/** The running copy as {port, key, pid}, or null. It has to prove that it knows the key; the key itself is not sent. */
export async function findRunning(home = HOME) {
  const r = await load(home);
  if (!r || !Number.isInteger(r.port) || typeof r.key !== 'string' || !r.key) return null;
  try {
    const nonce = randomBytes(16).toString('hex');
    const res = await fetch(`http://127.0.0.1:${r.port}/hello?n=${nonce}`, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    const got = Buffer.from(String((await res.json()).proof ?? '')), want = Buffer.from(proof(r.key, nonce));
    return got.length === want.length && timingSafeEqual(got, want) ? r : null;
  } catch { return null; }
}
export const pageAddress = ({ port, key }) => `http://127.0.0.1:${port}/dashboard.html#key=${key}`;
