// Fleet Updater as a web app on this computer: npm start. Only this computer can reach it.
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../src/lock.js';
import '../src/relay-rules.js';
import { PrusaWindow, findBrowser } from './browser.js';
import { HOME, findRunning, forget, pageAddress, proof, remember } from './running.js';

const PORT = 4177, UPLOAD_MS = 15 * 60e3;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const FILES = /^\/(stopped\.html|dashboard\.(html|js|css)|queues\.js|src\/(providers\/)?[a-z-]+\.js|icons\/icon-\d+\.png)$/;
const FIRMWARE = /^https:\/\/github\.com\/prusa3d\/Prusa-Firmware-Buddy\/releases\/download\/[\w.+-]+\/[\w.+%-]+\.bbf$/;
const HEADERS = {
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
};

/** The only requests that may go to a self-hosted server. */
export function selfAllows({ method, path, body }) {
  if (typeof path !== 'string' || /\.\.|%2e%2e/i.test(path)) return false;
  const id = '[\\w.%~:-]+';
  if (method === 'GET') return new RegExp(`^/api/v1/devices(\\?limit=\\d+&offset=\\d+|/${id})$`).test(path);
  if (method === 'PUT') return new RegExp(`^/api/v1/devices/${id}/files/content\\?path=usb%2F[\\w.%+-]+\\.bbf&replace=true$`, 'i').test(path);
  return method === 'POST' && new RegExp(`^/api/v1/devices/${id}/commands$`).test(path) && body?.verb === 'core.command.flash' && /^\/usb\/[^/]+\.bbf$/i.test(body?.args?.path ?? '');
}

const read = async (req, max = 1e6) => { const parts = []; let n = 0; for await (const c of req) { n += c.length; if (n > max) throw new Error('Too large'); parts.push(c); } return Buffer.concat(parts).toString(); };

/** window: a PrusaWindow or a stand-in with the same methods. */
export function createApp({ window, key, port = PORT, quit = () => {} }) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  let selfOrigin = null;
  const keyOk = (k) => { const a = Buffer.from(String(k ?? '')), b = Buffer.from(key); return a.length === b.length && timingSafeEqual(a, b); };

  const actions = {
    async '/status'() { return { signingIn: window.signingIn }; },
    async '/signin'() { await window.startSignIn(); return { signingIn: true }; },
    async '/signin-done'() { await window.finishSignIn(); return { signingIn: false }; },
    async '/signout'() { await window.signOut(); return { signingIn: false }; },
    async '/quit'() { setTimeout(quit, 1000); return { ok: true }; },
    async '/relay'(r) {
      if (!relayAllows(r) || (r.method !== 'GET' && !updatesAllowed(r.path.split('/')[3]))) return { blocked: true };
      if (window.signingIn) return { setup: 'Finish signing in to Prusa first' };
      try { return await window.request({ method: r.method, path: r.path, body: r.body }); }
      catch (e) { return e.notSent ? { setup: e.message } : { error: e.message }; }
    },
    async '/self-origin'({ origin }) {
      const u = new URL(origin); if (!/^https?:$/.test(u.protocol) || u.origin !== origin) throw new Error('Not a server address');
      selfOrigin = origin; return { ok: true };
    },
    async '/firmware-list'() {
      const r = await fetch('https://api.github.com/repos/prusa3d/Prusa-Firmware-Buddy/releases?per_page=30', { signal: AbortSignal.timeout(45_000) });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
  };

  /** Passes a request on to the self-hosted server. Redirects are not followed, so the credential stays there. */
  function selfProxy(req, res) {
    let r; try { r = JSON.parse(decodeURIComponent(req.headers['x-fleet-request'])); } catch { r = {}; }
    const raw = r.method === 'PUT';
    if (!selfOrigin || !selfAllows(r) || (r.method !== 'GET' && !updatesAllowed(r.path.split('/')[4]))) { req.resume(); return json(res, 200, { blocked: true }); }
    const text = r.body ? JSON.stringify(r.body) : '';
    const out = (selfOrigin.startsWith('https') ? https : http).request(selfOrigin + r.path, {
      method: r.method, signal: AbortSignal.timeout(raw ? UPLOAD_MS : 45_000),
      headers: { accept: 'application/json', authorization: `Bearer ${r.token}`, ...(raw ? { 'content-type': 'application/octet-stream', 'content-length': req.headers['content-length'] ?? 0 } : text ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } : {}) },
    }, async (back) => { let body = null; try { body = JSON.parse(await read(back, 2e7)); } catch { /* not JSON */ } json(res, 200, { status: back.statusCode, body }); });
    out.on('error', (e) => { if (!res.headersSent) json(res, 200, { error: e.message }); });
    if (raw) req.pipe(out); else { req.resume(); out.end(text); }
  }
  async function firmware(req, res) {
    const { url } = JSON.parse(await read(req));
    if (!FIRMWARE.test(url)) return json(res, 403, { message: 'Not a Prusa firmware file' });
    const r = await fetch(url, { signal: AbortSignal.timeout(UPLOAD_MS) });
    res.writeHead(r.status, { ...HEADERS, 'content-type': 'application/octet-stream' }).end(Buffer.from(await r.arrayBuffer()));
  }
  const json = (res, status, body) => res.writeHead(status, { ...HEADERS, 'content-type': 'application/json' }).end(JSON.stringify(body));

  const server = http.createServer(async (req, res) => {
    try {
      // Another website could point its own name at this address, so the name must be ours.
      if (!hosts.has(req.headers.host)) return json(res, 403, { message: 'Wrong address' });
      const { pathname, searchParams } = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'GET') {
        if (pathname === '/') return res.writeHead(302, { ...HEADERS, location: '/dashboard.html' }).end();
        if (pathname === '/hello') { const n = searchParams.get('n') ?? ''; return /^[0-9a-f]{32}$/.test(n) ? json(res, 200, { proof: proof(key, n) }) : json(res, 404, { message: 'Not found' }); }
        if (!FILES.test(pathname)) return json(res, 404, { message: 'Not found' });
        let data = await readFile(new URL(pathname === '/stopped.html' ? './stopped.html' : `..${pathname}`, import.meta.url));
        if (pathname === '/dashboard.html') data = data.toString().replace('<head>', '<head><meta name="fleet-mode" content="webapp">');
        return res.writeHead(200, { ...HEADERS, 'content-type': TYPES[extname(pathname)] }).end(data);
      }
      const from = req.headers.origin;
      if (req.method !== 'POST' || (from && !hosts.has(from.replace(/^http:\/\//, ''))) || !keyOk(req.headers['x-fleet-key'])) { req.resume(); return res.writeHead(403, { ...HEADERS, 'x-fleet-refused': '1' }).end(); }
      if (pathname === '/self') return selfProxy(req, res);
      if (pathname === '/firmware') return await firmware(req, res);
      const action = Object.hasOwn(actions, pathname) && actions[pathname];
      if (!action) return json(res, 404, { message: 'Not found' });
      const text = await read(req);
      json(res, 200, await action(text ? JSON.parse(text) : {}));
    } catch (e) { if (!res.headersSent) json(res, 500, { message: e.message }); else res.end(); }
  });
  server.requestTimeout = UPLOAD_MS + 60e3;
  return server;
}

/** How to show the page: in its own window with Chrome or Edge (asApp), otherwise in the normal browser. */
export function openCommand(url, { asApp = false, platform = process.platform, browser = findBrowser() } = {}) {
  if (asApp && browser && platform === 'darwin' && browser.includes('.app/')) return ['open', ['-na', browser.slice(0, browser.indexOf('.app/') + 4), '--args', `--app=${url}`]];
  if (asApp && browser) return [browser, [`--app=${url}`]];
  return { darwin: ['open', [url]], win32: ['rundll32', ['url.dll,FileProtocolHandler', url]] }[platform] ?? ['xdg-open', [url]];
}
const show = (url, asApp) => new Promise((done) => { const c = spawn(...openCommand(asApp ? `${url}&app` : url, { asApp }), { stdio: 'ignore', detached: true }); c.once('spawn', done).once('error', done); c.unref(); });

/** FLEET_APP is set by the installed application, which has no terminal to print to. */
async function main() {
  const asApp = !!process.env.FLEET_APP, errorFile = join(HOME, 'error.txt'), logFile = join(HOME, 'log.txt');
  const log = async (text) => { if (asApp) await appendFile(logFile, `${new Date().toISOString()} ${text}\n`).catch(() => {}); };
  const fail = async (text) => { if (asApp) await writeFile(errorFile, text).catch(() => {}); await log(`Stopped: ${text}`); console.error(text); process.exit(1); };
  if (asApp) { await mkdir(HOME, { recursive: true, mode: 0o700 }); await rm(errorFile, { force: true }); }
  const reopen = async () => {
    const running = await findRunning();
    if (!running) return false;
    if (!process.env.FLEET_NO_OPEN) await show(pageAddress(running), asApp);
    console.log('Fleet Updater is already running. Its page was opened again.');
    return true;
  };
  if (await reopen()) process.exit(0);
  if (asApp) await writeFile(logFile, '', { mode: 0o600 }).catch(() => {});

  const window = new PrusaWindow(), key = randomBytes(32).toString('hex'), me = { port: PORT, key };
  if (!window.browser) return fail('Fleet Updater needs Google Chrome or Microsoft Edge. Install one, then start again.');
  let stopping = false;
  const stop = async () => {
    if (stopping) return; stopping = true;
    await forget(me).catch(() => {});
    server.close(); server.closeAllConnections();
    await window.finishSignIn().catch(() => {}); await window.stop(); await log('Stopped'); process.exit(0);
  };
  const server = createApp({ window, key, quit: stop });
  server.on('error', async (e) => {
    if (e.code !== 'EADDRINUSE') return fail(e.message);
    if (await reopen()) process.exit(0);
    await fail(`Another program is using port ${PORT}. If Fleet Updater is already running in a terminal, stop it there first.`);
  });
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, stop);
  server.listen(PORT, '127.0.0.1', async () => {
    await remember(me).catch((e) => log(`Could not save the address: ${e.message}`));
    await log(`Started on port ${PORT} with Node ${process.versions.node}`);
    const url = pageAddress(me);
    if (!asApp) console.log(`Fleet Updater is running. Keep this window open.\n\nIf the page did not open, use this private address:\n${url}\n\nTo stop: press Ctrl+C.`);
    if (!process.env.FLEET_NO_OPEN) await show(url, asApp);
  });
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
