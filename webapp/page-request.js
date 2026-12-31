// Runs inside a Prusa Connect page and makes one request the way that page does. The page keeps its
// access token in its own storage; it is used here and never handed to the rest of this tool.
// Classic script: webapp/browser.js puts it into the page.
globalThis.pageRequest = async function pageRequest({ method, path, body }) {
  const token = localStorage.getItem('auth.access_token');
  const r = await fetch(path, {
    method, credentials: 'same-origin', signal: AbortSignal.timeout(45_000),
    headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
