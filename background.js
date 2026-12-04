/**
 * Kinetic Highlight 3D — Manifest V3 Service Worker
 * Injects the self-contained Shadow DOM cinema engine into the active tab.
 */

const BLOCKED_URL_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'about:',
  'view-source:',
  'devtools://',
  'https://chrome.google.com/webstore',
  'https://chromewebstore.google.com'
];

function isInjectableUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return !BLOCKED_URL_PREFIXES.some((prefix) => url.startsWith(prefix));
}

async function injectKinetic(tab) {
  if (!tab || typeof tab.id !== 'number') return;

  if (tab.url && !isInjectableUrl(tab.url)) {
    console.warn('[Kinetic Highlight 3D] Cannot inject into restricted page:', tab.url);
    return;
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['kinetic.js']
    });
  } catch (err) {
    console.warn('[Kinetic Highlight 3D] Injection failed:', err?.message || err);
  }
}

chrome.action.onClicked.addListener((tab) => {
  injectKinetic(tab);
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'trigger-kinetic') return;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab) {
      await injectKinetic(activeTab);
    }
  } catch (err) {
    console.warn('[Kinetic Highlight 3D] Command dispatch failed:', err?.message || err);
  }
});
