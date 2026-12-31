import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions } from '../src/version.js';
import { classify } from '../src/planner.js';
import { Runner } from '../src/runner.js';
import { CloudProvider } from '../src/providers/cloud.js';
import { SelfHostedProvider, pickFirmware } from '../src/providers/selfhosted.js';
import { FakeConnect } from './fake-connect.js';
import '../src/relay-rules.js';
import '../src/lock.js';

test('versions', () => {
  const older = [['8.0.2+17092', '9.2.0+17496'], ['8.0.3-BETA+17094', '8.0.3'], ['9.2.0+17496', '9.2.1-ALPHA+17502'], ['9.2.1-alpha', '9.2.1-beta'], ['6.4.0-RC1', '6.4.0-RC2'], ['3.14.1-8237', '3.14.1-8300'], ['9.2.0', '10.0.0']];
  for (const [a, b] of older) { assert.ok(compareVersions(a, b) < 0, `${a} < ${b}`); assert.ok(compareVersions(b, a) > 0); }
  assert.equal(compareVersions('9.2.0+17496', '9.2.0'), 0);
  assert.equal(compareVersions('', '9.2.0'), null);
});

const target = { version: '9.2.0', build: 17496, release: 'stable' };
const printer = (o) => ({ canUpdate: true, canUse: true, version: '8.0.2+17092', state: 'IDLE', target, ...o });
test('planner', () => {
  const s = (o) => classify(printer(o)).status;
  for (const st of ['IDLE', 'READY', 'STOPPED', 'FINISHED']) assert.equal(s({ state: st }), 'eligible');
  for (const st of ['PRINTING', 'PAUSED', 'BUSY']) assert.equal(s({ state: st }), 'waiting');
  for (const st of ['ERROR', 'ATTENTION', 'SOMETHING_NEW']) assert.equal(s({ state: st }), 'hold');
  assert.equal(s({ version: '9.2.1-ALPHA+17502' }), 'newer');
  assert.equal(s({ version: '9.2.0+17496' }), 'updated');
  assert.equal(s({ target: { ...target, release: 'prerelease' } }), 'hold');
  assert.equal(s({ target: { ...target, typeMismatch: true } }), 'hold');
  assert.equal(s({ target: null }), 'hold');
  assert.equal(s({ canUse: false }), 'hold');
  assert.equal(s({ canUpdate: false }), 'unsupported');
  assert.deepEqual(classify(printer({ state: 'FINISHED', otherOwner: true })).checks, ['owner', 'bed']);
});

async function rig(setup, opts = {}) {
  const clock = { t: 0 };
  const fake = new FakeConnect({ now: () => clock.t });
  setup(fake);
  const cloud = new CloudProvider(async (r) => { assert.ok(relayAllows(r), `relay would block ${r.method} ${r.path}`); return fake.handle(r); });
  let saved;
  const make = () => new Runner({ providers: { cloud }, now: () => clock.t, save: async (s) => { saved = structuredClone(s); } });
  const runner = make();
  const list = await cloud.list();
  await runner.start(list.map((p) => ({ ...p, confirmed: opts.confirmed ?? [] })));
  let peak = 0;
  const run = async (ms, r = runner) => { for (const end = clock.t + ms; clock.t < end; clock.t += 5e3) { await r.tick(); await new Promise(setImmediate); peak = Math.max(peak, r.summary.active); } };
  const stage = (n, r = runner) => r.jobs.find((j) => j.name === n).stage;
  return { fake, runner, run, stage, make, saved: () => saved, peak: () => peak, clock };
}
const MIN = 60e3;

test('whole fleet: all start at once, each updated once', async () => {
  const r = await rig((f) => { for (let i = 0; i < 6; i++) f.add(`C${i}`); f.add('L', { type: '8.1.0' }); });
  await r.run(5e3);
  assert.equal(r.runner.summary.active, 7, 'nothing waits its turn');
  await r.run(10 * MIN);
  assert.equal(r.runner.summary.updated, 7);
  assert.equal(r.peak(), 7);
  assert.equal(r.fake.flashes().length, 7);
  assert.ok(r.fake.flashes().every((f) => f.body.kwargs.path === '/usb/FIRMWA~1.BBF'));
});

test('a failure holds back only printers of that model that have not started', async () => {
  const r = await rig((f) => { f.add('A', { mode: 'refuse' }); f.add('B'); f.add('P', { state: 'PRINTING' }); f.add('L', { type: '8.1.0' }); });
  await r.run(10 * MIN);
  assert.deepEqual(['A', 'B', 'P', 'L'].map((n) => r.stage(n)), ['failed', 'updated', 'waiting', 'updated']);
  assert.equal(r.runner.blocker(r.runner.jobs[2]).name, 'A');
  assert.equal(r.fake.flashes('P').length, 0);
});

test('a slow answer from one printer holds up nobody, and overlapping ticks never flash twice', async () => {
  const r = await rig((f) => { f.add('A', { has: true }); f.add('B', { has: true }); });
  const cloud = r.runner.providers.cloud, flash = cloud.flash.bind(cloud); let release;
  cloud.flash = async (p) => { if (p.name === 'A') await new Promise((ok) => { release = ok; }); return flash(p); };
  for (let i = 0; i < 60; i++) { r.runner.tick(); for (let k = 0; k < 6; k++) await new Promise(setImmediate); r.clock.t += 5e3; }
  assert.equal(r.stage('B'), 'updated'); assert.equal(r.stage('A'), 'flashing');
  release(); await new Promise(setImmediate);
  assert.equal(r.fake.flashes('A').length, 1); assert.equal(r.fake.flashes('B').length, 1);
});

test('pressing Stop while a printer is being checked sends nothing', async () => {
  const r = await rig((f) => f.add('A', { has: true }));
  const cloud = r.runner.providers.cloud, status = cloud.status.bind(cloud);
  cloud.status = async (...a) => { const p = await status(...a); await r.runner.stop(); return p; };
  await r.runner.tick();
  assert.equal(r.stage('A'), 'queued'); assert.equal(r.fake.flashes().length, 0);
});

test('failed transfer, missing USB', async () => {
  const r = await rig((f) => { f.add('A', { mode: 'abort' }); f.add('L', { type: '8.1.0', noUsb: true }); });
  await r.run(2 * MIN);
  assert.deepEqual([r.stage('A'), r.stage('L')], ['failed', 'failed']);
  assert.equal(r.fake.flashes().length, 0);
});

test('never returns, or returns on the old version: needs attention, flashed once', async () => {
  const r = await rig((f) => { f.add('A', { mode: 'neverReturns' }); f.add('L', { type: '8.1.0', mode: 'oldVersion' }); });
  await r.run(20 * MIN);
  assert.deepEqual([r.stage('A'), r.stage('L')], ['attention', 'attention']);
  assert.equal(r.fake.flashes().length, 2);
});

test('unclear answer is watched, never sent twice', async () => {
  const r = await rig((f) => f.add('A', { mode: 'unclear' }));
  await r.run(5 * MIN);
  assert.equal(r.stage('A'), 'updated');
  assert.equal(r.fake.flashes().length, 1);
});

test('printing printer waits, then needs a clear bed', async () => {
  const r = await rig((f) => f.add('A', { state: 'PRINTING' }), { confirmed: ['bed'] });
  await r.run(MIN); assert.equal(r.stage('A'), 'waiting');
  r.fake.printers[0].state = 'FINISHED';
  await r.run(MIN); assert.equal(r.stage('A'), 'held');
  assert.equal(r.fake.flashes().length, 0);
  await r.runner.release(r.runner.jobs[0].key, { bedOk: true });
  await r.run(5 * MIN); assert.equal(r.stage('A'), 'updated');
});

test('a print that starts while the file is sending is not interrupted', async () => {
  const r = await rig((f) => f.add('A'));
  await r.run(10e3); assert.equal(r.stage('A'), 'sending');
  r.fake.printers[0].state = 'PRINTING';
  await r.run(2 * MIN); assert.equal(r.stage('A'), 'waiting');
  assert.equal(r.fake.flashes().length, 0);
});

test("someone else's printer needs its own confirmation", async () => {
  const r = await rig((f) => f.add('Friend', { owner: 2 }));
  await r.run(2 * MIN); assert.equal(r.stage('Friend'), 'held'); assert.equal(r.fake.flashes().length, 0);
  const ok = await rig((f) => f.add('Friend', { owner: 2 }), { confirmed: ['owner'] });
  await ok.run(5 * MIN); assert.equal(ok.stage('Friend'), 'updated');
});

test('a waiting printer is read about once a minute', async () => {
  const r = await rig((f) => f.add('A', { state: 'PRINTING' }));
  const before = r.fake.log.length; await r.run(60 * MIN);
  assert.ok(r.fake.log.length - before <= 125, `${r.fake.log.length - before} requests in an hour`);
});

test('live view: one request gives every version and state', async () => {
  const r = await rig((f) => { f.add('A', { state: 'PRINTING' }); f.add('B', { firmware: '9.2.0+17496' }); });
  const before = r.fake.log.length, now = await r.runner.providers.cloud.live();
  assert.equal(r.fake.log.length - before, 1);
  assert.deepEqual([...now.values()], [{ version: '8.0.2+17092', state: 'PRINTING' }, { version: '9.2.0+17496', state: 'IDLE' }]);
});

test('stop prevents new flashes but keeps watching', async () => {
  const r = await rig((f) => { f.add('A', { has: true }); f.add('L', { type: '8.1.0' }); });
  await r.run(5e3);
  assert.deepEqual([r.stage('A'), r.stage('L')], ['flashing', 'sending']);
  await r.runner.stop();
  await r.run(5 * MIN);
  assert.deepEqual([r.stage('A'), r.stage('L')], ['updated', 'queued']);
  assert.equal(r.fake.flashes().length, 1);
});

test('page closed mid-flash: restored, watched, not re-sent, queue waits for Resume', async () => {
  const r = await rig((f) => { f.add('A', { has: true }); f.add('B'); });
  await r.run(5e3); assert.equal(r.stage('A'), 'flashing');
  const again = r.make(); again.restore(r.saved());
  await r.run(5 * MIN, again);
  assert.deepEqual([r.stage('A', again), r.stage('B', again)], ['updated', 'queued']);
  await again.resume(); await r.run(5 * MIN, again);
  assert.equal(r.stage('B', again), 'updated');
  assert.equal(r.fake.flashes().length, 2);
});

test('signed out or strange answers stop the run', async () => {
  const r = await rig((f) => f.add('A'));
  r.fake.signedIn = false; await r.run(10e3);
  assert.equal(r.runner.running, false); assert.match(r.runner.notice, /Sign in/);
  const s = await rig((f) => f.add('A'));
  s.fake.handle = () => ({ status: 200, body: { hello: 1 } }); await s.run(10e3);
  assert.equal(s.runner.running, false);
});

test('no path, no flash', async () => {
  const sent = []; const send = async (r) => { sent.push(r); return { status: 200, body: { ok: true } }; };
  for (const P of [new CloudProvider(send), new SelfHostedProvider(send, {})])
    for (const path of [undefined, null, '', '/usb/', '/usb', '/usb/a/b.bbf']) await assert.rejects(P.flash({ id: 'x', target: { path } }));
  assert.equal(sent.length, 0);
});

test('relay blocks everything else', () => {
  const id = '00000000-0000-4000-8000-0000000000aa';
  const no = [
    { method: 'POST', path: `/app/printers/${id}/commands/sync`, body: { command: 'FLASH', kwargs: {} } },
    { method: 'POST', path: `/app/printers/${id}/commands/sync`, body: { command: 'START_PRINT', kwargs: { path: '/usb/a.bbf' } } },
    { method: 'POST', path: `/app/printers/${id}/commands`, body: { command: 'FLASH', kwargs: { path: '/usb/a.bbf' } } },
    { method: 'DELETE', path: `/app/printers/${id}` }, { method: 'GET', path: '/app/users/teams' }, { method: 'GET', path: `/app/printers/${id}/../../login` },
    { method: 'GET', path: 'https://evil.example/app/login' },
  ];
  for (const r of no) assert.equal(relayAllows(r), false, JSON.stringify(r));
});

const releases = [
  { tag_name: 'v9.2.1-alpha', prerelease: true, assets: [{ name: 'XL_XL+_firmware_9.2.1_alpha.bbf' }] },
  { tag_name: 'v8.0.3', assets: [{ name: 'COREONE_COREONE+GEN2_firmware_8.0.3.bbf', browser_download_url: 'u8' }] },
  { tag_name: 'v9.2.0', assets: [{ name: 'COREONE_COREONE+GEN2_INDX_firmware_9.2.0.bbf' }, { name: 'COREONE_COREONE+GEN2_firmware_9.2.0.bbf', browser_download_url: 'u9' }, { name: 'MINI_english-czech_firmware_9.2.0.bbf' }] },
];
test('self-hosted: file choice', () => {
  assert.equal(pickFirmware(releases, 'CoreOne').url, 'u9');
  for (const m of ['CoreOne_INDX', 'MINI', 'XL', 'Unknown']) assert.equal(pickFirmware(releases, m), null, m);
});

test('self-hosted: full update through the documented API', async () => {
  let t = 0, flashedAt = null; const calls = [];
  const dev = { id: 'd1', kind: 'printer', name: 'Local', model: 'CoreOne', firmware: '8.0.2-17092', connected: true, state: { '/state': 'IDLE' }, verbs: ['core.command.flash'] };
  const send = async (r) => {
    calls.push(r);
    if (flashedAt != null) { dev.connected = t - flashedAt > 60e3; if (dev.connected) dev.firmware = '9.2.0-17496'; }
    if (r.method === 'PUT') return { status: 200, body: { path: 'usb/COREONE_COREONE+GEN2_firmware_9.2.0.bbf' } };
    if (r.method === 'POST') { flashedAt = t; return { status: 200, body: { ok: true } }; }
    return { status: 200, body: r.path.startsWith('/api/v1/devices?') ? { items: [dev], total: 1 } : dev };
  };
  const self = new SelfHostedProvider(send, { releases: async () => releases, file: async () => new ArrayBuffer(4) });
  const run = new Runner({ providers: { self }, now: () => t });
  await run.start(await self.list());
  for (; t < 5 * MIN; t += 5e3) { await run.tick(); await new Promise(setImmediate); }
  assert.equal(run.jobs[0].stage, 'updated');
  const post = calls.filter((c) => c.method === 'POST');
  assert.equal(post.length, 1);
  assert.deepEqual(post[0].body, { verb: 'core.command.flash', args: { path: '/usb/COREONE_COREONE+GEN2_firmware_9.2.0.bbf' } });
});

test('content script sends commands only to unlocked printers', async () => {
  let listener; const sent = [];
  globalThis.chrome = { runtime: { id: 'x', onMessage: { addListener: (f) => { listener = f; } } } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (path, o) => { sent.push([o.method, path]); return { status: 200, json: async () => ({}) }; };
  try {
    globalThis.localStorage ??= { getItem: () => null };
    await import('../src/page-request.js'); await import('../content.js');
    const first = '00000000-0000-4000-8000-0000000000bb', other = '00000000-0000-4000-8000-0000000000aa';
    const ask = (id) => new Promise((r) => listener({ type: 'relay', request: { method: 'POST', path: `/app/printers/${id}/commands/sync`, body: { command: 'FLASH', kwargs: { path: '/usb/A.BBF' } } } }, { id: 'x' }, r));
    globalThis.UPDATES_FOR = [first];
    assert.equal((await ask(other)).blocked, true);
    assert.equal((await ask(first)).status, 200);
    globalThis.UPDATES_FOR = [];
    assert.equal((await ask(first)).blocked, true);
    assert.equal(sent.length, 1);
  } finally { globalThis.fetch = realFetch; delete globalThis.chrome; }
});

test('self-hosted: server address', async () => {
  const { serverOrigin } = await import('../src/transport.js');
  for (const [text, want] of [['http://192.168.1.50:8080', 'http://192.168.1.50:8080'], [' https://connect.example.org/ ', 'https://connect.example.org'], ['192.168.1.50', null], ['', null], ['ftp://x', null], ['http://a:b@x', null], ['http://x/api', null], ['javascript:alert(1)', null]]) assert.equal(serverOrigin(text), want, text);
});
