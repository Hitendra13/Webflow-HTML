// Clicking the toolbar icon (or Alt+Shift+W) injects the picker into the current tab.
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab || !tab.id) return;
  const url = tab.url || '';
  if (/^(chrome|edge|about|chrome-extension|devtools|view-source):/i.test(url) || url.startsWith('https://chrome.google.com/webstore')) {
    return; // Chrome doesn't allow scripting these pages
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content/converter.js', 'content/picker.js'],
    });
  } catch (err) {
    console.warn('[WF Section Copier] could not inject:', err);
  }
});
