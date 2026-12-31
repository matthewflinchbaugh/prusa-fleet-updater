import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, openCommand, selfAllows } from '../webapp/server.js';
import { PrusaWindow, findBrowser } from '../webapp/browser.js';
import { FakeConnect } from './fake-connect.js';

const KEY = 'k'.repeat(64), ID = '00000000-0000-4000-8000-000000000001', FLASH = { method: 'POST', path: `/app/printers/${ID}/commands/sync`, body: { command: 'SET_PRINTER_READY', kwargs: {} } };
async function app(window = {}, quit = () => {}) {
  const probe = http.createServer().listen(0, '127.0.0.1'); await new Promise((r) => probe.once('listening', r));
  const { port } = probe.address(); await new Promise((r) => probe.close(r));
  const sent = [], fake = new FakeConnect(); fake.add('A');
  const w = { signingIn: false, startSignIn: async () => { w.signingIn = true; }, finishSignIn: async () => { w.signingIn = false; }, signOut: async () => {}, request: async (r) => { sent.push(r); return fake.handle(r); }, ...window };
  const server = createApp({ window: w, key: KEY, port, quit }); await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const call = (path, { method = 'POST', headers = {}, body } = {}) => new Promise((ok, no) => {
    const q = http.request({ host: '127.0.0.1', port, path, method, headers: { ...(method === 'POST' ? { 'x-fleet-key': KEY } : {}), ...headers } }, async (r) => { let t = ''; for await (const c of r) t += c; let j; try { j = JSON.parse(t); } catch { j = t; } ok({ status: r.statusCode, body: j, headers: r.headers }); });
    q.on('error', no); q.end(typeof body === 'string' || body === undefined ? body : JSON.stringify(body));
  });
  return { call, sent, port, w, close: () => { server.close(); server.closeAllConnections(); } };
}

test('web app: only the page with the key gets through', async (t) => {
  const a = await app(); t.after(a.close);
  assert.equal((await a.call('/relay', { body: FLASH })).body.status, 200);
  for (const [why, headers] of [['no key', { 'x-fleet-key': '' }], ['wrong key', { 'x-fleet-key': 'x'.repeat(64) }], ['other site', { origin: 'https://evil.example' }], ['no origin', { origin: 'null' }], ['other name', { host: 'evil.example' }], ['other port', { host: '127.0.0.1:1' }]])
    for (const path of ['/relay', '/self', '/signout', '/firmware']) assert.equal((await a.call(path, { headers, body: FLASH })).status, 403, `${why} ${path}`);
  assert.equal(a.sent.length, 1);
  assert.equal((await a.call('/dashboard.html', { method: 'GET', headers: { host: 'evil.example' } })).status, 403);
});

test('web app: serves only its own page files', async (t) => {
  const a = await app(); t.after(a.close);
  const get = (p) => a.call(p, { method: 'GET' });
  const page = await get('/dashboard.html');
  assert.match(page.body, /fleet-mode" content="webapp"/); assert.ok(!page.body.includes(KEY)); assert.equal(page.headers['access-control-allow-origin'], undefined);
  for (const p of ['/dashboard.js', '/queues.js', '/src/transport.js', '/src/providers/cloud.js', '/icons/icon-48.png', '/dashboard.css']) assert.equal((await get(p)).status, 200, p);
  for (const p of ['/PROGRESS.md', '/webapp/server.js', '/.git/config', '/src/../package.json', '/src/%2e%2e/package.json', '/package.json', '/test/fake-connect.js', '/relay']) assert.equal((await get(p)).status, 404, p);
});

test('web app: blocked, signed out, signing in, and lost requests', async (t) => {
  const a = await app(); t.after(a.close);
  const relay = async (r) => (await a.call('/relay', { body: r })).body;
  assert.deepEqual(await relay({ ...FLASH, body: { command: 'START_PRINT', kwargs: {} } }), { blocked: true });
  assert.deepEqual(await relay({ method: 'DELETE', path: `/app/printers/${ID}/queue`, body: {} }), { blocked: true });
  assert.equal(a.sent.length, 0);
  await a.call('/signin'); assert.match((await relay(FLASH)).setup, /signing in/); assert.equal(a.sent.length, 0);
  await a.call('/signin-done');
  let tries = 0;
  a.w.request = async () => { tries++; throw new Error('The Prusa window closed'); };
  assert.deepEqual(await relay(FLASH), { error: 'The Prusa window closed' }); assert.equal(tries, 1, 'sent once');
  a.w.request = async () => { throw Object.assign(new Error('Not found'), { notSent: true }); };
  assert.deepEqual(await relay(FLASH), { setup: 'Not found' });
});

test('web app: self-hosted server gets only printer requests, and the credential goes nowhere else', async (t) => {
  const got = []; let bytes = 0;
  const self = http.createServer(async (q, r) => { got.push([q.method, q.url, q.headers.authorization]); for await (const c of q) bytes += c.length; if (q.url.endsWith('/moved')) return r.writeHead(302, { location: 'http://127.0.0.1:1/x' }).end(); r.end('{"ok":true}'); });
  await new Promise((r) => self.listen(0, '127.0.0.1', r)); t.after(() => { self.close(); self.closeAllConnections(); });
  const a = await app(); t.after(a.close);
  const go = async (r, body = '') => (await a.call('/self', { headers: { 'x-fleet-request': encodeURIComponent(JSON.stringify({ token: 'secret', ...r })), 'content-length': body.length }, body })).body;
  const list = { method: 'GET', path: '/api/v1/devices?limit=100&offset=0' };
  assert.deepEqual(await go(list), { blocked: true }, 'no server allowed yet');
  assert.equal((await a.call('/self-origin', { body: { origin: 'file:///etc' } })).status, 500);
  await a.call('/self-origin', { body: { origin: `http://127.0.0.1:${self.address().port}` } });
  assert.deepEqual(await go(list), { status: 200, body: { ok: true } });
  assert.equal((await go({ method: 'PUT', path: '/api/v1/devices/d1/files/content?path=usb%2FA_9.2.0.bbf&replace=true' }, 'x'.repeat(300000))).status, 200); assert.equal(bytes, 300000);
  assert.equal((await go({ method: 'GET', path: '/api/v1/devices/moved' })).status, 302, 'redirect not followed');
  assert.ok(got.every((g) => g[2] === 'Bearer secret'));
  for (const r of [{ method: 'GET', path: '/api/v1/users' }, { method: 'DELETE', path: '/api/v1/devices/d1' }, { method: 'GET', path: '/api/v1/devices/../users' }, { method: 'GET', path: '@evil.example/api/v1/devices/d1' }, { method: 'POST', path: '/api/v1/devices/d1/commands', body: { verb: 'core.command.stop' } }]) { assert.equal(selfAllows(r), false, r.path); assert.deepEqual(await go(r), { blocked: true }); }
  assert.equal(got.length, 3);
  for (const url of ['https://evil.example/a.bbf', 'http://127.0.0.1/a.bbf', 'https://github.com/other/repo/releases/download/v1/a.bbf']) assert.equal((await a.call('/firmware', { body: { url } })).status, 403);
});

test('web app: finds Chrome or Edge on each system', () => {
  const only = (want) => (p) => p === want;
  for (const [os, env, path] of [['darwin', { HOME: '/Users/a' }, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'], ['win32', { PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)' }, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'], ['linux', {}, '/usr/bin/chromium']]) assert.equal(findBrowser(os, env, only(path)), path);
  assert.equal(findBrowser('linux', {}, () => false), null);
});

test('web app: the self-hosted requests this tool makes are the ones allowed', async () => {
  const { SelfHostedProvider } = await import('../src/providers/selfhosted.js');
  const seen = []; const p = new SelfHostedProvider(async (r) => { seen.push(r); return { status: 200, body: r.method === 'PUT' ? { path: 'usb/x.bbf' } : r.path.includes('?limit') ? { items: [], total: 0 } : { id: 'dev:1', connected: true } }; }, { releases: async () => [], file: async () => new ArrayBuffer(1) });
  const d = { id: 'dev:1', target: { name: 'COREONE_COREONE+GEN2_firmware_9.2.0.bbf', path: '/usb/COREONE_COREONE+GEN2_firmware_9.2.0.bbf' } };
  await p.list(); await p.status('dev:1'); await p.deliver(d); await p.flash(d);
  assert.equal(seen.length, 4); for (const r of seen) assert.ok(selfAllows(r), `${r.method} ${r.path}`);
  assert.match(await readFile(new URL('../webapp/browser.js', import.meta.url), 'utf8'), /remote-debugging-pipe/);
});

test('app: a second start finds the running copy, and nothing else', async (t) => {
  const { remember, forget, findRunning, pageAddress } = await import('../webapp/running.js');
  const { mkdtemp, stat, writeFile, rm } = await import('node:fs/promises');
  const home = await mkdtemp(join(tmpdir(), "fleet it's a test ")); t.after(() => rm(home, { recursive: true }));
  assert.equal(await findRunning(home), null, 'no file');
  const a = await app(); t.after(a.close);
  await remember({ port: a.port, key: KEY }, home);
  if (process.platform !== 'win32') assert.equal((await stat(join(home, 'running.json'))).mode & 0o777, 0o600);
  assert.equal(pageAddress(await findRunning(home)), `http://127.0.0.1:${a.port}/dashboard.html#key=${KEY}`);
  await forget({ key: 'another start' }, home); assert.ok(await findRunning(home), 'only its own file is removed');
  await forget({ key: KEY }, home); assert.equal(await findRunning(home), null);
  await remember({ port: a.port, key: 'z'.repeat(64) }, home); assert.equal(await findRunning(home), null, 'left over from an earlier start');
  const seen = [], other = http.createServer((q, r) => { seen.push(q.url + JSON.stringify(q.headers)); r.end('{"proof":"nope"}'); });
  await new Promise((r) => other.listen(0, '127.0.0.1', r)); t.after(() => { other.close(); other.closeAllConnections(); });
  await remember({ port: other.address().port, key: KEY }, home); assert.equal(await findRunning(home), null, 'a different program on that port');
  assert.ok(seen.length === 1 && !seen[0].includes(KEY), 'the key is not given to it');
  await writeFile(join(home, 'running.json'), 'broken{'); assert.equal(await findRunning(home), null);
});

test('app: quit needs the key, and the page opens in its own window when it can', async (t) => {
  let quits = 0; const a = await app({}, () => { quits++; }); t.after(a.close);
  assert.equal((await a.call('/quit', { headers: { 'x-fleet-key': 'x'.repeat(64) } })).status, 403);
  assert.equal((await a.call('/quit', { method: 'GET' })).status, 404);
  assert.equal((await a.call('/hello?n=short', { method: 'GET' })).status, 404);
  assert.equal((await a.call('/stopped.html', { method: 'GET' })).status, 200);
  assert.equal((await a.call('/quit')).status, 200); await new Promise((r) => setTimeout(r, 1200)); assert.equal(quits, 1);
  const u = 'http://127.0.0.1:1/#key=a', chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  assert.deepEqual(openCommand(u, { asApp: true, platform: 'darwin', browser: chrome }), ['open', ['-na', '/Applications/Google Chrome.app', '--args', `--app=${u}`]]);
  assert.deepEqual(openCommand(u, { asApp: true, platform: 'win32', browser: 'C:\\c.exe' }), ['C:\\c.exe', [`--app=${u}`]]);
  assert.deepEqual(openCommand(u, { asApp: false, platform: 'darwin', browser: chrome }), ['open', [u]]);
});

test('app: installs beside other files, replaces only its own app, and removes only what it made', { skip: process.platform !== 'darwin' }, async (t) => {
  const { installMac, uninstallMac } = await import('../webapp/install.js');
  const { mkdtemp, mkdir, readFile: read, readlink, rm, stat, writeFile } = await import('node:fs/promises');
  const { execFileSync } = await import('node:child_process');
  const base = await mkdtemp(join(tmpdir(), "fleet it's a \"test\" ")); t.after(() => rm(base, { recursive: true }));
  const where = { apps: join(base, 'Applications'), desktop: join(base, 'Desktop') }; await mkdir(where.desktop);
  const { app: made, icon } = await installMac(where);
  assert.equal(await readlink(icon), made);
  const inside = join(made, 'Contents/Resources');
  for (const f of ['app/webapp/server.js', 'app/dashboard.html', 'app/src/providers/cloud.js', 'app/webapp/stopped.html', 'node-path', 'applet.icns']) assert.ok(await stat(join(inside, f)), f);
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', made]);
  const sh = (...a) => execFileSync('/bin/sh', [join(inside, 'start.sh'), ...a], { env: { ...process.env, HOME: base } }).toString().trim();
  assert.equal(sh('alive', String(process.pid)), 'no', 'another program is not ours'); sh('stop', String(process.pid));
  await writeFile(join(inside, 'app/old'), 'x'); await installMac(where); await assert.rejects(stat(join(inside, 'app/old')), 'replaced');
  await rm(icon); await writeFile(icon, 'mine'); assert.equal((await installMac(where)).icon, null);
  await uninstallMac(where); await assert.rejects(stat(made)); assert.equal(await read(icon, 'utf8'), 'mine');
  await mkdir(join(made, 'Contents'), { recursive: true }); await writeFile(join(made, 'Contents/keep'), 'x');
  await assert.rejects(installMac(where), /different app/); await assert.rejects(uninstallMac(where), /different app/); assert.ok(await stat(join(made, 'Contents/keep')));
});

test('web app: requests that arrive together at a cold start share one browser', async () => {
  const w = new PrusaWindow({ browser: 'x', profile: 'x' }); let starts = 0;
  w.connect = async () => { starts++; await new Promise((r) => setTimeout(r, 20)); w.child = { exitCode: null, signalCode: null }; };
  w.ask = async () => ({ status: 200 });
  await Promise.all([1, 2, 3].map(() => w.request({ method: 'GET', path: '/app/login' }))); assert.equal(starts, 1);
  w.child.exitCode = 0; await w.request({ method: 'GET', path: '/app/login' }); assert.equal(starts, 2, 'a closed one is started again');
});
