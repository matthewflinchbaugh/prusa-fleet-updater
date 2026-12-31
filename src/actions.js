// Ready controls and queue removal. `check` is pure; `Actions` sends each request once and then only watches.
const CAN_READY = new Set(['IDLE', 'FINISHED', 'STOPPED']);
export const WAITING_FOR = {
  file_in_cache: 'the file is not on the printer yet', wait_until: 'it has a delayed start', printer_not_locked: 'the printer is locked',
  material_type: 'the filament does not match', material_length: 'there may not be enough filament', nozzle_diameter: 'the nozzle size does not match',
};
export const SHEET = 'the print sheet is in place, empty and clean';
export const stateText = (s) => (s ? s[0] + s.slice(1).toLowerCase() : 'Unknown');

/** Reasons Prusa itself would hold this job back, other than the printer not being ready. */
export function holds(job) {
  const out = Object.entries(job.conditions ?? {}).filter(([k, c]) => k !== 'printer_ready' && c?.enabled && c.satisfied === false).map(([k]) => WAITING_FOR[k] ?? k.replaceAll('_', ' '));
  if (job.rejected) out.push('the printer rejected it');
  return out;
}
/** Mismatches Prusa knows about but would not stop for. */
export function warnings(job) {
  const { material_type: m, nozzle_diameter: n } = job.conditions ?? {}, out = [];
  if (m && !m.enabled && m.satisfied === false) out.push(`${m.actual || 'unknown'} filament is loaded, but the job needs ${m.expected || job.material || 'another one'}`);
  if (n && !n.enabled && n.satisfied === false) out.push(`the nozzle does not match, the job needs ${n.expected} mm`);
  return out;
}

/**
 * May this be done to this printer now? kind: ready | next | unready.
 * jobs: its waiting jobs in order, or undefined when the queue is unknown. busy: in an update run or another action.
 */
export function check(kind, p, jobs, busy = false) {
  const no = (reason) => ({ ok: false, reason, checks: [] });
  if (busy) return no('Busy with an update or another command');
  if (p.provider !== 'cloud') return no('Only works for printers on Prusa cloud');
  if (!p.canUse) return no('Your account may not control this printer');
  const checks = p.otherOwner ? [`belongs to someone else (${p.org}), and they agreed`] : [];
  if (kind === 'unready') return p.state === 'READY' ? { ok: true, reason: '', checks } : no(`Not set ready (${stateText(p.state)})`);
  if (!CAN_READY.has(p.state)) return no(p.state === 'READY' ? 'Already ready' : `Printer is ${stateText(p.state).toLowerCase()}`);
  if (!jobs) return no('Its queue has not been read yet');
  if (kind === 'ready' && jobs.length) return no('Has a job waiting, so this would start it. Use Start next');
  if (kind === 'next') {
    if (!jobs.length) return no('Nothing in its queue');
    const why = holds(jobs[0]);
    if (why.length) return no(`${jobs[0].name} cannot start: ${why.join(', ')}`);
    for (const w of warnings(jobs[0])) checks.unshift(`${w}. Print anyway`);
  }
  checks.unshift(SHEET);
  return { ok: true, reason: '', checks };
}

export class Actions {
  /** provider: needs peek(id) -> {state, jobs}, setReady(id, on), removeJobs(id, ids). */
  constructor({ provider, onChange = () => {}, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)), limitMs = 120e3, everyMs = 5e3 }) {
    Object.assign(this, { provider, onChange, now, wait, limitMs, everyMs });
    this.notes = new Map(); this.busy = new Set();
  }
  say(p, tone, text) { this.notes.set(p.id, { tone, text, at: this.now() }); this.onChange(); }

  /** One thing at a time per printer. Never throws: the outcome is the printer's note. */
  async once(p, fn) {
    if (this.busy.has(p.id)) return;
    this.busy.add(p.id);
    try { await fn(); } catch (e) { this.say(p, 'bad', e.message); } finally { this.busy.delete(p.id); this.onChange(); }
  }

  /** Read until done(now) gives a result, or time runs out. Failed reads are tried again. */
  async until(done) {
    for (const end = this.now() + this.limitMs; this.now() < end;) {
      const r = await done().catch(() => null);
      if (r) return r;
      await this.wait(this.everyMs);
    }
    return null;
  }

  /** Send once. A clear "no" throws; an unclear answer may have gone through, so the caller goes on to watch. */
  async send(fn) { try { await fn(); } catch (e) { if (e.kind !== 'unclear') throw e; } }

  /** jobId: the first job the person saw and confirmed, or null when the queue was empty. */
  command(kind, p, jobId = null) {
    return this.once(p, async () => {
      this.say(p, 'go', 'Checking the printer');
      const now = await this.provider.peek(p.id), first = now.jobs[0]?.id ?? null;
      if (now.state !== p.state) return this.say(p, 'wait', `Skipped: it changed to ${stateText(now.state).toLowerCase()} after you confirmed`);
      if (kind !== 'unready' && first !== jobId) return this.say(p, 'wait', 'Skipped: its queue changed after you confirmed');
      const c = check(kind, { ...p, state: now.state }, now.jobs);
      if (!c.ok) return this.say(p, 'wait', `Skipped: ${c.reason}`);
      this.say(p, 'go', kind === 'unready' ? 'Setting not ready' : 'Setting ready');
      await this.send(() => this.provider.setReady(p.id, kind !== 'unready'));
      const result = await this.until(async () => {
        const { state } = await this.provider.peek(p.id);
        if (state === 'PRINTING') return kind === 'next' ? ['ok', `Started ${now.jobs[0].name}`] : ['wait', 'It is printing. A job started'];
        if (kind === 'ready' && state === 'READY') return ['ok', 'Set ready'];
        if (kind === 'unready' && CAN_READY.has(state)) return ['ok', 'Set not ready'];
        if (state === 'ERROR' || state === 'ATTENTION') return ['bad', 'Needs attention at the printer'];
        if (kind === 'next' && state === 'READY') this.say(p, 'go', 'Ready, waiting for the print to start');
        return null;
      });
      this.say(p, ...(result ?? ['bad', 'Not confirmed, check the printer']));
    });
  }

  /** Removes exactly these waiting jobs; any that started, or were already gone, are left alone. */
  remove(p, ids) {
    return this.once(p, async () => {
      this.say(p, 'go', 'Checking the queue');
      const listed = new Set((await this.provider.peek(p.id)).jobs.map((j) => j.id));
      const still = ids.filter((i) => listed.has(i)), gone = ids.length - still.length;
      const extra = gone ? `. ${gone} had already started or been removed` : '';
      if (!still.length) return this.say(p, 'wait', `Nothing removed${extra}`);
      this.say(p, 'go', `Removing ${still.length}`);
      await this.send(() => this.provider.removeJobs(p.id, still));
      const ok = await this.until(async () => { const left = (await this.provider.peek(p.id)).jobs.map((j) => j.id); return !still.some((i) => left.includes(i)); });
      this.say(p, ok ? 'ok' : 'bad', ok ? `Removed ${still.length} from the queue${extra}` : 'Not confirmed, check its queue');
    });
  }
}
