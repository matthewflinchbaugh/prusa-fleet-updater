import { ProviderError, checkResponse } from './errors.js';

const CONNECT = 'https://connect.prusa3d.com';
const TAB_WAIT_MS = globalThis.TAB_WAIT_MS ?? 500;
export const inExtension = !!globalThis.chrome?.runtime?.id;
/** Served by webapp/server.js on this computer. */
export const inWebapp = !inExtension && !!globalThis.document?.querySelector('meta[name="fleet-mode"][content="webapp"]');
if (inWebapp && location.hash.startsWith('#key=')) { const [key, own] = location.hash.slice(5).split('&'); sessionStorage.setItem('key', key); sessionStorage.setItem('own-window', own ?? ''); history.replaceState(null, '', location.pathname); }

/** Shows that this page's program is gone. Nothing more is sent from it. */
export let leaving = false;
export function leavePage() { leaving = true; location.replace('/stopped.html'); }

/** Asks the local program. Its answer may say blocked or setup (nothing was sent) or error (unclear). */
async function local(path, { json, raw, header } = {}) {
  let r;
  try {
    r = await fetch(path, { method: 'POST', body: raw ?? JSON.stringify(json ?? {}), headers: { 'x-fleet-key': sessionStorage.getItem('key') ?? '', ...(header ? { 'x-fleet-request': encodeURIComponent(JSON.stringify(header)) } : {}) } });
  } catch { throw new ProviderError('unclear', 'Fleet Updater is not answering. Check that its window is still open'); }
  if (r.status === 403 && r.headers.get('x-fleet-refused')) { leavePage(); throw new ProviderError('setup', 'This page is not connected. Open it again with the private address in the Fleet Updater window'); }
  return r;
}
async function localAnswer(path, options) {
  const res = await (await local(path, options)).json().catch(() => null);
  if (res?.blocked) throw new ProviderError('setup', 'This tool blocked its own request. No printer was contacted');
  if (res?.setup) throw new ProviderError('setup', res.setup);
  if (!res || res.error || !res.status) throw new ProviderError('unclear', res?.error ?? res?.message ?? 'No answer');
  return res;
}
/** what: status, signin, signin-done, signout or quit. */
export async function signInStep(what) {
  const r = await local(`/${what}`), body = await r.json().catch(() => null);
  if (!r.ok) throw new ProviderError('setup', body?.message ?? 'That did not work');
  return body;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function isCurrent(id) {
  try { return (await chrome.tabs.sendMessage(id, { type: 'hello' }))?.version === globalThis.relayVersion(); }
  catch { return false; }
}

let opening;
/** A Prusa tab running this same version. Tabs left over from before a reload are ignored. */
async function connectTab() {
  for (const { id } of await chrome.tabs.query({ url: `${CONNECT}/*`, discarded: false })) if (await isCurrent(id)) return id;
  opening ??= (async () => {
    const { id } = await chrome.tabs.create({ url: `${CONNECT}/printers`, active: false, pinned: true });
    for (let i = 0; i < 20; i++) { if (await isCurrent(id)) return id; await pause(TAB_WAIT_MS); }
    throw new ProviderError('setup', 'The extension is out of date in Chrome. Press Restart extension, then open the dashboard again');
  })().finally(() => { opening = undefined; });
  return opening;
}

/** Requests go through the signed-in Prusa tab, so no sign-in is stored here. */
export async function cloudSend(request) {
  if (inWebapp) return localAnswer('/relay', { json: request });
  if (!inExtension) return plainFetch('', request);
  const tab = await connectTab();
  let res;
  try { res = await chrome.tabs.sendMessage(tab, { type: 'relay', request }); }
  catch { throw new ProviderError('unclear', 'Lost contact with the Prusa Connect tab'); }
  if (res?.blocked) throw new ProviderError('setup', 'This tool blocked its own request. No printer was contacted');
  if (!res || res.error) throw new ProviderError('unclear', res?.error ?? 'No answer from the Prusa Connect tab');
  return res;
}

/** "http://server:8080" from what was typed, or null if it is not a plain server address. */
export function serverOrigin(text) {
  try { const u = new URL(text.trim()); return /^https?:$/.test(u.protocol) && !u.username && !u.password && /^\/?$/.test(u.pathname) && !u.search && !u.hash ? u.origin : null; } catch { return null; }
}
/** Chrome asks the person before the extension may reach their own server and Prusa's firmware releases. */
export async function allowServer(origin) {
  if (inWebapp) return (await local('/self-origin', { json: { origin } })).ok;
  if (!inExtension) return true;
  const { protocol, hostname } = new URL(origin);
  return chrome.permissions.request({ origins: [`${protocol}//${hostname}/*`, 'https://api.github.com/*', 'https://github.com/*', 'https://release-assets.githubusercontent.com/*'] });
}
export const selfSend = (origin, token) => (request) => {
  if (inWebapp) return localAnswer('/self', { raw: request.raw ?? '', header: { method: request.method, path: request.path, body: request.body, token } });
  if (inExtension && request.method !== 'GET' && !globalThis.updatesAllowed(request.path.split('/')[4])) throw new ProviderError('refused', 'Updates are locked');
  return plainFetch(origin, request, { authorization: `Bearer ${token}` });
};

async function plainFetch(origin, { method, path, body, raw }, headers = {}) {
  let r;
  try {
    r = await fetch(origin + path, {
      method, body: raw ?? (body ? JSON.stringify(body) : undefined), signal: AbortSignal.timeout(raw ? 15 * 60e3 : 45e3),
      headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(raw ? { 'content-type': 'application/octet-stream' } : {}), ...headers },
    });
  } catch (e) { throw new ProviderError('unclear', `No answer (${e.message})`); }
  return { status: r.status, body: await r.json().catch(() => null) };
}

export const githubCatalog = {
  async releases() {
    if (inWebapp) return checkResponse(await localAnswer('/firmware-list'), 'GitHub release list');
    const r = await fetch('https://api.github.com/repos/prusa3d/Prusa-Firmware-Buddy/releases?per_page=30');
    if (!r.ok) throw new ProviderError('unclear', `GitHub release list: ${r.status}`);
    return r.json();
  },
  async file(target) {
    const r = inWebapp ? await local('/firmware', { json: { url: target.url } }) : await fetch(target.url);
    if (!r.ok) throw new ProviderError('refused', `Firmware download: ${r.status}`);
    const data = await r.arrayBuffer();
    if (!target.digest?.startsWith('sha256:')) throw new ProviderError('refused', 'GitHub gave no checksum for the file');
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (`sha256:${hash}` !== target.digest) throw new ProviderError('refused', 'Firmware checksum does not match');
    return data;
  },
};

export const store = inExtension
  ? { get: async (k) => (await chrome.storage.local.get(k))[k], set: (k, v) => chrome.storage.local.set({ [k]: v }) }
  : { get: async (k) => JSON.parse(localStorage.getItem(k) ?? 'null'), set: async (k, v) => localStorage.setItem(k, JSON.stringify(v)) };
