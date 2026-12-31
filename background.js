chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL('dashboard.html');
  const [open] = (await chrome.runtime.getContexts({ contextTypes: ['TAB'] })).filter((c) => c.documentUrl?.startsWith(url));
  if (open) await chrome.tabs.update(open.tabId, { active: true });
  else await chrome.tabs.create({ url });
});
