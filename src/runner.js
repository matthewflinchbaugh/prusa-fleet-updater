import { classify } from './planner.js';
import { targetText } from './version.js';

export const LIMITS = { sendMs: 15 * 60e3, flashMs: 15 * 60e3, oldVersionMs: 3 * 60e3, activeEveryMs: 5e3, waitingEveryMs: 60e3 };
const ACTIVE = new Set(['sending', 'flashing', 'restarting']);
const PENDING = new Set(['queued', 'waiting']);
const BLOCKS_MODEL = new Set(['failed', 'attention']);

/**
 * Drives a run one tick at a time. Stages:
 * queued, waiting (printing), held (a person must act), sending, flashing, restarting,
 * updated, attention, failed, skipped.
 * State is saved before every flash, and a job past that point is only ever watched, never re-sent.
 */
export class Runner {
  constructor({ providers, save = async () => {}, onChange = () => {}, now = Date.now, limits = LIMITS }) {
    Object.assign(this, { providers, save, onChange, now, limits });
    this.jobs = []; this.running = false; this.notice = ''; this.busy = new Set();
  }

  /** printers: chosen rows; each needs `confirmed`, the checks a person ticked. */
  async start(printers) {
    for (const p of printers) {
      if (this.jobs.some((j) => j.key === `${p.provider}:${p.id}` && (ACTIVE.has(j.stage) || PENDING.has(j.stage)))) continue;
      this.jobs = this.jobs.filter((j) => j.key !== `${p.provider}:${p.id}`);
      this.jobs.push({
        key: `${p.provider}:${p.id}`, provider: p.provider, id: p.id, name: p.name, group: p.group, target: p.target,
        ownerOk: !!p.confirmed?.includes('owner'), bedOk: !!p.confirmed?.includes('bed'),
        stage: 'queued', note: '', changedAt: this.now(), sentAt: null, flashedAt: null, sawRestart: false, oldSince: null,
      });
    }
    this.running = true; this.notice = '';
    await this.commit();
  }

  async stop(notice = 'Stopped. Updates already installing are still being watched.') {
    this.running = false; this.notice = notice; await this.commit();
  }
  async resume() { this.running = true; this.notice = ''; await this.commit(); }

  /** After the page reopens: keep watching what was under way, start nothing until Resume. */
  restore(saved) {
    this.jobs = saved?.jobs ?? [];
    this.running = false;
    if (this.jobs.some((j) => PENDING.has(j.stage) || ACTIVE.has(j.stage))) this.notice = 'Restored after the page was closed. Press Resume to continue the queue.';
  }

  /** Forget everything that is not under way, so a new run starts clean. */
  async clear() {
    this.jobs = this.jobs.filter((j) => ACTIVE.has(j.stage)); this.running = false; this.notice = ''; await this.commit();
  }

  /** A person dealt with a held printer. */
  async release(key, { bedOk = false } = {}) {
    const j = this.jobs.find((x) => x.key === key && x.stage === 'held');
    if (j) { j.bedOk ||= bedOk; await this.set(j, 'queued', ''); }
  }

  get summary() {
    const n = (f) => this.jobs.filter((j) => f(j.stage)).length;
    return {
      total: this.jobs.length, updated: n((s) => s === 'updated'), failed: n((s) => BLOCKS_MODEL.has(s)),
      remaining: n((s) => PENDING.has(s) || ACTIVE.has(s) || s === 'held'), active: n((s) => ACTIVE.has(s)),
    };
  }

  async commit() { await this.save({ jobs: this.jobs }); this.onChange(this); }
  async set(j, stage, note) {
    if (j.stage === stage && j.note === note) return;
    if (j.stage !== stage) j.changedAt = this.now();
    j.stage = stage; j.note = note; await this.commit();
  }

  /** Every printer moves on its own, so a slow answer from one never holds up another. Safe to call again before it resolves. */
  async tick() {
    await Promise.all(this.jobs.map(async (j) => {
      const step = ACTIVE.has(j.stage) ? 'watch' : this.running && PENDING.has(j.stage) && !this.blocker(j) ? 'begin' : null;
      if (!step || this.busy.has(j.key) || !this.due(j)) return;
      this.busy.add(j.key);
      try { await this.guard(j, () => this[step](j)); } finally { this.busy.delete(j.key); }
    }));
  }

  /** Prusa's terms ask users not to inflate request counts, so a waiting printer is read once a minute. */
  due(j) {
    const every = j.stage === 'waiting' ? this.limits.waitingEveryMs : ACTIVE.has(j.stage) ? this.limits.activeEveryMs : 0;
    if (j.checkedAt != null && this.now() - j.checkedAt < every) return false;
    j.checkedAt = this.now(); return true;
  }

  /** A failed printer of the same model, which holds back any that have not started yet. */
  blocker(j) { return PENDING.has(j.stage) ? this.jobs.find((x) => x !== j && x.group === j.group && BLOCKS_MODEL.has(x.stage)) : undefined; }

  async guard(j, step) {
    try { await step(); }
    catch (e) {
      if (e.kind === 'setup' && j.stage === 'sending') await this.set(j, 'queued', '');
      if (e.kind === 'setup' || e.kind === 'auth' || e.kind === 'shape') return this.stop(`Run stopped: ${e.message}`);
      if (e.kind === 'refused' && !j.flashedAt) return this.set(j, 'failed', e.message);
      // Anything else is a passing network problem: say so, and look again next tick.
      if (j.flashedAt) await this.expire(j);
      if (j.stage === 'sending' && this.now() - j.sentAt > this.limits.sendMs) return this.set(j, 'failed', 'Sending the file took too long');
      return this.set(j, j.stage, `Cannot check right now: ${e.message}`);
    }
  }

  /** Look at the printer again. Returns it only if it may be flashed this instant. */
  async ready(j) {
    const p = await this.providers[j.provider].status(j.id, j.target);
    const c = classify(p);
    if (c.status === 'updated') { await this.set(j, 'updated', p.version); return null; }
    if (c.status === 'newer' || c.status === 'unsupported') { await this.set(j, 'skipped', c.reason); return null; }
    if (c.status === 'waiting') { j.bedOk = false; await this.set(j, 'waiting', c.reason); return null; }
    if (c.status !== 'eligible') { await this.set(j, 'held', c.reason); return null; }
    if (c.checks.includes('owner') && !j.ownerOk) { await this.set(j, 'held', "Someone else's printer: not confirmed"); return null; }
    if (c.checks.includes('bed') && !j.bedOk) { await this.set(j, 'held', 'Print finished. Confirm the bed is clear'); return null; }
    return p;
  }

  async begin(j) {
    const p = await this.ready(j);
    if (!p || !this.running) return;
    if (p.target.path) return this.flash(j, p);
    j.sentAt = this.now();
    if (p.target.queued && !p.target.aborted) return this.set(j, 'sending', 'Already on its way');
    await this.set(j, 'sending', 'Sending the file');
    // Uploads can take minutes, so the tick does not wait for them.
    this.providers[j.provider].deliver(p).then(async (r) => {
      if (r?.path) { j.target = { ...j.target, path: r.path }; await this.commit(); }
    }).catch((e) => this.guard(j, () => { throw e; }));
  }

  async watch(j) {
    if (j.stage === 'sending') {
      const p = await this.providers[j.provider].status(j.id, j.target);
      const t = p.target;
      if (t?.path) {
        if (!this.running) return this.set(j, 'queued', 'File is on the printer');
        const ok = await this.ready(j);
        if (ok && !this.running) return this.set(j, 'queued', 'File is on the printer');
        return ok ? this.flash(j, ok) : undefined;
      }
      if (t?.aborted) return this.set(j, 'failed', `File transfer failed: ${t.aborted}`);
      if (this.now() - j.sentAt > this.limits.sendMs) return this.set(j, 'failed', 'Sending the file took too long');
      return this.set(j, 'sending', t?.progress != null ? `Sending the file, ${Math.round(t.progress)}%` : 'Sending the file');
    }
    const p = await this.providers[j.provider].status(j.id, j.target);
    const online = p.state !== 'OFFLINE';
    if (online && classify(p).status === 'updated') return this.set(j, 'updated', p.version);
    if (!online) { j.sawRestart = true; j.oldSince = null; await this.set(j, 'restarting', 'Restarting to install'); }
    else if (j.sawRestart) {
      j.oldSince ??= this.now();
      if (this.now() - j.oldSince > this.limits.oldVersionMs) return this.set(j, 'attention', `Came back on ${p.version}, not ${targetText(j.target)}`);
    }
    return this.expire(j);
  }

  async expire(j) {
    if (this.now() - j.flashedAt > this.limits.flashMs) await this.set(j, 'attention', 'No confirmation after 15 minutes. Check the printer screen');
  }

  async flash(j, p) {
    j.target = { ...p.target }; j.flashedAt = this.now(); j.sawRestart = false; j.oldSince = null;
    await this.set(j, 'flashing', `Installing ${targetText(p.target)}`);
    try { await this.providers[j.provider].flash(p); }
    catch (e) {
      if (e.kind === 'setup') { j.flashedAt = null; await this.set(j, 'queued', ''); return this.stop(`Run stopped: ${e.message}`); }
      if (e.kind === 'refused') return this.set(j, 'failed', e.message);
      if (e.kind === 'auth') { await this.set(j, 'failed', e.message); return this.stop(`Run stopped: ${e.message}`); }
      // The command may have reached the printer, so watch it and never send it twice.
      await this.set(j, 'flashing', `No clear answer, watching the printer (${e.message})`);
    }
  }
}
