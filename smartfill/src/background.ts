import { isTargetUrl } from './engine.ts';

async function rememberTab(tabId: number): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (isTargetUrl(tab?.url)) {
    await chrome.storage.session?.set({ lastTargetTabId: tabId }).catch(() => {});
  }
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  rememberTab(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'complete' && isTargetUrl(tab.url)) {
    chrome.storage.session?.set({ lastTargetTabId: tabId }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  // A page behind other tabs, whose own timers Chrome slows down, waits by this clock.
  if (msg?.type === 'sf-nap' && sender.id === chrome.runtime.id && typeof msg.ms === 'number') {
    setTimeout(() => reply(true), Math.min(Math.max(msg.ms, 0), 5000));
    return true;
  }
  // Only SmartFill's own popup may ask for the side panel.
  if (sender.id !== chrome.runtime.id || sender.tab || sender.origin !== `chrome-extension://${chrome.runtime.id}`) return;
  if (msg?.type === 'sf-open-sidepanel') {
    const winId = typeof msg.windowId === "number" ? msg.windowId : undefined;
    if (winId && chrome.sidePanel?.open) {
      chrome.sidePanel
        .open({ windowId: winId })
        .then(() => reply({ ok: true }))
        .catch(() => reply({ ok: false }));
      return true;
    }
    reply({ ok: false });
  }
});
