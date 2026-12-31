// A pretend Prusa cloud. Time comes from `now`, so tests can skip ahead.
const FW = {
  '8.1.0': { name: 'COREONEL_COREONEL+_firmware_9.2.0.bbf', hash: 'hashL' },
  '7.1.0': { name: 'COREONE_COREONE+GEN2_firmware_9.2.0.bbf', hash: 'hashC' },
  '1.4.0': { name: 'MK4_MK4S_MK3.9_MK3.9S_firmware_9.2.0.bbf', hash: 'hashM' },
};
const fakeJob = (p, j) => ({
  id: j.id, sort_order: p.jobs.indexOf(j), remaining_copies: j.copies ?? 1, planned_end: 1,
  conditions: { printer_ready: { enabled: true, satisfied: p.state === 'READY' }, file_in_cache: { enabled: true, satisfied: !j.noFile }, wait_until: { enabled: true, satisfied: !j.later }, printer_not_locked: { enabled: true, satisfied: true }, material_type: { enabled: false, satisfied: (j.material ?? 'PETG') === p.loaded, actual: p.loaded, expected: j.material ?? 'PETG' } },
  file: { display_name: j.name, meta: { estimated_print_time: 2154, filament_type: j.material ?? 'PETG' } },
});
export class FakeConnect {
  constructor({ now = Date.now, sendMs = 20e3, restartMs = 60e3 } = {}) { Object.assign(this, { now, sendMs, restartMs }); this.printers = []; this.log = []; this.signedIn = true; }
  /** mode: ok | refuse | unclear | abort | neverReturns | oldVersion */
  add(name, over = {}) {
    const n = this.printers.length + 1;
    const p = { uuid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, name, type: '7.1.0', model: 'Prusa CORE One', firmware: '8.0.2+17092', state: 'IDLE', team: 'Work', owner: 1, mode: 'ok', update: true, has: false, sentAt: null, flashedAt: null, jobs: [], loaded: 'PETG', ...over };
    this.printers.push(p); return p;
  }
  settle(p) {
    if (p.sentAt != null && p.mode !== 'abort' && this.now() - p.sentAt >= this.sendMs) { p.has = true; p.sentAt = null; }
    if (p.state === 'READY' && p.readyAt != null && this.now() - p.readyAt >= 5e3 && p.jobs[0] && !p.stuck && fakeJob(p, p.jobs[0]).conditions.file_in_cache.satisfied) { p.current = p.jobs.shift(); p.state = 'PRINTING'; }
    if (p.flashedAt == null) return;
    const t = this.now() - p.flashedAt;
    p.state = t < 5e3 ? 'BUSY' : 'OFFLINE';
    if (t >= this.restartMs && p.mode !== 'neverReturns') { p.state = 'IDLE'; p.flashedAt = null; if (p.mode !== 'oldVersion') p.firmware = '9.2.0+17496'; }
  }
  handle({ method, path, body }) {
    this.log.push({ method, path, body });
    if (!this.signedIn) return { status: 401, body: {} };
    if (path === '/app/login') return { status: 200, body: { user: { id: 1 } } };
    this.printers.forEach((p) => this.settle(p));
    const url = new URL(path, 'http://x');
    if (url.pathname === '/app/printers') return { status: 200, body: { printers: this.printers.map((p) => ({ uuid: p.uuid, name: p.name, firmware: p.firmware, connect_state: p.state })), pager: { total: this.printers.length } } };
    if (url.pathname === '/app/queue') {
      const day = url.searchParams.has('to') ? Infinity : 24;
      return { status: 200, body: { pager: { total: this.printers.length }, queues: this.printers.map((p) => { const l = p.jobs.filter((j) => (j.inHours ?? 0) < day && !j.unlisted); return { printer: { uuid: p.uuid }, planned_jobs: l.map((j) => fakeJob(p, j)), pager: { total: p.jobs.length }, ...(p.current ? { job_info: { display_name: p.current.name, progress: 40, time_remaining: 3600 } } : {}) }; }) } };
    }
    const [, uuid, rest = ''] = /^\/app\/printers\/([^/]+)\/?(.*)$/.exec(url.pathname) ?? [];
    const p = this.printers.find((x) => x.uuid === uuid);
    if (!p) return { status: 404, body: {} };
    const fw = FW[p.type];
    if (rest === '') return { status: 200, body: { uuid, name: p.name, team_name: p.team, printer_type_name: p.model, fw_printer_type: p.type, firmware: p.firmware, connect_state: p.state, decision_maker: 'firmware', allowed_functionalities: p.update ? ['fw_update'] : [], rights_u: true, owner: { id: p.owner } } };
    if (rest === 'storages') return { status: 200, body: { storages: p.noUsb ? [] : [{ type: 'USB', mountpoint: '/usb', read_only: false }] } };
    if (rest === 'firmware') {
      const sending = p.sentAt != null;
      return { status: 200, body: { hash: fw.hash, team_id: 0, name: fw.name, printer_type: p.type, path: p.has ? '/usb/FIRMWA~1.BBF' : undefined, meta: { version: '9.2.0', build_no: 17496, release: 'stable' }, transferring: sending && p.mode !== 'abort' ? { progress: ((this.now() - p.sentAt) / this.sendMs) * 100 } : undefined, planned: sending && p.mode === 'abort' ? { id: 1, abort_reason: 'NO_STORAGE_SPACE' } : undefined } };
    }
    if (rest === 'queue' && method === 'GET') { const o = Number(url.searchParams.get('offset')), size = Math.min(this.pageSize ?? 100, Number(url.searchParams.get('limit'))); return { status: 200, body: { planned_jobs: p.jobs.slice(o, o + size).map((j) => fakeJob(p, j)), pager: { total: p.jobs.length } } }; }
    if (rest === 'queue' && method === 'DELETE') { if (!body?.job_ids?.length) p.jobs = []; else p.jobs = p.jobs.filter((j) => !body.job_ids.includes(j.id)); return { status: 204, body: null }; }
    if (method === 'POST' && rest === 'commands/sync' && /PRINTER_READY$/.test(body.command)) {
      const on = body.command === 'SET_PRINTER_READY';
      if (p.mode === 'refuse' || !(on ? ['IDLE', 'FINISHED', 'STOPPED', 'READY'] : ['READY']).includes(p.state)) return { status: 409, body: { message: 'Printer refused' } };
      if (p.mode !== 'ignores') { p.state = on ? 'READY' : 'IDLE'; p.readyAt = on ? this.now() : null; }
      return p.mode === 'unclear' ? { status: 504, body: {} } : { status: 200, body: {} };
    }
    if (method === 'POST' && rest === 'download-queue') { p.sentAt = this.now(); return { status: 201, body: {} }; }
    if (method === 'POST' && rest === 'commands/sync') {
      if (p.mode === 'refuse') return { status: 409, body: { message: 'Printer refused' } };
      if (!['IDLE', 'READY', 'STOPPED', 'FINISHED'].includes(p.state)) return { status: 409, body: { message: 'Wrong state' } };
      p.flashedAt = this.now();
      return p.mode === 'unclear' ? { status: 504, body: {} } : { status: 200, body: {} };
    }
    return { status: 404, body: {} };
  }
  sent(method) { return this.log.filter((l) => l.method === method); }
  flashes(name) { return this.log.filter((l) => l.body?.command === 'FLASH' && (!name || l.path.includes(this.printers.find((p) => p.name === name).uuid))); }
}
