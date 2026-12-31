// Fleet Updater as a web app on this computer: npm start. Only this computer can reach it.
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../src/lock.js';
import '../src/relay-rules.js';
import { PrusaWindow } from './browser.js';

const PORT = 4177, UPLOAD_MS = 15 * 60e3;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const FILES = /^\/(dashboard\.(html|js|css)|queues\.js|src\/(providers\/)?[a-z-]+\.js|icons\/icon-\d+\.png)$/;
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
export function createApp({ window, key, port = PORT }) {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  let selfOrigin = null;
  const keyOk = (k) => { const a = Buffer.from(String(k ?? '')), b = Buffer.from(key); return a.length === b.length && timingSafeEqual(a, b); };

  const actions = {
    async '/status'() { return { signingIn: window.signingIn }; },
    async '/signin'() { await window.startSignIn(); return { signingIn: true }; },
    async '/signin-done'() { await window.finishSignIn(); return { signingIn: false }; },
    async '/signout'() { await window.signOut(); return { signingIn: false }; },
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
      const { pathname } = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'GET') {
        if (pathname === '/') return res.writeHead(302, { ...HEADERS, location: '/dashboard.html' }).end();
        if (!FILES.test(pathname)) return json(res, 404, { message: 'Not found' });
        let data = await readFile(new URL(`..${pathname}`, import.meta.url));
        if (pathname === '/dashboard.html') data = data.toString().replace('<head>', '<head><meta name="fleet-mode" content="webapp">');
        return res.writeHead(200, { ...HEADERS, 'content-type': TYPES[extname(pathname)] }).end(data);
      }
      const from = req.headers.origin;
      if (req.method !== 'POST' || (from && !hosts.has(from.replace(/^http:\/\//, ''))) || !keyOk(req.headers['x-fleet-key'])) { req.resume(); return json(res, 403, { message: 'Not allowed' }); }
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

function openPage(url) {
  const [cmd, args] = { darwin: ['open', [url]], win32: ['rundll32', ['url.dll,FileProtocolHandler', url]] }[process.platform] ?? ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const window = new PrusaWindow(), key = randomBytes(32).toString('hex');
  if (!window.browser) { console.error('Fleet Updater needs Google Chrome or Microsoft Edge. Install one, then start again.'); process.exit(1); }
  const server = createApp({ window, key });
  server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Fleet Updater already seems to be running (port ${PORT} is in use). Stop it first.` : e.message); process.exit(1); });
  server.listen(PORT, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${PORT}/dashboard.html#key=${key}`;
    console.log(`Fleet Updater is running. Keep this window open.\n\nIf the page did not open, use this private address:\n${url}\n\nTo stop: press Ctrl+C.`);
    if (!process.env.FLEET_NO_OPEN) openPage(url);
  });
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; server.close(); server.closeAllConnections(); await window.finishSignIn().catch(() => {}); await window.stop(); process.exit(0); };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(s, stop);
}
