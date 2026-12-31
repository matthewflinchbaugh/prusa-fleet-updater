// The dashboard, the Prusa tab's script and a fake Connect, wired together through a fake chrome API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { FakeConnect } from './fake-connect.js';

const read = (f) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
const scripts = (await Promise.all(['src/lock.js', 'src/relay-rules.js', 'src/page-request.js', 'content.js'].map(read))).join('\n');
const OLD_LOCK = "\nglobalThis.UPDATES_FOR = ['00000000-0000-4000-8000-0000000000bb'];";
let fake, tabs, clock, opens;
globalThis.TAB_WAIT_MS = 1;

/** mode: "current", "old" (still on an older lock) or "orphan" (extension reloaded, tab not) */
function addTab(mode) {
  const t = { id: tabs.length + 1, mode, listener: null };
  const box = vm.createContext({ AbortSignal, URL, localStorage: { getItem: (k) => (k === 'auth.access_token' ? 'page-token' : null) }, chrome: { runtime: { id: 'x', onMessage: { addListener: (f) => { t.listener = f; } } } },
    fetch: async (path, o) => { if (o.headers.authorization !== 'Bearer page-token') return { status: 401, json: async () => ({}) }; const r = fake.handle({ method: o.method, path, body: o.body && JSON.parse(o.body) }); return { status: r.status, json: async () => r.body }; } });
  vm.runInContext(scripts, box);
  if (mode === 'old') vm.runInContext(OLD_LOCK, box);
  tabs.push(t); return t;
}
globalThis.chrome = {
  runtime: { id: 'x' },
  tabs: {
    query: async () => tabs.map(({ id }) => ({ id })),
    create: async () => ({ id: addTab(opens).id }),
    sendMessage: (id, msg) => new Promise((ok, no) => {
      const t = tabs.find((x) => x.id === id);
      if (t.mode === 'orphan') return no(new Error('Receiving end does not exist'));
      const keep = t.listener(msg, { id: 'x' }, (r) => ok(r && structuredClone(JSON.parse(JSON.stringify(r)))));
      if (!keep) setImmediate(() => ok(undefined));
    }),
  },
};
vm.runInThisContext(await read('src/lock.js'));
const { cloudSend } = await import('../src/transport.js');
const { CloudProvider } = await import('../src/providers/cloud.js');
const { Runner } = await import('../src/runner.js');

async function go(modes, newTabs = 'current') {
  opens = newTabs;
  clock = 0; tabs = []; fake = new FakeConnect({ now: () => clock });
  fake.add('L1', { type: '8.1.0', has: true }); fake.add('L2', { type: '8.1.0' });
  modes.forEach(addTab);
  const runner = new Runner({ providers: { cloud: new CloudProvider(cloudSend) }, now: () => clock });
  let error;
  try {
    await runner.start(await runner.providers.cloud.list());
    for (; clock < 10 * 60e3; clock += 5e3) { await runner.tick(); for (let i = 0; i < 4; i++) await new Promise(setImmediate); }
  } catch (e) { error = e; }
  return { runner, error, stages: runner.jobs.map((j) => `${j.name} ${j.stage}${runner.blocker(j) ? ' (paused)' : ''}: ${j.note}`) };
}

test('current tab: both printers update', async () => { const r = await go(['current']); assert.equal(r.runner.summary.updated, 2, r.stages.join('; ')); });
test('old script in the Prusa tab: no printer is marked failed or paused, and it says what to do', async () => {
  const r = await go(['old'], 'old');
  assert.equal(fake.flashes().length, 0);
  assert.ok(!r.stages.some((s) => /failed|paused/.test(s)), r.stages.join('; '));
  assert.match(r.error?.message ?? r.runner.notice, /Restart/);
});
test('an old tab alone: a fresh tab is opened and used', async () => { const r = await go(['old']); assert.equal(r.runner.summary.updated, 2, r.stages.join('; ')); });
test('an old tab beside a current one is skipped', async () => { const r = await go(['old', 'current']); assert.equal(r.runner.summary.updated, 2, r.stages.join('; ')); });
test('an orphaned tab is skipped and a fresh one is opened', async () => { const r = await go(['orphan']); assert.equal(r.runner.summary.updated, 2, r.error?.message ?? r.stages.join('; ')); });
test('the tab goes stale mid-run: the run stops, the printer goes back to the queue, nothing is sent', async () => {
  clock = 0; opens = 'old'; tabs = []; fake = new FakeConnect({ now: () => clock }); fake.add('L1', { type: '8.1.0', has: true }); addTab('current');
  const cloud = new CloudProvider(cloudSend); const list = await cloud.list();
  const flash = cloud.flash.bind(cloud); cloud.flash = (p) => { tabs[0].mode = 'orphan'; return flash(p); };
  const runner = new Runner({ providers: { cloud }, now: () => clock }); await runner.start(list); await runner.tick();
  assert.equal(runner.jobs[0].stage, 'queued'); assert.equal(runner.jobs[0].flashedAt, null); assert.equal(runner.running, false); assert.equal(fake.flashes().length, 0);
});
