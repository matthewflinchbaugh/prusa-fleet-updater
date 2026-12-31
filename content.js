// Runs in your signed-in Prusa tab and makes the few allowed requests with that tab's sign-in.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  if (msg?.type === 'hello') { reply({ version: relayVersion() }); return; }
  if (msg?.type !== 'relay') return;
  const { method, path, body } = msg.request ?? {};
  if (!relayAllows({ method, path, body }) || (method !== 'GET' && !updatesAllowed(path.split('/')[3]))) {
    reply({ blocked: true }); return;
  }
  fetch(path, {
    method, credentials: 'same-origin', signal: AbortSignal.timeout(45_000),
    headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => reply({ status: r.status, body: await r.json().catch(() => null) }), (e) => reply({ error: String(e.message ?? e) }));
  return true;
});
