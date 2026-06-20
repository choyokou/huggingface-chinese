'use strict';

const defaults = {
  hfcn_enabled: true,
  hfcn_translate_attributes: true
};

function byId(id) {
  return document.getElementById(id);
}

function setStatus(text) {
  byId('status').textContent = text;
}

async function notifyActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  if (!/^https:\/\/huggingface\.co\//.test(tab.url || '')) return;

  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'hfcn-refresh' });
  } catch {
    await chrome.tabs.reload(tab.id);
  }
}

async function init() {
  const settings = await chrome.storage.sync.get(defaults);
  for (const key of Object.keys(defaults)) {
    const input = byId(key);
    input.checked = settings[key] !== false;
    input.addEventListener('change', async () => {
      await chrome.storage.sync.set({ [key]: input.checked });
      await notifyActiveTab();
      setStatus(input.checked ? '已启用，当前 Hugging Face 页面会自动刷新汉化。' : '已关闭，当前页面会恢复为原文。');
    });
  }
  setStatus(settings.hfcn_enabled !== false ? '汉化已启用。' : '汉化已关闭。');
}

document.addEventListener('DOMContentLoaded', () => {
  init().catch((err) => {
    console.error(err);
    setStatus('设置读取失败，请重新加载扩展。');
  });
});
