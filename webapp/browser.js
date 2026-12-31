// A separate Chrome (or Edge) with its own profile, where the person signs in to Prusa Connect.
// Signing in happens in an ordinary window. Afterwards the same profile runs in the background and
// makes the allowed requests, so this program never sees a password or a sign-in cookie.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const CONNECT = 'https://connect.prusa3d.com';
const PAGE = `${CONNECT}/printers`; // the real page, because it renews its own sign-in
const SCRIPT = await readFile(new URL('../src/page-request.js', import.meta.url), 'utf8');
const REQUEST_MS = 45_000;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export function findBrowser(platform = process.platform, env = process.env, exists = existsSync) {
  const win = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
  const places = {
    darwin: ['/Applications', join(env.HOME ?? '', 'Applications')].flatMap((d) => [`${d}/Google Chrome.app/Contents/MacOS/Google Chrome`, `${d}/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`, `${d}/Chromium.app/Contents/MacOS/Chromium`]),
    win32: ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe'].flatMap((f) => win.map((d) => `${d}\\${f}`)),
  }[platform] ?? ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'].flatMap((f) => ['/usr/bin', '/usr/local/bin', '/snap/bin'].map((d) => `${d}/${f}`));
  return [env.FLEET_BROWSER, ...places].find((p) => p && exists(p)) ?? null;
}

export function profileFolder(platform = process.platform, env = process.env) {
  if (platform === 'darwin') return join(homedir(), 'Library/Application Support/Fleet Updater/browser');
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? homedir(), 'Fleet Updater', 'browser');
  return join(env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), 'fleet-updater/browser');
}

const gone = (child) => child.exitCode !== null || child.signalCode !== null;
const ended = (child) => (gone(child) ? Promise.resolve() : new Promise((r) => child.once('exit', r)));

export class PrusaWindow {
  constructor({ browser = findBrowser(), profile = profileFolder() } = {}) { Object.assign(this, { browser, profile, child: null, signin: null, starting: null }); }

  async open(args, stdio) {
    if (!this.browser) throw new Error('Google Chrome or Microsoft Edge was not found on this computer');
    await mkdir(this.profile, { recursive: true, mode: 0o700 });
    const child = spawn(this.browser, [`--user-data-dir=${this.profile}`, '--no-first-run', '--no-default-browser-check', ...args], { stdio });
    child.on('error', () => {});
    return child;
  }

  /** An ordinary window, not controlled by this program. */
  async startSignIn() {
    if (this.signin && !gone(this.signin)) return;
    await this.stop();
    this.signin = await this.open(['--new-window', `${CONNECT}/printers`], 'ignore');
  }
  get signingIn() { return !!this.signin && !gone(this.signin); }

  /** Closes the sign-in window the normal way, so Chrome saves the sign-in. */
  async finishSignIn() {
    if (this.signingIn) {
      if (process.platform === 'win32') spawn('taskkill', ['/pid', String(this.signin.pid), '/t'], { stdio: 'ignore' }); else this.signin.kill('SIGTERM');
      await Promise.race([ended(this.signin), pause(10_000)]);
      if (this.signingIn) throw new Error('Close the Prusa sign-in window, then try again');
    }
    this.signin = null;
  }

  start() {
    if (this.signingIn) throw new Error('Finish signing in first');
    // child is set a moment later, so requests that arrive together must share the same start.
    if (this.starting && !(this.child && gone(this.child))) return this.starting;
    return (this.starting = this.connect().catch(async (e) => { await this.stop(); throw e; }));
  }

  async connect() {
    const child = this.child = await this.open(['--headless=new', '--remote-debugging-pipe', 'about:blank'], ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']);
    this.next = 0; this.waiting = new Map();
    let text = '';
    child.stdio[4].setEncoding('utf8').on('data', (d) => {
      const parts = (text + d).split('\0'); text = parts.pop();
      for (const p of parts) { const m = JSON.parse(p); const w = this.waiting.get(m.id); if (w) { this.waiting.delete(m.id); if (m.error) w.no(new Error(m.error.message)); else w.ok(m.result); } }
    });
    child.stdio[3].on('error', () => {});
    child.once('exit', () => { for (const w of this.waiting.values()) w.no(new Error('The Prusa window closed')); this.waiting.clear(); });
    const { targetId } = await this.call('Target.createTarget', { url: PAGE });
    this.session = (await this.call('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    await this.settle();
  }

  /** Waits until Prusa Connect shows either its own page or the sign-in page. */
  async settle() {
    for (let i = 0, away = 0; i < 80; i++) {
      const at = await this.evaluate(`[location.origin, document.readyState, !!(location.origin === ${JSON.stringify(CONNECT)} && localStorage.getItem('auth.access_token'))].join()`).catch(() => '');
      if (at === `${CONNECT},complete,true`) return;
      away = at.startsWith('https://') && !at.startsWith(CONNECT) && at.includes('complete') ? away + 1 : 0;
      if (away >= 4) return; // signed out: Prusa moved on to its sign-in page
      await pause(250);
    }
    throw new Error('Cannot reach Prusa Connect');
  }

  call(method, params = {}, sessionId, ms = 20_000) {
    return new Promise((ok, no) => {
      if (!this.child || gone(this.child)) return no(new Error('The Prusa window is not running'));
      const id = ++this.next, timer = setTimeout(() => { this.waiting.delete(id); no(new Error('No answer from the Prusa window')); }, ms);
      const end = (f) => (v) => { clearTimeout(timer); f(v); };
      this.waiting.set(id, { ok: end(ok), no: end(no) });
      this.child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }
  async evaluate(expression, ms) {
    const r = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, this.session, ms);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'Script error');
    return r.result.value;
  }

  /**
   * The caller must already have checked the request. Gives {status, body}. Throws if it did not work;
   * notSent on the error means Prusa never got it.
   */
  async request(req) {
    try { await this.start(); } catch (e) { throw Object.assign(e, { notSent: true }); }
    const r = await this.ask(req);
    if (r.status !== 401 || req.method !== 'GET') return r;
    // Perhaps the sign-in only needs renewing, for example after the computer slept.
    await this.call('Page.navigate', { url: PAGE }, this.session); await pause(500); await this.settle();
    return this.ask(req);
  }
  ask(req) {
    return this.evaluate(`location.origin !== ${JSON.stringify(CONNECT)} ? { status: 401, body: { message: 'Signed out' } } : (() => { ${SCRIPT}\nreturn pageRequest(${JSON.stringify(req)}); })()`, REQUEST_MS + 5000);
  }

  async stop() {
    const child = this.child; this.child = null; this.starting = null;
    if (!child || gone(child)) return;
    child.stdio[3].write(`${JSON.stringify({ id: 0, method: 'Browser.close' })}\0`);
    await Promise.race([ended(child), pause(5000)]);
    if (!gone(child)) { child.kill('SIGKILL'); await ended(child); }
  }

  /** Forgets the sign-in by deleting this program's own browser profile. */
  async signOut() { await this.finishSignIn(); await this.stop(); await rm(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
