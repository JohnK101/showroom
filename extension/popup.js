const $ = id => document.getElementById(id);

function show(r) {
  if (!r) return;
  $('status').textContent = r.status;
  $('detail').textContent = r.detail;
  $('stop').hidden = !r.linked;
}
const ask = message => chrome.runtime.sendMessage(message).then(show);

function decode(text) {
  try {
    const key = JSON.parse(atob(text.trim()));
    return /^https?:\/\/[^/]+$/.test(key.s) && key.r && key.k ? key : null;
  } catch { return null; }
}

$('start').onclick = async () => {
  const key = decode($('key').value);
  if (!key) { $('status').textContent = 'That is not a sync key. Copy it from Showroom again.'; return; }
  await chrome.storage.local.set({ key: $('key').value.trim() });
  const chosen = Number(new URLSearchParams(location.search).get('tab'));
  const tabId = chosen || (await chrome.tabs.query({ active: true, currentWindow: true }))[0].id;
  ask({ type: 'start', key, tabId });
};
$('stop').onclick = () => ask({ type: 'stop' });
chrome.storage.local.get('key').then(({ key }) => { if (key) $('key').value = key; });
ask({ type: 'status' });
setInterval(() => ask({ type: 'status' }), 1000);
