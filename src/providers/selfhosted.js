// Local-first Prusa Connect, documented API under /api/v1. It has no firmware catalogue, so files
// come from Prusa's GitHub releases.
import { ProviderError, checkResponse, need } from '../errors.js';
import { compareVersions } from '../version.js';

const FILES = [
  [/^COREONE$/, /^COREONE_COREONE\+GEN2_firmware_/i],
  [/^COREONEL$/, /^COREONEL_COREONEL\+_firmware_/i],
  [/^MK(4S?|3\.9S?)$/, /^MK4_MK4S_MK3\.9_MK3\.9S_firmware_/i],
  [/^MK3\.5S?$/, /^MK3\.5_MK3\.5S_firmware_/i],
  [/^XL$/, /^XL_XL\+_firmware_/i],
];
const CAN_FLASH = 'core.command.flash';

/** Newest stable release holding the file for a model. INDX and MINI are ambiguous, so they return null. */
export function pickFirmware(releases, model) {
  const rule = FILES.find(([m]) => m.test(String(model).toUpperCase()));
  if (!rule) return null;
  let best = null;
  for (const r of releases) {
    if (r.prerelease || r.draft) continue;
    const asset = r.assets?.find((a) => rule[1].test(a.name) && /\.bbf$/i.test(a.name));
    if (!asset) continue;
    const version = r.tag_name.replace(/^v/, '');
    if (!best || compareVersions(version, best.version) > 0) {
      best = { version, build: null, release: 'stable', name: asset.name, url: asset.browser_download_url, digest: asset.digest ?? null, path: null };
    }
  }
  return best;
}

export class SelfHostedProvider {
  /**
   * @param send     async ({method, path, body, raw}) => ({status, body}); adds the address and token
   * @param catalog  { releases(): Promise<release[]>, file(target): Promise<ArrayBuffer> }
   */
  constructor(send, catalog) { this.key = 'self'; this.label = 'Self-hosted'; this.send = send; this.catalog = catalog; }

  async list() {
    this.releases = await this.catalog.releases();
    const items = [];
    for (;;) {
      const page = checkResponse(await this.send({ method: 'GET', path: `/api/v1/devices?limit=100&offset=${items.length}` }), 'Printer list');
      need(Array.isArray(page?.items) && Number.isInteger(page.total), 'device list');
      items.push(...page.items);
      if (!page.items.length || items.length >= page.total) break;
    }
    return items.filter((d) => (d.kind ?? 'printer') === 'printer').map((d) => this.normalize(d));
  }

  normalize(d, pinned) {
    const able = (d.verbs ?? d.capabilities ?? []).includes(CAN_FLASH);
    const target = pinned ?? pickFirmware(this.releases ?? [], d.model);
    return {
      provider: this.key, id: d.id, name: d.name, org: 'Self-hosted', model: d.model ?? '', group: `self:${d.model}`,
      version: d.firmware ?? '', state: d.connected ? String(d.state?.['/state'] ?? 'UNKNOWN') : 'OFFLINE',
      canUpdate: able || !d.connected, canUse: able, otherOwner: false, target: target && { ...target },
      targetNote: target ? undefined : `Choose the file for ${d.model} by hand: more than one could match`,
    };
  }

  async status(id, pinned) {
    const d = checkResponse(await this.send({ method: 'GET', path: `/api/v1/devices/${encodeURIComponent(id)}` }), 'Printer');
    need(d?.id && typeof d.connected === 'boolean', 'device details');
    return this.normalize(d, pinned);
  }

  /** Uploads straight to the printer and returns its path once the printer has the whole file. */
  async deliver(p) {
    const raw = await this.catalog.file(p.target);
    const done = checkResponse(await this.send({
      method: 'PUT', raw, path: `/api/v1/devices/${encodeURIComponent(p.id)}/files/content?path=${encodeURIComponent(`usb/${p.target.name}`)}&replace=true`,
    }), 'Sending the file');
    need(typeof done?.path === 'string', 'upload result');
    return { path: `/${done.path.replace(/^\/+/, '')}` };
  }

  async flash(p) {
    const path = p.target?.path;
    if (!path || !/^\/usb\/[^/]+$/.test(path)) throw new ProviderError('refused', 'No firmware file path, nothing sent');
    const r = checkResponse(await this.send({
      method: 'POST', path: `/api/v1/devices/${encodeURIComponent(p.id)}/commands`, body: { verb: CAN_FLASH, args: { path } },
    }), 'Starting the update');
    if (r?.ok === false) throw new ProviderError('refused', `The printer refused the update${r.message ? `: ${r.message}` : ''}`);
  }
}
