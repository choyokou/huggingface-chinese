(function () {
  'use strict';

  const api = typeof chrome !== 'undefined' ? chrome : browser;
  const DEFAULTS = {
    hfcn_enabled: true,
    hfcn_translate_attributes: true
  };
  const ATTRIBUTES = ['placeholder', 'aria-label', 'title', 'alt', 'data-tooltip', 'data-title'];
  const SKIP_SELECTOR = [
    'script',
    'style',
    'noscript',
    'template',
    'code',
    'pre',
    'kbd',
    'samp',
    'math',
    'svg',
    'canvas',
    'iframe',
    'textarea',
    '[contenteditable="true"]',
    '[translate="no"]',
    '.notranslate',
    '.prose',
    '.markdown-body',
    '[class*="markdown"]',
    '[data-testid="model-card"]',
    '[data-testid="dataset-card"]',
    '[data-testid="space-card"]',
    '[data-hfcn-ignore]'
  ].join(',');

  const state = {
    enabled: true,
    translateAttributes: true,
    observer: null,
    timer: 0,
    pendingRoots: new Set(),
    textOriginals: new WeakMap(),
    touchedTextNodes: new Set(),
    attrOriginals: new WeakMap(),
    touchedAttrElements: new Set(),
    titleOriginal: '',
    translatedTitle: '',
    applying: false
  };

  init().catch((err) => console.error('[hfcn] init failed:', err));

  async function init() {
    const settings = await getSettings();
    applySettings(settings);
    installMessageHandlers();
    installStorageWatcher();
    installNavigationWatcher();
    runWhenReady(() => {
      if (state.enabled) translatePage('initial');
      startObserver();
    });
  }

  function getSettings() {
    return new Promise((resolve) => {
      try {
        api.storage.sync.get(DEFAULTS, resolve);
      } catch {
        resolve(DEFAULTS);
      }
    });
  }

  function applySettings(settings) {
    state.enabled = Boolean(settings.hfcn_enabled);
    state.translateAttributes = settings.hfcn_translate_attributes !== false;
  }

  function installMessageHandlers() {
    api.runtime.onMessage.addListener((message) => {
      if (message?.type === 'hfcn-refresh') {
        getSettings().then((settings) => {
          applySettings(settings);
          if (state.enabled) {
            translatePage('message');
          } else {
            restorePage();
          }
        });
      }
    });
  }

  function installStorageWatcher() {
    api.storage.onChanged?.addListener((changes, areaName) => {
      if (areaName !== 'sync') return;
      if (!changes.hfcn_enabled && !changes.hfcn_translate_attributes) return;
      if (changes.hfcn_enabled) state.enabled = Boolean(changes.hfcn_enabled.newValue);
      if (changes.hfcn_translate_attributes) {
        state.translateAttributes = changes.hfcn_translate_attributes.newValue !== false;
      }
      if (state.enabled) {
        translatePage('storage');
      } else {
        restorePage();
      }
    });
  }

  function installNavigationWatcher() {
    let lastUrl = location.href;
    const notify = () => {
      if (location.href === lastUrl) return;
      lastUrl = location.href;
      scheduleTranslate('navigation');
    };
    ['pushState', 'replaceState'].forEach((name) => {
      const original = history[name];
      history[name] = function (...args) {
        const result = original.apply(this, args);
        queueMicrotask(notify);
        return result;
      };
    });
    window.addEventListener('popstate', notify);
  }

  function runWhenReady(callback) {
    if (document.body) {
      callback();
      return;
    }
    document.addEventListener('DOMContentLoaded', callback, { once: true });
  }

  function startObserver() {
    if (state.observer || !document.body) return;
    state.observer = new MutationObserver((mutations) => {
      if (!state.enabled) return;
      if (state.applying) return;
      for (const mutation of mutations) {
        if (mutation.type === 'childList' && mutation.addedNodes.length) {
          for (const node of mutation.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.TEXT_NODE) {
              scheduleTranslateRoot(node);
            }
          }
          continue;
        }
        if (mutation.type === 'characterData') {
          withApplying(() => translateTextNode(mutation.target));
        }
        if (mutation.type === 'attributes') {
          withApplying(() => translateElementAttributes(mutation.target));
        }
      }
    });
    state.observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRIBUTES
    });
  }

  function scheduleTranslate(reason) {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = 0;
      translatePage(reason);
    }, 120);
  }

  function scheduleTranslateRoot(root) {
    if (!root || root === document.documentElement || root === document.body) {
      scheduleTranslate('root');
      return;
    }
    state.pendingRoots.add(root);
    if (!state.timer) {
      state.timer = setTimeout(() => {
        state.timer = 0;
        flushPendingRoots();
      }, 80);
    }
  }

  function flushPendingRoots() {
    if (!state.enabled || !state.pendingRoots.size) return;
    const roots = Array.from(state.pendingRoots);
    state.pendingRoots.clear();
    withApplying(() => {
      translateTitle();
      roots.forEach((root) => {
        if (!root.isConnected && root.nodeType !== Node.TEXT_NODE) return;
        traverse(root);
        translateSkippedFieldAttributes(root);
      });
    });
  }

  function translatePage() {
    if (!state.enabled || !document.body) return;
    withApplying(() => {
      document.documentElement.lang = HFCN_I18N.lang;
      translateTitle();
      traverse(document.body);
      translateSkippedFieldAttributes(document.body);
    });
  }

  function withApplying(callback) {
    if (state.applying) return callback();
    state.applying = true;
    try {
      return callback();
    } finally {
      setTimeout(() => {
        state.applying = false;
      }, 0);
    }
  }

  function traverse(root) {
    if (!root || shouldSkipNode(root)) return;
    if (root.nodeType === Node.TEXT_NODE) {
      translateTextNode(root);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    if (root.nodeType === Node.ELEMENT_NODE) translateElementAttributes(root);

    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      {
        acceptNode(node) {
          if (shouldSkipNode(node)) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      }
    );
    let node = walker.nextNode();
    while (node) {
      if (node.nodeType === Node.TEXT_NODE) {
        translateTextNode(node);
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        translateElementAttributes(node);
      }
      node = walker.nextNode();
    }
  }

  function shouldSkipNode(node) {
    if (!node) return true;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el) return true;
    return Boolean(el.closest(SKIP_SELECTOR));
  }

  function translateTextNode(node) {
    if (!node?.data || shouldSkipNode(node)) return;
    const original = state.textOriginals.get(node) || node.data;
    const translated = translateText(original);
    if (!translated || translated === original) return;
    if (!state.textOriginals.has(node)) state.textOriginals.set(node, original);
    state.touchedTextNodes.add(node);
    if (node.data !== translated) node.data = translated;
  }

  function translateSkippedFieldAttributes(root) {
    if (!state.translateAttributes || !root?.querySelectorAll) return;
    root.querySelectorAll('textarea[placeholder], textarea[aria-label], textarea[title]').forEach((el) => {
      translateElementAttributes(el, true);
    });
  }

  function translateElementAttributes(el, allowSkippedField = false) {
    if (!state.translateAttributes || !el || el.nodeType !== Node.ELEMENT_NODE) return;
    if (shouldSkipNode(el) && !allowSkippedField) return;
    for (const attr of ATTRIBUTES) {
      if (!el.hasAttribute(attr)) continue;
      const current = el.getAttribute(attr);
      if (!current) continue;
      const original = getOriginalAttr(el, attr, current);
      const translated = translateText(original);
      if (translated && translated !== original && current !== translated) {
        state.touchedAttrElements.add(el);
        el.setAttribute(attr, translated);
      }
    }

    if ((el.tagName === 'INPUT' || el.tagName === 'BUTTON') && isButtonLike(el) && el.value) {
      const original = getOriginalAttr(el, 'value', el.value);
      const translated = translateText(original);
      if (translated && translated !== original && el.value !== translated) {
        state.touchedAttrElements.add(el);
        el.value = translated;
      }
    }
  }

  function isButtonLike(el) {
    const type = (el.getAttribute('type') || '').toLowerCase();
    return el.tagName === 'BUTTON' || ['button', 'submit', 'reset'].includes(type);
  }

  function getOriginalAttr(el, attr, current) {
    let originals = state.attrOriginals.get(el);
    if (!originals) {
      originals = {};
      state.attrOriginals.set(el, originals);
    }
    if (!(attr in originals)) originals[attr] = current;
    return originals[attr];
  }

  function translateTitle() {
    if (!document.title) return;
    if (!state.titleOriginal || document.title !== state.translatedTitle) {
      state.titleOriginal = document.title;
      state.translatedTitle = '';
    }
    const source = state.titleOriginal;
    let translated = source.replace(/\s+[–-]\s+Hugging Face$/, (suffix) => suffix);
    const match = source.match(/^(.+?)\s+([–-])\s+Hugging Face$/);
    if (match) {
      const prefix = translatePlain(match[1]) || match[1];
      translated = `${prefix} ${match[2]} Hugging Face`;
    } else {
      translated = translateText(source) || source;
    }
    if (translated !== document.title) {
      state.translatedTitle = translated;
      document.title = translated;
    }
  }

  function translateText(text) {
    if (!text || /[\u4e00-\u9fff]/.test(text)) return null;
    if (!/[A-Za-z]/.test(text)) return null;
    const leading = text.match(/^\s*/)[0];
    const trailing = text.match(/\s*$/)[0];
    const body = text.slice(leading.length, text.length - trailing.length).replace(/\u00a0/g, ' ');
    const translated = translatePlain(body);
    return translated ? `${leading}${translated}${trailing}` : null;
  }

  function translatePlain(text) {
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized) return null;
    const exact = HFCN_I18N.static[normalized];
    if (exact) return exact;

    const optionalMatch = normalized.match(/^(.+?)\s+\(optional\)$/i);
    if (optionalMatch) {
      const label = HFCN_I18N.static[optionalMatch[1]] || optionalMatch[1];
      return `${label}（可选）`;
    }

    const actionThingMatch = normalized.match(/^(New|Create|Edit|Delete|Add)\s+(.+)$/i);
    if (actionThingMatch) {
      const actionMap = {
        New: '新建',
        Create: '创建',
        Edit: '编辑',
        Delete: '删除',
        Add: '添加'
      };
      const action = actionMap[toTitleCase(actionThingMatch[1])] || actionThingMatch[1];
      const thing = HFCN_I18N.static[actionThingMatch[2]] || HFCN_I18N.static[singularize(actionThingMatch[2])] || actionThingMatch[2];
      return `${action}${thing}`;
    }

    const noThingYetMatch = normalized.match(/^No\s+(.+?)\s+yet$/i);
    if (noThingYetMatch) {
      const thing = HFCN_I18N.static[noThingYetMatch[1]] || HFCN_I18N.static[singularize(noThingYetMatch[1])] || noThingYetMatch[1];
      return `暂无${thing}`;
    }

    const sortMatch = normalized.match(/^Sort:\s*(.+)$/);
    if (sortMatch) return `排序：${HFCN_I18N.sortValues[sortMatch[1]] || sortMatch[1]}`;

    const inboxMatch = normalized.match(/^Inbox\s*\((\d+)\)$/i);
    if (inboxMatch) return `收件箱 (${inboxMatch[1]})`;

    const countedSectionMatch = normalized.match(/^(Models|Datasets|Spaces|Collections|Papers|Posts|Organizations)\s+(\d[\d,.]*)$/i);
    if (countedSectionMatch) {
      const sectionName = HFCN_I18N.static[countedSectionMatch[1]] || countedSectionMatch[1];
      return `${sectionName} ${countedSectionMatch[2]}`;
    }

    const lastDaysMatch = normalized.match(/^last\s+(\d+)\s+days$/i);
    if (lastDaysMatch) return `最近 ${lastDaysMatch[1]} 天`;

    const updatedMatch = normalized.match(/^Updated\s+(.+)$/);
    if (updatedMatch) return `更新于${translateDuration(updatedMatch[1]) || updatedMatch[1]}`;

    const duration = translateDuration(normalized);
    if (duration) return duration;

    const itemMatch = normalized.match(/^(\d[\d,.]*)\s+items?$/i);
    if (itemMatch) return `${itemMatch[1]} 项`;

    const countedNounMatch = normalized.match(/^(\d[\d,.]*)\s+(models?|datasets?|spaces?|files?|folders?|commits?|discussions?|comments?|members?|organizations?|collections?|papers?|tokens?|endpoints?|likes?|downloads?)$/i);
    if (countedNounMatch) {
      const noun = HFCN_I18N.static[countedNounMatch[2]] || HFCN_I18N.static[singularize(countedNounMatch[2])] || countedNounMatch[2];
      return `${countedNounMatch[1]} 个${noun}`;
    }

    const plusOthers = normalized.match(/^\+(\d+)\s+others$/i);
    if (plusOthers) return `另有 ${plusOthers[1]} 个`;

    const spacesUsing = normalized.match(/^Spaces using\s+(.+)$/);
    if (spacesUsing) return `使用 ${spacesUsing[1]} 的 Spaces`;

    const collectionIncluding = normalized.match(/^Collection including\s+(.+)$/);
    if (collectionIncluding) return `收录 ${collectionIncluding[1]} 的合集`;

    const numberOfParams = normalized.match(/^Number of parameters in the model:\s+(.+)$/i);
    if (numberOfParams) return `模型参数量：${numberOfParams[1]}`;

    if (/^Filter models and display only those with inference enabled via Inference Providers/.test(normalized)) {
      return '通过推理服务商筛选并只显示已启用推理的模型。';
    }

    const useInstructions = normalized.match(/^Instructions to use\s+(.+)\s+with libraries, inference providers, notebooks, and local apps\./);
    if (useInstructions) {
      return `使用 ${useInstructions[1]} 的库、推理服务商、笔记本和本地应用说明。`;
    }

    const howToUse = normalized.match(/^How to use\s+(.+)\s+with\s+(.+):$/);
    if (howToUse) return `如何通过 ${howToUse[2]} 使用 ${howToUse[1]}：`;

    return null;
  }

  function singularize(text) {
    return String(text || '').replace(/ies$/i, 'y').replace(/s$/i, '');
  }

  function toTitleCase(text) {
    const value = String(text || '').toLowerCase();
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  function translateDuration(text) {
    const match = text.match(/^(about\s+)?(\d+|a|an)\s+(second|seconds|minute|minutes|hour|hours|day|days|week|weeks|month|months|year|years)\s+ago$/i);
    if (!match) return null;
    const approximate = match[1] ? '约 ' : '';
    const count = match[2].toLowerCase() === 'a' || match[2].toLowerCase() === 'an' ? '1' : match[2];
    const unit = HFCN_I18N.units[match[3].toLowerCase()] || match[3];
    return `${approximate}${count} ${unit}前`;
  }

  function restorePage() {
    withApplying(() => {
      for (const node of Array.from(state.touchedTextNodes)) {
        const original = state.textOriginals.get(node);
        if (original != null) node.data = original;
      }
      state.touchedTextNodes.clear();
      for (const el of Array.from(state.touchedAttrElements)) {
        const originals = state.attrOriginals.get(el);
        if (!originals) continue;
        for (const [attr, value] of Object.entries(originals)) {
          if (attr === 'value' && 'value' in el) {
            el.value = value;
          } else if (el.getAttribute(attr) !== value) {
            el.setAttribute(attr, value);
          }
        }
      }
      state.touchedAttrElements.clear();
      if (state.titleOriginal) document.title = state.titleOriginal;
      state.translatedTitle = '';
    });
  }
})();
