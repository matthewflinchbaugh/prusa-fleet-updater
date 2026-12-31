// The only requests the extension may make inside your signed-in Prusa tab. Classic script (no
// exports) because content scripts cannot be modules; test/core.test.js loads it the same way.
globalThis.relayAllows = function relayAllows({ method, path, body }) {
  const id = '[0-9a-f-]{36}';
  if (typeof path !== 'string') return false;
  if (method === 'GET') return new RegExp(`^/app/(login|queue\\?[\\w=&]+|printers\\?[\\w=&]+|printers/${id}(/(firmware|storages|queue)(\\?[\\w=&.%~-]+)?)?)$`).test(path);
  const only = (o, ...keys) => !!o && typeof o === 'object' && Object.keys(o).length === keys.length && keys.every((k) => k in o);
  if (method === 'DELETE') {
    // Without job numbers this address might empty the whole queue, so an exact list is required.
    const ids = body?.job_ids;
    return new RegExp(`^/app/printers/${id}/queue$`).test(path) && only(body, 'job_ids') && Array.isArray(ids) && ids.length > 0 && ids.every((i) => Number.isInteger(i) && i > 0);
  }
  if (method !== 'POST') return false;
  if (new RegExp(`^/app/printers/${id}/download-queue$`).test(path)) return /^\/usb\/[^/]+\.bbf$/i.test(body?.path ?? '') && !!body.hash;
  if (new RegExp(`^/app/printers/${id}/commands/sync$`).test(path) && ['SET_PRINTER_READY', 'CANCEL_PRINTER_READY'].includes(body?.command)) return only(body, 'command', 'kwargs') && only(body.kwargs);
  if (new RegExp(`^/app/printers/${id}/commands/sync$`).test(path)) return body?.command === 'FLASH' && /^\/usb\/[^/]+\.bbf$/i.test(body?.kwargs?.path ?? '');
  return false;
};
