// The Queues tab: every printer with its waiting jobs on one page.
import { check, holds, stateText, warnings } from './src/actions.js';

const time = (s) => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** ctx: el, printers(), queueOf(p), busy(p), allowed(p), noteOf(p), onStartNext(p), onRemove([{p, jobs}]) */
export function queuesTab(root, ctx) {
  const { el } = ctx;
  let ticked = new Set();
  const key = (p, j) => `${p.id}:${j.id}`;
  const toggle = (p, jobs, on) => { for (const j of jobs) ticked[on ? 'add' : 'delete'](key(p, j)); render(); };
  const tick = (id, label, jobs, p) => {
    const n = jobs.filter((j) => ticked.has(key(p, j))).length;
    const box = el('input', { type: 'checkbox', id, checked: n > 0 && n === jobs.length, indeterminate: n > 0 && n < jobs.length, disabled: ctx.busy(p) || !ctx.allowed(p), onchange: (e) => toggle(p, jobs, e.target.checked) });
    box.setAttribute('aria-label', label); return box;
  };

  function render() {
    const cloud = ctx.printers().filter((p) => p.provider === 'cloud'), known = cloud.filter((p) => ctx.queueOf(p));
    const full = known.filter((p) => ctx.queueOf(p).jobs.length), empty = known.filter((p) => !ctx.queueOf(p).jobs.length);
    const usable = full.filter((p) => ctx.allowed(p) && !ctx.busy(p));
    const every = usable.flatMap((p) => ctx.queueOf(p).jobs.map((j) => key(p, j)));
    ticked = new Set(every.filter((k) => ticked.has(k)));
    const groups = usable.map((p) => ({ p, jobs: ctx.queueOf(p).jobs.filter((j) => ticked.has(key(p, j))) })).filter((g) => g.jobs.length);

    const all = el('input', { type: 'checkbox', id: 'q-all', disabled: !every.length, checked: every.length > 0 && ticked.size === every.length, indeterminate: ticked.size > 0 && ticked.size < every.length, onchange: (e) => { ticked = new Set(e.target.checked ? every : []); render(); } });
    const bar = el('nav', {}, el('label', { className: 'pick' }, all, ` Select all ${plural(every.length, 'job')}`), el('div', { className: 'grow' }),
      el('button', { id: 'q-clear', disabled: !groups.length, textContent: groups.length ? `Clear ${plural(groups.length, 'whole queue')}` : 'Clear queues', title: 'Removes every waiting job on each printer that has a ticked job', onclick: () => ctx.onRemove(groups.map(({ p }) => ({ p, jobs: ctx.queueOf(p).jobs }))) }),
      el('button', { id: 'q-remove', className: 'primary', disabled: !groups.length, textContent: ticked.size ? `Remove ${plural(ticked.size, 'selected job')}` : 'Remove selected', onclick: () => ctx.onRemove(groups) }));

    const kids = [bar, ...full.map(block)];
    if (!known.length) kids.push(el('p', { textContent: cloud.length ? 'Reading queues…' : 'No printers yet.' }));
    else if (!full.length) kids.push(el('p', { textContent: 'Nothing is waiting in any queue.' }));
    if (empty.length) kids.push(el('h2', { className: 'gap', textContent: 'Empty queues' }), el('ul', { className: 'empties' }, ...empty.map((p) => el('li', {}, el('strong', { textContent: p.name }), el('small', { textContent: now(p) }), note(p)))));
    const focus = document.activeElement?.id;
    root.replaceChildren(...kids);
    if (focus && root.contains(document.getElementById(focus))) document.getElementById(focus).focus();
  }
  const now = (p) => { const c = ctx.queueOf(p).current; return c && ['PRINTING', 'PAUSED'].includes(p.state) ? `${stateText(p.state)} ${c.name}${c.progress != null ? `, ${Math.round(c.progress)}%` : ''}${c.left > 0 ? `, ${time(c.left)} left` : ''}` : stateText(p.state); };
  const note = (p) => { const n = ctx.noteOf(p); return n ? el('small', { className: n.tone, textContent: n.text }) : null; };

  function block(p) {
    const { jobs } = ctx.queueOf(p), start = check('next', p, jobs, ctx.busy(p));
    return el('section', { className: 'queue' },
      el('div', { className: 'q-head' }, tick(`qp-${p.id}`, `Select every job on ${p.name}`, jobs, p), el('div', { className: 'grow' }, el('strong', { textContent: p.name }), el('small', { textContent: now(p) }), note(p)),
        el('button', { textContent: 'Start next', disabled: !start.ok || !ctx.allowed(p), title: start.reason, onclick: () => ctx.onStartNext(p) }),
        el('button', { textContent: 'Clear queue', disabled: ctx.busy(p) || !ctx.allowed(p), onclick: () => ctx.onRemove([{ p, jobs }]) })),
      el('ol', {}, ...jobs.map((j) => {
        const why = [...holds(j), ...warnings(j)];
        const facts = [j.seconds ? time(j.seconds) : '', j.material, j.copies > 1 ? `${j.copies} copies` : ''].filter(Boolean).join(', ');
        return el('li', {}, el('label', {}, tick(`qj-${p.id}-${j.id}`, `Select ${j.name} on ${p.name}`, [j], p), el('span', {}, el('span', { className: 'file', textContent: j.name }), el('small', { textContent: facts }), why.length ? el('small', { className: 'wait', textContent: `Note: ${why.join('; ')}` }) : null)));
      })));
  }
  return { render };
}
