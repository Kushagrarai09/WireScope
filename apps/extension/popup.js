const statusEl = document.getElementById('status');
document.getElementById('start').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return statusEl.textContent = 'No active tab found.';
  chrome.runtime.sendMessage({ type: 'START_CAPTURE', tabId: tab.id }, response => {
    statusEl.textContent = response?.ok ? 'Capturing this tab.' : (response?.error || 'Unable to start capture.');
  });
});
document.getElementById('stop').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  chrome.runtime.sendMessage({ type: 'STOP_CAPTURE', tabId: tab.id }, response => {
    statusEl.textContent = response?.ok ? 'Capture stopped.' : (response?.error || 'Unable to stop capture.');
  });
});
