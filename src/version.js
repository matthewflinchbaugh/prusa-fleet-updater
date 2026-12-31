// Prusa writes versions as "9.2.0+17496", "8.0.3-BETA+17094", "3.14.1-8237" (dash then build).
export function parseVersion(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?(?:\+(\d+))?$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  let pre = (m[4] ?? '').toLowerCase();
  let build = m[5] ? Number(m[5]) : null;
  if (/^\d+$/.test(pre)) { build ??= Number(pre); pre = ''; }
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre, build };
}

const RANK = { alpha: 1, beta: 2, rc: 3 };
function preKey(pre) {
  if (!pre) return [9, 0];
  const m = /^([a-z]+)[.-]?(\d*)/.exec(pre);
  return [RANK[m?.[1]] ?? 0, Number(m?.[2] || 0)];
}

/** Negative when a is older than b, 0 when equal, positive when newer. Null when either is unreadable. */
export function compareVersions(a, b) {
  const x = typeof a === 'string' ? parseVersion(a) : a;
  const y = typeof b === 'string' ? parseVersion(b) : b;
  if (!x || !y) return null;
  const left = [...x.core, ...preKey(x.pre)], right = [...y.core, ...preKey(y.pre)];
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return left[i] - right[i];
  return x.build != null && y.build != null ? x.build - y.build : 0;
}

export const targetText = (t) => (t.build != null ? `${t.version}+${t.build}` : t.version);
