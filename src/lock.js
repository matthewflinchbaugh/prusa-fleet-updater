// Which printers may be updated. [] = none, a list of printer ids = only those, "all" = every printer.
// Reload the extension after changing it.
globalThis.UPDATES_FOR = 'all';
globalThis.updatesAllowed = (id) => globalThis.UPDATES_FOR === 'all' || globalThis.UPDATES_FOR.includes(id);
// What this copy of the extension is running. The dashboard only uses a Prusa tab that gives the same answer.
globalThis.relayVersion = () => JSON.stringify([4, globalThis.UPDATES_FOR]); // raise the number when content.js, page-request.js or relay-rules.js changes
