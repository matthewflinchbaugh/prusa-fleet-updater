import { bucket, classify } from './src/planner.js';
import { Runner } from './src/runner.js';
import { targetText } from './src/version.js';
import { CloudProvider } from './src/providers/cloud.js';
import { SelfHostedProvider } from './src/providers/selfhosted.js';
import { Actions, SHEET, check, stateText } from './src/actions.js';
import { queuesTab } from './queues.js';
import { allowServer, cloudSend, githubCatalog, inExtension, inWebapp, leavePage, leaving, selfSend, serverOrigin, signInStep, store } from './src/transport.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const real = inExtension || inWebapp;
const locked = real && globalThis.UPDATES_FOR.length === 0;
const allowed = (p) => !real || globalThis.updatesAllowed(p.id);
const FILTERS = { needsUpdate: 'Needs update', updated: 'Up to date', newer: 'Newer', unsupported: 'Not supported', all: 'All' };
const STAGE = {
  queued: ['Queued', ''], waiting: ['Waiting', 'wait'], held: ['Needs you', 'wait'], sending: ['Sending file', 'go'], flashing: ['Installing', 'go'],
  restarting: ['Restarting', 'go'], updated: ['Updated', 'ok'], attention: ['Needs attention', 'bad'], failed: ['Failed', 'bad'], skipped: ['Skipped', ''],
};
const STATUS = { updated: ['Up to date', 'ok'], newer: ['Newer than stable', ''], unsupported: ['Not supported', ''], offline: ['Offline', ''], waiting: ['Printing or busy', 'wait'], hold: ['Check first', 'wait'], eligible: ['Can update', 'go'] };

const providers = { cloud: new CloudProvider(cloudSend) };
const runner = new Runner({ providers, save: (s) => store.set('run', s), onChange: render });
let printers = [], picked = new Set(), filter = 'needsUpdate', loading = false, problems = [], loadedAt = null;
const keyOf = (p) => `${p.provider}:${p.id}`;
const jobOf = (p) => runner.jobs.find((j) => j.key === keyOf(p));
const inRun = (p) => { const s = jobOf(p)?.stage; return !!s && !['updated', 'failed', 'attention', 'skipped'].includes(s); };
let queues = new Map(), queueError = '', prefsError = '', signedOut = false, signingIn = false, signInError = '', tab = location.hash === '#queues' ? 'queues' : 'printers', opened = false;
const actions = new Actions({ provider: providers.cloud, onChange: () => { render(); if (!actions.busy.size) live(); } });
const queueOf = (p) => (p.provider === 'cloud' ? queues.get(p.id) : undefined);
const busy = (p) => inRun(p) || actions.busy.has(p.id);
const noteOf = (p) => actions.notes.get(p.id);
const canPick = (p) => allowed(p) && p.state !== 'OFFLINE' && !busy(p);
/** Why a ticked printer cannot be updated, or '' if it can. */
const noUpdate = (p) => {
  const c = classify(p);
  if (!['eligible', 'waiting'].includes(c.status)) return c.reason;
  return p.state === 'READY' && queueOf(p)?.jobs.length ? 'Set ready with a job waiting, so it may start printing. Set it not ready first' : '';
};
const placeOf = (p) => (jobOf(p)?.stage === 'updated' ? 'updated' : bucket(p));

const KINDS = {
  ready: { button: 'Set ready', title: (n) => `Set ${n} ready?`, intro: 'Their queues are empty, so nothing prints now. The next job someone queues will start by itself.' },
  next: { button: 'Start next', title: (n) => `Start the next job on ${n}?`, intro: 'Each printer is set ready, and its first queued job then starts by itself.' },
  unready: { button: 'Set not ready', title: (n) => `Set ${n} not ready?`, intro: 'Queued jobs will wait until the printer is set ready again.' },
};
const queueView = queuesTab($('v-queues'), { el, printers: () => printers, queueOf, busy, noteOf, allowed: (p) => allowed(p) && !locked, onStartNext: (p) => command('next', [p]), onRemove: (g) => removeJobs(g) });

async function setup() {
  const prefs = (await store.get('prefs')) ?? {};
  if (inWebapp && prefs.selfOn && prefs.origin) await allowServer(prefs.origin);
  if (prefs.selfOn && prefs.token && prefs.origin) providers.self = new SelfHostedProvider(selfSend(prefs.origin, prefs.token), githubCatalog); else delete providers.self;
}
async function refresh() {
  if (loading) return;
  if (signingIn) return;
  loading = true; render();
  const next = []; problems = []; signedOut = false;
  for (const p of Object.values(providers)) {
    try { next.push(...await p.list()); }
    catch (e) { if (p.key === 'cloud' && e.kind === 'auth') signedOut = true; problems.push(p.key === 'cloud' && e.kind === 'auth' && inWebapp ? 'You are not signed in to Prusa.' : `${p.label}: ${e.message}`); next.push(...printers.filter((x) => x.provider === p.key)); }
  }
  printers = next.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  loading = false; loadedAt = new Date();
  if (!opened) { opened = true; if (!printers.some((p) => placeOf(p) === 'needsUpdate')) filter = 'all'; }
  render(); live();
}

const showing = () => printers.filter((p) => filter === 'all' || placeOf(p) === filter || (filter === 'needsUpdate' && jobOf(p)));
const chosen = () => printers.filter((p) => picked.has(keyOf(p)));
function render() {
  const focus = document.activeElement?.id;
  for (const t of ['printers', 'queues']) { $(`t-${t}`).setAttribute('aria-selected', t === tab); $(`v-${t}`).hidden = t !== tab; }
  const waiting = [...queues.values()].reduce((n, q) => n + q.jobs.length, 0);
  $('t-queues').textContent = queues.size ? `Queues ${waiting}` : 'Queues';
  queueView.render();
  const s = runner.summary, count = (b) => printers.filter((p) => placeOf(p) === b).length;
  $('mode').textContent = !real ? 'Demo: pretend printers' : locked ? 'Read-only: updates are locked' : globalThis.UPDATES_FOR !== 'all' ? `Only ${printers.filter(allowed).map((p) => p.name).join(', ') || 'approved printers'} can be updated` : '';
  const note = [runner.notice, ...problems, queueError, prefsError, signingIn ? 'Sign in to Prusa in the window that opened. When you see your printers there, press I have signed in.' : '', signInError].filter(Boolean).join(' ');
  $('notice').textContent = note; $('notice').hidden = !note;
  const attention = runner.jobs.filter((j) => ['failed', 'attention', 'held'].includes(j.stage)).length;
  const totals = [[count('updated'), 'updated'], [count('needsUpdate'), 'remaining'], [s.active, 'updating now'], [attention, 'need a person'], [count('newer') + count('unsupported'), 'left alone']];
  $('totals').replaceChildren(...totals.map(([n, t]) => el('div', {}, el('b', { textContent: n }), el('span', { textContent: t }))));
  const parts = [[count('updated'), '--ok'], [s.active, '--accent'], [s.failed, '--bad']];
  $('bar').replaceChildren(...parts.map(([n, c]) => { const i = el('i'); i.style.cssText = `flex:0 0 ${printers.length ? (100 * n) / printers.length : 0}%;background:var(${c})`; return i; }));
  $('filters').replaceChildren(...Object.entries(FILTERS).map(([k, t]) => { const b = el('button', { textContent: `${t} ${k === 'all' ? printers.length : count(k)}`, onclick: () => { filter = k; render(); } }); b.setAttribute('aria-pressed', k === filter); return b; }));
  const shown = showing();
  picked = new Set([...picked].filter((k) => printers.some((p) => keyOf(p) === k && canPick(p))));
  $('rows').replaceChildren(...shown.map(row));
  const pickable = shown.filter(canPick);
  $('all').disabled = !pickable.length; $('all').checked = pickable.length > 0 && pickable.every((p) => picked.has(keyOf(p)));
  $('empty').hidden = shown.length > 0; $('empty').textContent = loading ? 'Reading printers…' : 'No printers here.';
  $('refresh').disabled = loading; $('refresh').textContent = loading ? 'Reading…' : 'Refresh'; $('refresh').title = loadedAt ? `Last read ${loadedAt.toLocaleTimeString()}` : '';
  const n = chosen().filter((p) => !noUpdate(p)).length;
  $('update').disabled = !n || locked; $('update').textContent = n ? `Update ${n} selected` : 'Update selected';
  for (const [kind, { button }] of Object.entries(KINDS)) {
    const fits = chosen().filter((p) => check(kind, p, queueOf(p)?.jobs, busy(p)).ok).length;
    $(kind).textContent = picked.size ? `${button} (${fits})` : button; $(kind).disabled = !picked.size || locked;
  }
  const open = runner.jobs.some((j) => ['queued', 'waiting', 'sending'].includes(j.stage));
  $('clear').hidden = !runner.jobs.length || s.active > 0; $('restart').hidden = !inExtension || s.active > 0 || !/Restart extension/.test(note);
  const settled = inWebapp && !s.active && !actions.busy.size;
  $('signin').hidden = !(settled && signedOut && !signingIn); $('signed').hidden = !signingIn; $('signout').hidden = !(settled && !signedOut && !signingIn && printers.length);
  $('stop').hidden = !(runner.running && open); $('resume').hidden = runner.running || !open || locked;
  if (focus && document.activeElement?.id !== focus) $(focus)?.focus();
}
const ago = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };
const RUNNING = ['sending', 'flashing', 'restarting'];
const sinceText = (j) => (RUNNING.includes(j.stage) ? ago(Date.now() - j.changedAt) : new Date(j.changedAt).toLocaleTimeString());
function row(p) {
  const j = jobOf(p), c = classify(p), key = keyOf(p);
  const by = j && runner.blocker(j);
  const [label, tone] = by ? ['Paused', 'wait'] : j ? STAGE[j.stage] : STATUS[c.status];
  const status = el('td', {}, el('strong', { className: tone, textContent: label }), el('small', { textContent: by ? `${by.name} did not finish. Check it, then select it again to retry` : j ? j.note : c.reason }),
    el('small', { textContent: `Printer: ${stateText(p.state)}` }));
  const n = noteOf(p); if (n) status.append(el('small', { className: n.tone, textContent: `${n.text} (${new Date(n.at).toLocaleTimeString()})` }));
  const q = queueOf(p)?.jobs, next = el('td', {}, el('span', { className: 'file', textContent: !q ? '' : q[0]?.name ?? 'Empty' }), q?.length > 1 ? el('small', { textContent: `and ${q.length - 1} more` }) : null);
  if (j?.stage === 'held') status.append(el('button', { textContent: /bed/i.test(j.note) ? 'Bed is clear' : 'Try again', onclick: () => runner.release(key, { bedOk: /bed/i.test(j.note) }) }));
  const box = el('input', { type: 'checkbox', id: `pick-${key}`, checked: picked.has(key), disabled: !canPick(p), onchange: (e) => { if (e.target.checked) picked.add(key); else picked.delete(key); render(); } });
  box.setAttribute('aria-label', `Select ${p.name}`);
  return el('tr', { id: `row-${key}` }, el('td', {}, box), el('td', {}, el('strong', { textContent: p.name }), el('small', { textContent: p.org })), el('td', { textContent: p.model }),
    el('td', { textContent: (j?.stage === 'updated' && j.note) || p.version || 'Unknown' }), el('td', { textContent: p.target ? targetText(p.target) : 'None' }), status, next, el('td', { className: 'dim', textContent: j ? sinceText(j) : '', title: j ? new Date(j.changedAt).toLocaleTimeString() : '' }));
}

const ask = (d) => new Promise((r) => { d.returnValue = ''; d.addEventListener('close', () => r(d.returnValue === 'yes'), { once: true }); d.showModal(); });
/**
 * One confirmation for everything. checks: [{key, text}], each needing its own tick. leftOut: [{name, reason}].
 * Resolves to true only if the person confirmed.
 */
async function confirmed({ title, intro, items = [], checks = [], leftOut = [], yes, possible = true }) {
  const boxes = checks.map(({ text, sheet }) => { const box = el('input', { type: 'checkbox', onchange: () => sync() }); return { box, sheet, label: el('label', {}, box, ` ${text}`) }; });
  const sheets = boxes.filter((x) => x.sheet), others = boxes.filter((x) => !x.sheet);
  // Ticks only the sheet boxes. A filament mismatch or someone else's printer always needs its own tick.
  const every = sheets.length > 1 ? el('input', { type: 'checkbox', id: 'c-every', onchange: (e) => { for (const x of sheets) x.box.checked = e.target.checked; sync(); } }) : null;
  const hint = el('p', { id: 'c-hint', className: 'wait' }); hint.setAttribute('role', 'status');
  const sync = () => {
    const left = boxes.filter((x) => !x.box.checked).length, ticked = sheets.filter((x) => x.box.checked).length;
    if (every) { every.checked = ticked === sheets.length; every.indeterminate = ticked > 0 && ticked < sheets.length; }
    $('c-yes').disabled = !possible || left > 0;
    hint.textContent = possible && left ? `Tick ${left === 1 ? 'the last box' : `${left} more boxes`} above to continue.` : '';
  };
  $('c-title').textContent = title; $('c-yes').textContent = yes; $('c-yes').hidden = !possible;
  $('c-body').replaceChildren(...(intro ? [el('p', { textContent: intro })] : []), ...items,
    ...(every ? [el('label', { className: 'every' }, every, ` I checked all ${sheets.length}: every sheet is in place, empty and clean`)] : []), ...sheets.map((x) => x.label), ...others.map((x) => x.label),
    ...(leftOut.length ? [el('p', { className: 'gap', textContent: 'Left out:' }), el('ul', { className: 'dim' }, ...leftOut.map((x) => el('li', { textContent: `${x.name}: ${x.reason}` })))] : []));
  $('c-foot').replaceChildren(hint);
  sync(); return ask($('confirm'));
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const lines = (list) => el('ul', {}, ...list.map((t) => el('li', { textContent: t })));

$('update').onclick = async () => {
  const list = chosen().filter((p) => !noUpdate(p)), leftOut = chosen().filter(noUpdate).map((p) => ({ name: p.name, reason: noUpdate(p) }));
  const versions = [...new Set(list.map((p) => targetText(p.target)))].join(', ');
  const need = list.flatMap((p) => classify(p).checks.map((c) => ({ p, c, text: c === 'bed' ? `${p.name}: the bed is clear` : `${p.name} belongs to someone else (${p.org}), and they agreed` })));
  if (!(await confirmed({ title: `Update ${plural(list.length, 'printer')} to ${versions}?`, intro: 'Each printer restarts. All of them start at once; any still printing wait until they finish. Someone should be nearby.', items: [lines(list.map((p) => `${p.name}: ${p.version} to ${targetText(p.target)}`))], checks: need, leftOut, yes: 'Start updates' }))) return;
  const go = list.filter((p) => !busy(p));
  for (const p of go) picked.delete(keyOf(p));
  await runner.start(go.map((p) => ({ ...p, confirmed: need.filter((x) => x.p === p).map((x) => x.c) })));
  loop();
};

async function command(kind, list) {
  const k = KINDS[kind], seen = list.map((p) => ({ p: { ...p }, jobs: queueOf(p)?.jobs, c: check(kind, p, queueOf(p)?.jobs, busy(p)) }));
  const go = seen.filter((x) => x.c.ok), leftOut = seen.filter((x) => !x.c.ok).map((x) => ({ name: x.p.name, reason: x.c.reason }));
  const ok = await confirmed({
    title: go.length ? k.title(plural(go.length, 'printer')) : `${k.button}: none of the ticked printers can do this now`, intro: go.length ? k.intro : '', possible: go.length > 0,
    items: go.length ? [lines(go.map((x) => (kind === 'next' ? `${x.p.name}: ${x.jobs[0].name}` : x.p.name)))].filter(() => kind !== 'ready') : [],
    checks: go.flatMap((x) => x.c.checks.map((text) => ({ text: `${x.p.name}: ${text}`, sheet: text === SHEET }))), leftOut, yes: k.button,
  });
  if (!ok) return;
  for (const { p, jobs } of go) if (!busy(p)) { picked.delete(keyOf(p)); actions.command(kind, p, kind === 'next' ? jobs[0].id : null); }
  render();
}
for (const kind of Object.keys(KINDS)) $(kind).onclick = () => command(kind, chosen());

async function removeJobs(groups) {
  const total = groups.reduce((n, g) => n + g.jobs.length, 0);
  const ok = await confirmed({
    title: `Remove ${plural(total, 'job')} from ${plural(groups.length, 'queue')}?`, intro: 'This cannot be undone here; you would have to queue them again. A print that is already running is not affected.',
    items: groups.flatMap(({ p, jobs }) => [el('strong', { textContent: p.name }), lines(jobs.map((j) => j.name))]),
    checks: groups.filter(({ p }) => p.otherOwner).map(({ p }) => ({ text: `${p.name} belongs to someone else (${p.org}), and they agreed` })), yes: `Remove ${plural(total, 'job')}`,
  });
  if (ok) for (const { p, jobs } of groups) if (!busy(p)) actions.remove(p, jobs.map((j) => j.id));
}
async function step(what) {
  signInError = '';
  try { signingIn = (await signInStep(what)).signingIn; } catch (e) { signInError = e.message; }
  render();
  if (!signingIn && !signInError && what !== 'status') { if (what === 'signout') { printers = []; queues = new Map(); } await refresh(); }
}
$('signin').onclick = () => step('signin'); $('signed').onclick = () => step('signin-done');
$('quit').hidden = !inWebapp;
$('quit').onclick = async () => {
  const n = runner.summary.active;
  if (n && !(await confirmed({ title: 'Quit while updates are running?', intro: `${plural(n, 'printer')} not finished yet. Printers that are already installing carry on, but this page can no longer follow them, and waiting ones will not start.`, yes: 'Quit' }))) return;
  try { await signInStep('quit'); } catch (e) { signInError = e.message; return render(); }
  window.close(); setTimeout(leavePage, 400); // a page that may not close itself says that it stopped
};
$('signout').onclick = async () => {
  if (await confirmed({ title: 'Sign out of Prusa here?', intro: 'This deletes the sign-in that Fleet Updater keeps on this computer. Your printers and your normal browser are not affected.', yes: 'Sign out' })) step('signout');
};
for (const t of ['printers', 'queues']) $(`t-${t}`).onclick = () => { tab = t; render(); live(); };
$('settings').onclick = async () => {
  const prefs = (await store.get('prefs')) ?? {};
  $('self-on').checked = !!prefs.selfOn; $('self-origin').value = prefs.origin ?? ''; $('self-token').value = ''; $('self-token').placeholder = prefs.token ? 'Saved. Leave empty to keep it' : 'Paste it here yourself';
  if (!(await ask($('prefs')))) return;
  const selfOn = $('self-on').checked, origin = serverOrigin($('self-origin').value), token = $('self-token').value.trim() || prefs.token;
  $('self-token').value = ''; prefsError = '';
  if (selfOn && !origin) prefsError = 'Self-hosted server: enter its address, such as http://192.168.1.50:8080.';
  else if (selfOn && !token) prefsError = 'Self-hosted server: an API credential is needed.';
  else if (selfOn && !(await allowServer(origin))) prefsError = 'Self-hosted server: Chrome was not allowed to reach it.';
  await store.set('prefs', { selfOn: selfOn && !prefsError, origin: origin ?? prefs.origin, token }); await setup(); await refresh();
};
$('refresh').onclick = refresh; $('clear').onclick = () => runner.clear(); $('restart').onclick = () => chrome.runtime.reload(); $('stop').onclick = () => runner.stop(); $('resume').onclick = () => runner.resume().then(loop);
$('all').onchange = (e) => { for (const p of showing()) if (canPick(p)) picked[e.target.checked ? 'add' : 'delete'](keyOf(p)); render(); };

let looping = false;
async function loop() {
  if (looping) return; looping = true;
  try {
    while (runner.jobs.some((j) => ['sending', 'flashing', 'restarting'].includes(j.stage)) || (runner.running && runner.jobs.some((j) => ['queued', 'waiting', 'held'].includes(j.stage)))) {
      runner.tick(); await new Promise((r) => setTimeout(r, real ? 1000 : 500));
    }
    runner.running = false;
  } finally { looping = false; }
  await refresh();
}
/** Keeps versions and states current while the page is visible: two small requests every 10 seconds, the list and the queues. */
let liveAt = null, liveBusy = false, liveError = false;
async function live() {
  if (liveBusy || loading || signingIn || document.hidden || !printers.length) return;
  liveBusy = true;
  try {
    let changed = false;
    for (const src of Object.values(providers)) {
      if (!src.live) continue;
      const now = await src.live();
      if (loading) return;
      for (const p of printers) {
        const n = p.provider === src.key && now.get(p.id);
        if (n && (n.version !== p.version || n.state !== p.state)) { Object.assign(p, n); changed = true; }
      }
    }
    try {
      const q = await providers.cloud.queues();
      if (JSON.stringify([...q]) !== JSON.stringify([...queues])) { queues = q; changed = true; }
      if (queueError) { queueError = ''; changed = true; }
    } catch (e) { const text = `Queues: ${e.message}`; if (text !== queueError) { queueError = text; changed = true; } }
    liveAt = Date.now(); liveError = false;
    if (changed) render();
  } catch { liveError = true; } finally { liveBusy = false; }
}
function clocks() {
  for (const j of runner.jobs) if (RUNNING.includes(j.stage)) { const cell = document.getElementById(`row-${j.key}`)?.lastElementChild; if (cell) cell.textContent = sinceText(j); }
  $('live').textContent = liveError ? 'Cannot reach Connect, retrying' : liveAt ? `Live, checked ${ago(Date.now() - liveAt)} ago` : '';
}
document.addEventListener('visibilitychange', live);
window.addEventListener('beforeunload', (e) => { if (runner.summary.active && !leaving) e.preventDefault(); });
/**
 * Opening the app again shows a second page, but only one may run updates. The older page closes
 * itself, unless it is in the middle of something; then the new one waits here.
 */
async function onlyPage() {
  const name = `fleet-page-${sessionStorage.getItem('key')}`, hold = (got) => new Promise(() => got()), others = new BroadcastChannel(name);
  others.onmessage = () => {
    if (runner.summary.active || actions.busy.size || document.querySelector('dialog[open]') || document.body.classList.contains('second')) return;
    window.close(); setTimeout(leavePage, 500);
  };
  if (await new Promise((r) => navigator.locks.request(name, { ifAvailable: true }, (lock) => { if (!lock) return r(false); return hold(() => r(true)); }))) return;
  const note = Object.assign(document.createElement('p'), { id: 'second', textContent: 'Fleet Updater is busy in another window. Use that one. If you close it, this page takes over.' });
  document.body.prepend(note); document.body.classList.add('second');
  others.postMessage('opened again');
  await new Promise((r) => navigator.locks.request(name, () => hold(r)));
  note.remove(); document.body.classList.remove('second');
}
/** The application's own window closes once the program has stopped, for example after quitting from the Dock. */
let misses = 0;
async function programGone() {
  misses = await fetch('/hello').then(() => 0, () => misses + 1);
  if (misses >= 2 && !runner.summary.active) window.close();
}
if (inWebapp && sessionStorage.getItem('own-window')) setInterval(programGone, 3000);
if (inWebapp) { await onlyPage(); await step('status'); }
await setup(); runner.restore(await store.get('run')); render(); await refresh(); if (runner.summary.active) loop();
live(); setInterval(live, 10_000); setInterval(clocks, 1000);
