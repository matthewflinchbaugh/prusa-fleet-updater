/**
 * kind: "refused" (the server definitely said no), "unclear" (it may have gone through),
 * "setup" (this tool is not ready and sent nothing), "auth" (signed out), "shape" (an answer this tool does not understand).
 */
export class ProviderError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

export function checkResponse(res, what) {
  if (res.status >= 200 && res.status < 300) return res.body;
  const detail = res.body?.message ?? res.body?.detail ?? res.body?.title ?? '';
  const text = `${what}: ${res.status}${detail ? ` ${detail}` : ''}`;
  if (res.status === 401) throw new ProviderError('auth', `${text}. Sign in again`);
  if (res.status >= 400 && res.status < 500 && res.status !== 408) throw new ProviderError('refused', text);
  throw new ProviderError('unclear', text);
}

export function need(cond, what) {
  if (!cond) throw new ProviderError('shape', `Unexpected answer from the server: ${what}`);
}

export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}
