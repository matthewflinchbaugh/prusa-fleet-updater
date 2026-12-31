// Prusa's hosted Connect. These endpoints are NOT a documented API: they are what the site itself
// calls (read 2026-12-30). Everything that depends on them stays in this file.
import { ProviderError, checkResponse, mapLimit, need } from '../errors.js';

const inOrder = (jobs) => jobs.map((j) => {
  need(Number.isInteger(j?.id), 'queued job');
  return {
    id: j.id, order: j.sort_order ?? 0, name: j.file?.display_name || j.file?.name || `Job ${j.id}`, copies: j.remaining_copies ?? 1,
    seconds: j.file?.meta?.estimated_print_time ?? null, material: j.file?.meta?.filament_type ?? '', conditions: j.conditions ?? {}, rejected: !!j.rejected,
  };
}).sort((a, b) => a.order - b.order);

export class CloudProvider {
  /** @param send async ({method, path, body}) => ({status, body}) */
  constructor(send) { this.key = 'cloud'; this.label = 'Prusa cloud'; this.send = send; this.me = null; }

  async get(path, what) { return checkResponse(await this.send({ method: 'GET', path }), what); }

  async list() {
    const login = await this.get('/app/login', 'Sign-in check');
    need(login?.user?.id != null, 'no signed-in user');
    this.me = login.user.id;
    return mapLimit(await this.rows(), 6, (r) => this.status(r.uuid));
  }

  async rows() {
    const rows = [];
    for (let offset = 0; ; offset += 100) {
      const page = await this.get(`/app/printers?limit=100&offset=${offset}`, 'Printer list');
      need(Array.isArray(page?.printers) && Number.isInteger(page?.pager?.total), 'printer list');
      rows.push(...page.printers);
      if (!page.printers.length || rows.length >= page.pager.total) break;
    }
    return rows;
  }

  /** Version and state of every printer from the list alone, so it is one request instead of about eighty. */
  async live() {
    return new Map((await this.rows()).filter((r) => r.uuid && typeof r.connect_state === 'string').map((r) => [r.uuid, { version: r.firmware ?? '', state: r.connect_state }]));
  }

  /** Every printer's waiting jobs. Prusa shows only the next 24 hours unless asked, so this asks for a year. */
  async queues() {
    const from = Math.floor(Date.now() / 1000), out = new Map();
    for (let offset = 0, total = 1; offset < total; offset += 100) {
      const page = await this.get(`/app/queue?limit=100&offset=${offset}&from=${from}&to=${from + 365 * 86400}`, 'Queue list');
      need(Array.isArray(page?.queues) && Number.isInteger(page?.pager?.total), 'queue list');
      total = page.pager.total;
      for (const q of page.queues) {
        need(q.printer?.uuid && Array.isArray(q.planned_jobs), 'printer queue');
        // Jobs without a planned time may be missing from this view, so read those queues directly.
        const partial = q.pager?.total > q.planned_jobs.length || q.planned_jobs.some((j) => !j.planned_end);
        out.set(q.printer.uuid, {
          current: q.job_info ? { name: q.job_info.display_name ?? '', progress: q.job_info.progress ?? null, left: q.job_info.time_remaining ?? null } : null,
          jobs: partial ? await this.jobs(q.printer.uuid) : inOrder(q.planned_jobs),
        });
      }
    }
    return out;
  }

  /** One printer's whole queue, in order. */
  async jobs(id) {
    const all = [];
    for (;;) {
      const page = await this.get(`/app/printers/${id}/queue?limit=100&offset=${all.length}`, 'Queue');
      need(Array.isArray(page?.planned_jobs) && Number.isInteger(page?.pager?.total), 'queue');
      all.push(...page.planned_jobs);
      if (!page.planned_jobs.length || all.length >= page.pager.total) return inOrder(all);
    }
  }

  /** State and queue right now, for a last look before a command. */
  async peek(id) {
    const [d, jobs] = await Promise.all([this.get(`/app/printers/${id}`, 'Printer'), this.jobs(id)]);
    need(typeof d?.connect_state === 'string', 'printer details');
    return { state: d.connect_state, jobs };
  }

  async setReady(id, on) {
    checkResponse(await this.send({ method: 'POST', path: `/app/printers/${id}/commands/sync`, body: { command: on ? 'SET_PRINTER_READY' : 'CANCEL_PRINTER_READY', kwargs: {} } }), on ? 'Set ready' : 'Set not ready');
  }

  async removeJobs(id, ids) {
    if (!Array.isArray(ids) || !ids.length || !ids.every((i) => Number.isInteger(i) && i > 0)) throw new ProviderError('refused', 'No job numbers, nothing sent');
    checkResponse(await this.send({ method: 'DELETE', path: `/app/printers/${id}/queue`, body: { job_ids: ids } }), 'Removing from the queue');
  }

  async status(id, pinned) {
    const d = await this.get(`/app/printers/${id}`, 'Printer');
    need(d?.uuid && typeof d.connect_state === 'string', 'printer details');
    const canUpdate = !!d.allowed_functionalities?.includes('fw_update') && d.decision_maker === 'firmware';
    const p = {
      provider: this.key, id: d.uuid, name: d.name, org: d.team_name ?? '',
      model: d.printer_type_name ?? d.printer_model ?? '', group: `cloud:${d.fw_printer_type ?? d.printer_type}`,
      version: d.firmware ?? '', state: d.connect_state, canUpdate, canUse: d.rights_u === true,
      otherOwner: d.owner?.id != null && this.me != null && d.owner.id !== this.me, target: null,
    };
    if (canUpdate) Object.assign(p, await this.target(id, d.fw_printer_type, pinned));
    return p;
  }

  /** The file Prusa picks for this printer. `pinned` keeps a running job on the file it started with. */
  async target(id, fwType, pinned) {
    const query = pinned ? `?hash=${encodeURIComponent(pinned.hash)}&team_id=${pinned.teamId}` : '';
    let f;
    try { f = await this.get(`/app/printers/${id}/firmware${query}`, 'Firmware lookup'); }
    catch (e) {
      if (e.kind === 'refused') return { target: null, targetNote: 'Connect has no firmware file for this printer' };
      throw e;
    }
    need(f?.hash && f.name && f.meta?.version, 'firmware details');
    return { target: {
      version: f.meta.version, build: f.meta.build_no ?? null, release: f.meta.release, hash: f.hash,
      teamId: f.team_id, name: f.name, path: f.path ?? null, typeMismatch: !!fwType && f.printer_type !== fwType,
      progress: f.transferring?.progress ?? null, queued: !!(f.planned || f.transferring),
      aborted: f.planned?.abort_reason ?? (f.planned?.rejected ? 'REJECTED' : null),
    } };
  }

  async deliver(p) {
    const { storages } = await this.get(`/app/printers/${p.id}/storages`, 'Storage lookup');
    need(Array.isArray(storages), 'storage list');
    const usb = storages.find((s) => s.type === 'USB' && s.mountpoint && !s.read_only && !s.corrupted);
    if (!usb) throw new ProviderError('refused', 'No writable USB stick in the printer');
    checkResponse(await this.send({
      method: 'POST', path: `/app/printers/${p.id}/download-queue`,
      body: { team_id: p.target.teamId, hash: p.target.hash, path: `${usb.mountpoint.replace(/\/+$/, '')}/${p.target.name}` },
    }), 'Sending the file');
  }

  async flash(p) {
    const path = p.target?.path;
    if (!path || !/^\/usb\/[^/]+$/.test(path)) throw new ProviderError('refused', 'No firmware file path, nothing sent');
    checkResponse(await this.send({
      method: 'POST', path: `/app/printers/${p.id}/commands/sync`, body: { command: 'FLASH', kwargs: { path } },
    }), 'Starting the update');
  }
}
