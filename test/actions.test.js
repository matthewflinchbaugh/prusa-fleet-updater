import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/relay-rules.js';
import { Actions, check } from '../src/actions.js';
import { CloudProvider } from '../src/providers/cloud.js';
import { FakeConnect } from './fake-connect.js';

async function rig(setup) {
  let t = 0;
  const fake = new FakeConnect({ now: () => t }); setup(fake);
  const cloud = new CloudProvider(async (r) => { assert.ok(relayAllows(r), `relay would block ${r.method} ${r.path}`); return fake.handle(r); });
  const list = await cloud.list(), queues = await cloud.queues();
  const by = (n) => list.find((p) => p.name === n), jobs = (n) => queues.get(by(n).id).jobs;
  const act = new Actions({ provider: cloud, now: () => t, wait: async (ms) => { t += ms; } });
  return { fake, cloud, by, jobs, act, at: () => t, raw: (n) => fake.printers.find((p) => p.name === n),
    may: (kind, n) => check(kind, by(n), jobs(n)), run: (kind, n) => act.command(kind, by(n), jobs(n)[0]?.id ?? null), note: (n) => act.notes.get(by(n).id).text };
}
const J = (id, over = {}) => ({ id, name: `job${id}`, ...over });

test('what each button accepts', async () => {
  const r = await rig((f) => {
    f.add('empty'); f.add('full', { jobs: [J(1)] }); f.add('ready', { state: 'READY' }); f.add('printing', { state: 'PRINTING', jobs: [J(2)] });
    f.add('nofile', { jobs: [J(3, { noFile: true }), J(9)] }); f.add('later', { jobs: [J(4, { later: true })] }); f.add('pla', { jobs: [J(5, { material: 'PLA' })] });
    f.add('done', { state: 'FINISHED' }); f.add('err', { state: 'ERROR' }); f.add('off', { state: 'OFFLINE', jobs: [J(6)] }); f.add('friend', { owner: 2 });
  });
  const ok = (kind) => r.fake.printers.map((p) => p.name).filter((n) => r.may(kind, n).ok);
  assert.deepEqual(ok('ready'), ['empty', 'done', 'friend']);
  assert.deepEqual(ok('next'), ['full', 'pla']);
  assert.deepEqual(ok('unready'), ['ready']);
  assert.match(r.may('ready', 'full').reason, /Start next/);
  assert.match(r.may('next', 'nofile').reason, /not on the printer/); assert.match(r.may('next', 'later').reason, /delayed/);
  assert.equal(r.may('next', 'full').checks.length, 1);
  assert.match(r.may('next', 'pla').checks.join(), /PETG filament is loaded, but the job needs PLA/);
  assert.match(r.may('ready', 'friend').checks.join(), /someone else/);
  assert.equal(check('ready', r.by('empty'), undefined).ok, false, 'unknown queue');
  assert.equal(check('ready', r.by('empty'), [], true).ok, false, 'busy');
});

test('ready, not ready and start next: sent once, confirmed by the printer', async () => {
  const r = await rig((f) => { f.add('A'); f.add('B', { state: 'READY' }); f.add('C', { jobs: [J(1), J(2)] }); f.add('D', { mode: 'unclear' }); });
  await Promise.all([r.run('ready', 'A'), r.run('unready', 'B'), r.run('next', 'C'), r.run('ready', 'D')]);
  assert.deepEqual(['A', 'B', 'C', 'D'].map(r.note), ['Set ready', 'Set not ready', 'Started job1', 'Set ready']);
  assert.deepEqual(r.raw('C').jobs.map((j) => j.id), [2]);
  assert.equal(r.fake.sent('POST').length, 4);
});

test('refused, ignored, or never starts', async () => {
  const r = await rig((f) => { f.add('A', { mode: 'refuse' }); f.add('B', { mode: 'ignores' }); f.add('C', { jobs: [J(1)], stuck: true }); });
  await r.run('ready', 'A'); await r.run('ready', 'B'); await r.run('next', 'C');
  assert.match(r.note('A'), /409 Printer refused/);
  assert.deepEqual([r.note('B'), r.note('C')], ['Not confirmed, check the printer', 'Not confirmed, check the printer']);
  assert.equal(r.fake.sent('POST').length, 3, 'never retried');
  assert.ok(r.at() >= 240e3 && r.at() < 260e3);
});

test('anything that changed after confirming is skipped', async () => {
  const r = await rig((f) => { f.add('state'); f.add('added'); f.add('order', { jobs: [J(1), J(2)] }); f.add('filled', { jobs: [J(3)] }); });
  r.raw('state').state = 'PRINTING'; r.raw('added').jobs = [J(7)]; r.raw('order').jobs.reverse(); r.raw('filled').jobs = [];
  await r.run('ready', 'state'); await r.run('ready', 'added'); await r.run('next', 'order'); await r.run('next', 'filled');
  for (const n of ['state', 'added', 'order', 'filled']) assert.match(r.note(n), /^Skipped/);
  assert.equal(r.fake.sent('POST').length, 0);
});

test('two clicks at once send one command', async () => {
  const r = await rig((f) => f.add('A'));
  await Promise.all([r.run('ready', 'A'), r.run('ready', 'A')]);
  assert.equal(r.fake.sent('POST').length, 1);
});

test('removing sends only the confirmed jobs, and leaves new and started ones', async () => {
  const r = await rig((f) => f.add('A', { jobs: [J(1), J(2), J(3)] }));
  r.raw('A').jobs.shift(); r.raw('A').jobs.push(J(4));
  await r.act.remove(r.by('A'), [1, 2, 3]);
  assert.deepEqual(r.fake.sent('DELETE').map((l) => l.body), [{ job_ids: [2, 3] }]);
  assert.deepEqual(r.raw('A').jobs.map((j) => j.id), [4]);
  assert.match(r.note('A'), /^Removed 2 from the queue\. 1 had already/);
  await r.act.remove(r.by('A'), [1, 2]);
  assert.match(r.note('A'), /^Nothing removed/); assert.equal(r.fake.sent('DELETE').length, 1);
  for (const bad of [[], undefined, [0], ['1']]) await assert.rejects(r.cloud.removeJobs(r.by('A').id, bad));
  assert.equal(r.fake.sent('DELETE').length, 1);
});

test('queues are read in full: long, far ahead, or left out of the overview', async () => {
  const r = await rig((f) => { f.pageSize = 100; f.add('long', { jobs: Array.from({ length: 230 }, (_, i) => J(i + 1)) }); f.add('far', { jobs: [J(500, { inHours: 60 })] }); f.add('hidden', { jobs: [J(600), J(601, { unlisted: true })] }); });
  assert.deepEqual([r.jobs('long').length, r.jobs('far').length, r.jobs('hidden').length], [230, 1, 2]);
  assert.equal((await r.cloud.jobs(r.by('long').id)).length, 230);
});

test('relay: only these exact commands', () => {
  const id = '00000000-0000-4000-8000-0000000000aa', q = `/app/printers/${id}/queue`, s = `/app/printers/${id}/commands/sync`;
  for (const body of [undefined, {}, { job_ids: [] }, { job_ids: 'all' }, { job_ids: [1.5] }, { job_ids: [null] }, { job_ids: [1], all: true }]) assert.equal(relayAllows({ method: 'DELETE', path: q, body }), false, JSON.stringify(body));
  for (const path of [`${q}?all=1`, `/app/printers/${id}`, `/app/printers/${id}/jobs`, '/app/queue']) assert.equal(relayAllows({ method: 'DELETE', path, body: { job_ids: [1] } }), false, path);
  for (const body of [{ command: 'START_PRINT', kwargs: {} }, { command: 'STOP_PRINT', kwargs: {} }, { command: 'RESET_PRINTER', kwargs: {} }, { command: 'SET_PRINTER_READY', kwargs: { path: 'x' } }, { command: 'SET_PRINTER_READY' }]) assert.equal(relayAllows({ method: 'POST', path: s, body }), false, JSON.stringify(body));
  assert.equal(relayAllows({ method: 'DELETE', path: q, body: { job_ids: [1, 2] } }), true);
});

test('real answer shape, read from Connect 2026-12-30', async () => {
  const real = { id: 41, sort_order: 0, remaining_copies: 1, planned_end: 1798678984, conditions: { printer_ready: { enabled: true, satisfied: false }, file_in_cache: { enabled: true, satisfied: true }, material_type: { enabled: false, satisfied: false, actual: 'PETG', expected: 'PLA' }, nozzle_diameter: { enabled: false, expected: 0.4 }, wait_until: { enabled: true, satisfied: true }, printer_not_locked: { enabled: true, satisfied: true } }, file: { display_name: 'Deer.bgcode', meta: { estimated_print_time: 2154, filament_type: 'PLA' } } };
  const cloud = new CloudProvider(async () => ({ status: 200, body: { pager: { limit: 100, offset: 0, total: 1 }, queues: [{ printer: { uuid: 'x' }, pager: { total: 1 }, planned_jobs: [real] }] } }));
  const { jobs } = (await cloud.queues()).get('x');
  const c = check('next', { provider: 'cloud', canUse: true, state: 'IDLE' }, jobs);
  assert.equal(c.ok, true);
  assert.deepEqual(c.checks, ['PETG filament is loaded, but the job needs PLA. Print anyway', 'the print sheet is in place, empty and clean'].reverse());
});
