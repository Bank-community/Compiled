
/* Code Compiler – Minimal Multi-Format Code Editor & File Exporter (script.js)
 *
 * - 100% client-side, plain-text only: user code is NEVER executed or uploaded.
 * - Wired for the minimal index.html: compact format row + More dropdown (Markdown & Custom),
 *   conditional Custom extension bar, conditional safe Markdown preview, Dark Mode, and PWA hooks.
 */
(() => {
  'use strict';

  /* ==========================================================================
     1. CONFIGURATION & CONSTANTS
     ========================================================================== */
  const SW_PATH = './sw.js';
  const SW_SCOPE = './';

  const LANGS = {
    html:   { ext: 'html', label: 'HTML' },
    css:    { ext: 'css',  label: 'CSS' },
    js:     { ext: 'js',   label: 'JavaScript' },
    txt:    { ext: 'txt',  label: 'Plain Text' },
    md:     { ext: 'md',   label: 'Markdown' },
    custom: { ext: '',     label: 'Custom Format' }
  };

  const KNOWN_EXT_MAP = {
    htm: 'html', html: 'html',
    css: 'css',
    js: 'js', mjs: 'js',
    txt: 'txt',
    md: 'md', markdown: 'md'
  };

  const COMMON_CUSTOM_EXTS = new Set([
    'json', 'xml', 'csv', 'yaml', 'yml', 'sql', 'log', 'py', 'java',
    'ts', 'jsx', 'tsx', 'sh', 'bash', 'env', 'ini', 'toml', 'php',
    'rb', 'go', 'rs', 'c', 'cpp', 'h', 'hpp', 'svg', 'conf', 'cfg'
  ]);

  const BAD_FILENAME_CHARS = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"\/\\|?*]/g;
  const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  const VALID_CUSTOM_EXT_RE = /^[a-z0-9][a-z0-9_-]{0,14}$/;
  const KNOWN_EXT_TAIL_RE = /\.(html?|css|m?js|txt|md|markdown)$/i;

  const BIG_BYTES = 5 * 1024 * 1024;
  const FAST_SIZE_LIMIT = 200000;
  const MD_PREVIEW_MAX_CHARS = 250000;
  const BLOB_REVOKE_MS = 30000;
  const DOWNLOAD_LOCK_MS = 1200;
  const HISTORY_MAX_NORMAL = 80;
  const HISTORY_MAX_LARGE = 4;
  const HISTORY_LARGE_THRESHOLD = 2 * 1024 * 1024;

  /* ==========================================================================
     2. DOM ELEMENT REFERENCES
     ========================================================================== */
  const $ = (id) => document.getElementById(id);

  const code = $('code');
  const gutter = $('gutter');
  const fname = $('fname');
  const pasteBtn = $('pasteBtn');
  const pasteLbl = $('pasteLbl');
  const openBtn = $('openBtn');
  const dlBtn = $('dlBtn');
  const selBtn = $('selBtn');
  const copyBtn = $('copyBtn');
  const undoBtn = $('undoBtn');
  const redoBtn = $('redoBtn');
  const clearBtn = $('clearBtn');
  const step2 = $('step2');
  const step3 = $('step3');
  const stLines = $('stLines');
  const stChars = $('stChars');
  const stSize = $('stSize');
  const preview = $('preview');
  const statusEl = $('status');
  const langHint = $('langHint');
  const toastEl = $('toast');
  const dlg = $('dlg');
  const dlgT = $('dlgT');
  const dlgM = $('dlgM');
  const radios = [...document.querySelectorAll('input[name="lang"]')];

  // Compact More menu & conditional format controls
  const moreFmtBtn = $('moreFmtBtn');
  const moreFmtLbl = $('moreFmtLbl');
  const moreFmtMenu = $('moreFmtMenu');
  const selectMdBtn = $('selectMdBtn');
  const selectCustomBtn = $('selectCustomBtn');
  const customExtBar = $('customExtBar');
  const customExtInput = $('customExt');
  const mdPreviewBar = $('mdPreviewBar');
  const mdPreviewToggle = $('mdPreviewToggle');
  const mdPreviewPane = $('mdPreviewPane');

  // Header & PWA controls
  const themeToggleBtn = $('themeToggleBtn');
  const themeBtnLbl = $('themeBtnLbl');
  const installAppBtn = $('installAppBtn');
  const swUpdateBanner = $('swUpdateBanner');
  const swReloadBtn = $('swReloadBtn');

  if (!code || !gutter || !fname || !dlBtn) return;

  /* ==========================================================================
     3. STATE
     ========================================================================== */
  let lang = '';
  let customExt = '';
  let userPicked = false;
  let locked = false;
  let tabTrap = true;
  let mdPreviewVisible = false;

  let lastLines = 1;
  let gutterArr = ['1'];
  let rafId = 0;
  let toastTimer = 0;
  let sizeTimer = 0;
  let typingSuggestTimer = 0;
  let mdPreviewTimer = 0;
  let historyTimer = 0;

  const history = {
    stack: [{ value: code.value || '', start: 0, end: 0 }],
    index: 0
  };

  let deferredInstallPrompt = null;
  let waitingWorker = null;
  let swRefreshing = false;

  /* ==========================================================================
     4. UTILITIES
     ========================================================================== */
  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function scrollToElement(el) {
    if (!el || typeof el.scrollIntoView !== 'function') return;
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start'
    });
  }

  function utf8ByteLength(str) {
    let bytes = 0;
    for (let i = 0, len = str.length; i < len; i++) {
      const c = str.charCodeAt(i);
      if (c < 0x80) {
        bytes += 1;
      } else if (c < 0x800) {
        bytes += 2;
      } else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < len) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          bytes += 4;
          i++;
        } else {
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  function fmtSize(b) {
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1048576).toFixed(2) + ' MB';
  }

  function countLines(v) {
    if (!v) return 0;
    let n = 1;
    for (let i = v.indexOf('\n'); i !== -1; i = v.indexOf('\n', i + 1)) n++;
    return n;
  }

  function toast(msg, type = 'info') {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.className = 'show ' + type;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.className = '';
    }, 3400);
  }

  function confirmBox(title, msg) {
    if (!dlg || !dlgT || !dlgM) return Promise.resolve(true);

    dlgT.textContent = title;
    dlgM.textContent = msg;
    dlg.returnValue = '';

    if (typeof dlg.showModal === 'function') {
      return new Promise((resolve) => {
        dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
        try {
          if (dlg.open) dlg.close();
          dlg.showModal();
        } catch (err) {
          resolve(false);
        }
      });
    }

    return new Promise((resolve) => {
      dlg.setAttribute('open', '');
      dlg.style.position = 'fixed';
      dlg.style.top = '50%';
      dlg.style.left = '50%';
      dlg.style.transform = 'translate(-50%, -50%)';
      dlg.style.zIndex = '100';

      const onClick = (e) => {
        const btn = e.target.closest('button[value]');
        if (!btn) return;
        e.preventDefault();
        dlg.removeEventListener('click', onClick);
        dlg.removeAttribute('open');
        resolve(btn.value === 'ok');
      };
      dlg.addEventListener('click', onClick);
    });
  }

  function reveal() {
    if (step2) step2.hidden = false;
    if (step3) step3.hidden = false;
  }

  /* ==========================================================================
     5. HYBRID UNDO / REDO HISTORY STACK
     ========================================================================== */
  function maxHistoryFor(text) {
    return text.length > HISTORY_LARGE_THRESHOLD ? HISTORY_MAX_LARGE : HISTORY_MAX_NORMAL;
  }

  function updateHistoryButtons() {
    if (undoBtn) undoBtn.setAttribute('aria-disabled', String(history.index <= 0));
    if (redoBtn) redoBtn.setAttribute('aria-disabled', String(history.index >= history.stack.length - 1));
  }

  function pushHistory(force = false) {
    const val = code.value;
    const current = history.stack[history.index];
    if (!force && current && current.value === val) return;

    if (history.index < history.stack.length - 1) {
      history.stack.length = history.index + 1;
    }

    history.stack.push({
      value: val,
      start: code.selectionStart || 0,
      end: code.selectionEnd || 0
    });

    const limit = maxHistoryFor(val);
    if (history.stack.length > limit) {
      history.stack.splice(0, history.stack.length - limit);
    }
    history.index = history.stack.length - 1;
    updateHistoryButtons();
  }

  function scheduleHistorySnapshot() {
    clearTimeout(historyTimer);
    historyTimer = setTimeout(() => pushHistory(false), 350);
  }

  function applyHistoryEntry(entry) {
    clearTimeout(historyTimer);
    code.value = entry.value;
    code.focus();
    const len = code.value.length;
    try {
      code.setSelectionRange(Math.min(entry.start, len), Math.min(entry.end, len));
    } catch (err) {}
    updateHistoryButtons();
    onInput();
  }

  function performUndo() {
    clearTimeout(historyTimer);
    const cur = history.stack[history.index];
    if (cur && cur.value !== code.value) pushHistory(true);
    if (history.index <= 0) {
      toast('Nothing to undo.', 'info');
      return;
    }
    history.index--;
    applyHistoryEntry(history.stack[history.index]);
  }

  function performRedo() {
    clearTimeout(historyTimer);
    if (history.index >= history.stack.length - 1) {
      toast('Nothing to redo.', 'info');
      return;
    }
    history.index++;
    applyHistoryEntry(history.stack[history.index]);
  }

  /* ==========================================================================
     6. EDITOR: GUTTER, STATS & INPUT
     ========================================================================== */
  function syncGutter(shown) {
    if (shown === lastLines) return;

    if (shown > lastLines) {
      const addedCount = shown - lastLines;
      const added = new Array(addedCount);
      for (let i = 0; i < addedCount; i++) {
        const lineNum = String(lastLines + i + 1);
        added[i] = lineNum;
        gutterArr.push(lineNum);
      }
      if (lastLines >= 500 && addedCount <= 100) {
        gutter.append(document.createTextNode('\n' + added.join('\n')));
      } else {
        gutter.textContent = gutterArr.join('\n');
      }
    } else {
      gutterArr.length = shown;
      gutter.textContent = gutterArr.join('\n');
    }

    lastLines = shown;
    gutter.style.minWidth = (String(shown).length + 2) + 'ch';
  }

  function updateSizeStat(v) {
    if (!stSize) return;
    clearTimeout(sizeTimer);

    if (v.length <= FAST_SIZE_LIMIT) {
      stSize.textContent = fmtSize(utf8ByteLength(v));
      return;
    }

    stSize.textContent = '~' + fmtSize(v.length);
    sizeTimer = setTimeout(() => {
      stSize.textContent = fmtSize(utf8ByteLength(code.value));
    }, 180);
  }

  function onInput() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      const v = code.value;
      const lines = countLines(v);
      const shown = Math.max(lines, 1);

      syncGutter(shown);
      gutter.scrollTop = code.scrollTop;

      if (stLines) stLines.textContent = lines.toLocaleString();
      if (stChars) stChars.textContent = v.length.toLocaleString();
      updateSizeStat(v);

      refresh();
      if (mdPreviewVisible) scheduleMarkdownPreview();
    });
  }

  function setCode(text, recordHistory = true) {
    if (recordHistory) {
      clearTimeout(historyTimer);
      pushHistory(false);
    }
    code.value = text;
    code.scrollTop = 0;
    code.scrollLeft = 0;
    if (recordHistory) pushHistory(true);
    onInput();
  }

  function keepCaretVisible() {
    const before = code.value.slice(0, code.selectionStart);
    const currentLine = countLines(before);
    const lh = parseFloat(getComputedStyle(code).lineHeight) || 22;
    const caretY = currentLine * lh;
    if (caretY > code.scrollTop + code.clientHeight - lh * 2) {
      code.scrollTop = Math.max(0, caretY - code.clientHeight + lh * 2);
      gutter.scrollTop = code.scrollTop;
    }
  }

  function insertText(t) {
    pushHistory(false);
    code.focus();
    let inserted = false;
    try {
      inserted = typeof document.execCommand === 'function' && document.execCommand('insertText', false, t);
    } catch (err) {
      inserted = false;
    }
    if (!inserted) {
      code.setRangeText(t, code.selectionStart, code.selectionEnd, 'end');
      keepCaretVisible();
      onInput();
    }
    pushHistory(true);
  }

  code.addEventListener('input', () => {
    onInput();
    scheduleHistorySnapshot();
    if (!userPicked) {
      clearTimeout(typingSuggestTimer);
      typingSuggestTimer = setTimeout(() => {
        if (!userPicked && code.value.trim().length >= 8) autoSuggest();
      }, 450);
    }
  });

  code.addEventListener('scroll', () => {
    gutter.scrollTop = code.scrollTop;
  });

  code.addEventListener('blur', () => {
    tabTrap = true;
    clearTimeout(historyTimer);
    pushHistory(false);
  });

  code.addEventListener('paste', () => {
    setTimeout(() => {
      pushHistory(true);
      autoSuggest();
    }, 0);
  });

  code.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      tabTrap = false;
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        performUndo();
        return;
      }
      if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        performRedo();
        return;
      }
    }

    if (e.key === 'Tab' && tabTrap && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      insertText('\t');
    }
  });

  code.addEventListener('beforeinput', (e) => {
    if (e.inputType !== 'insertLineBreak') return;
    e.preventDefault();
    const v = code.value;
    const s = code.selectionStart;
    const lineStart = v.lastIndexOf('\n', s - 1) + 1;
    const indent = v.slice(lineStart, s).match(/^[ \t]*/)[0];
    const opens = s > 0 && '{[('.includes(v[s - 1]);
    insertText('\n' + indent + (opens ? '\t' : ''));
  });

  /* ==========================================================================
     7. FORMAT SELECTION, MORE DROPDOWN & FILENAME SANITIZATION
     ========================================================================== */
  function cleanCustomExt(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/^\.+/, '')
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 15);
  }

  function isValidCustomExt(ext) {
    return VALID_CUSTOM_EXT_RE.test(ext);
  }

  function cleanName(raw) {
    let n = String(raw || '').replace(BAD_FILENAME_CHARS, '').trim();
    n = n.replace(/^[. \u00a0]+/, '');

    const activeCustomRe = (lang === 'custom' && isValidCustomExt(customExt))
      ? new RegExp('\\.' + escapeRegExp(customExt) + '$', 'i')
      : null;

    let prev;
    do {
      prev = n;
      n = n.replace(/[. \u00a0]+$/, '');
      n = n.replace(KNOWN_EXT_TAIL_RE, '');
      if (activeCustomRe) n = n.replace(activeCustomRe, '');
    } while (n !== prev);

    return n.replace(/^[. \u00a0]+/, '').slice(0, 100);
  }

  function isWindowsReservedName(name) {
    if (!name) return false;
    const baseSegment = name.split('.')[0];
    return WINDOWS_RESERVED_RE.test(name) || WINDOWS_RESERVED_RE.test(baseSegment);
  }

  function detectExtFromName(raw) {
    const trimmed = String(raw || '').replace(BAD_FILENAME_CHARS, '').trim().replace(/[. \u00a0]+$/, '');
    const m = trimmed.match(/\.([a-z0-9_-]{1,15})$/i);
    if (!m) return null;

    const ext = m[1].toLowerCase();
    if (KNOWN_EXT_MAP[ext]) return { lang: KNOWN_EXT_MAP[ext], customExt: '' };
    if (COMMON_CUSTOM_EXTS.has(ext) && isValidCustomExt(ext)) return { lang: 'custom', customExt: ext };
    return null;
  }

  function sniff(text) {
    const s = text.trimStart().slice(0, 4000);
    if (!s) return '';

    if (/^<(!doctype\s+html|!--|html\b|head\b|body\b|div\b|section\b|main\b|header\b|footer\b|article\b|nav\b|form\b|table\b|svg\b|script\b|style\b|link\b|meta\b|h[1-6]\b|p\b|ul\b|ol\b|a\b|span\b)/i.test(s)) {
      return 'html';
    }
    if (/^<[a-z][\w-]*(\s[^>]*)?>[\s\S]*<\/[a-z][\w-]*>/i.test(s)) return 'html';

    const noBlockComments = s.replace(/\/\*[\s\S]*?\*\//g, ' ').trimStart();
    const looksLikeJson = /^\s*[\[{]/.test(noBlockComments);
    const hasCssAtRule = /(^|\n)\s*@(media|import|keyframes|font-face|supports|layer|charset|container)\b/i.test(noBlockComments);
    const hasCssBlock = !looksLikeJson && /(^|\n)\s*(:root|[.#]?[a-zA-Z*][\w\-:,.\s>+~[\]="']*)\{\s*([a-z-]+\s*:\s*[^;{}]+;|\s*--[a-z0-9-]+\s*:)/i.test(noBlockComments);
    if (hasCssAtRule || hasCssBlock) {
      if (!/\b(function\s*\w*\s*\(|(?:const|let|var)\s+[\w$]+\s*=|=>|import\s+.+\s+from\s+|export\s+)/.test(noBlockComments)) {
        return 'css';
      }
    }

    if (
      /\b(function\s*[\w$]*\s*\(|(?:const|let|var)\s+[\w$[{]+\s*[=;,]|import\s[^\n]*\sfrom\s|export\s+(?:default|const|let|function|class|async)|class\s+\w+\s*(?:extends\s+\w+\s*)?\{|console\.\w+\s*\(|document\.\w+|window\.\w+|addEventListener\s*\(|fetch\s*\(|JSON\.(?:parse|stringify)\s*\(|require\s*\(|=>)/.test(noBlockComments)
    ) {
      return 'js';
    }

    if (
      /(^|\n)#{1,6}\s+\S/.test(s) &&
      (/(^|\n)```/.test(s) || /\[[^\]]+\]\(https?:\/\/[^)]+\)/.test(s) || /(^|\n)[-*+]\s+\S/.test(s) || /\*\*[^*\n]+\*\*/.test(s))
    ) {
      return 'md';
    }
    if (/(^|\n)```[a-z0-9_-]*\n[\s\S]*?\n```/.test(s)) return 'md';

    return 'txt';
  }

  function closeMoreMenu() {
    if (moreFmtMenu) moreFmtMenu.hidden = true;
    if (moreFmtBtn) moreFmtBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleMoreMenu() {
    if (!moreFmtMenu || !moreFmtBtn) return;
    const willOpen = moreFmtMenu.hidden;
    moreFmtMenu.hidden = !willOpen;
    moreFmtBtn.setAttribute('aria-expanded', String(willOpen));
  }

  function syncFormatVisuals() {
    radios.forEach((r) => {
      r.checked = r.value === lang;
    });

    const isMd = lang === 'md';
    const isCustom = lang === 'custom';
    const isMoreActive = isMd || isCustom;

    if (moreFmtBtn) moreFmtBtn.classList.toggle('active', isMoreActive);
    if (moreFmtLbl) {
      if (isMd) {
        moreFmtLbl.textContent = 'MD';
      } else if (isCustom) {
        moreFmtLbl.textContent = isValidCustomExt(customExt) ? '.' + customExt : 'Custom';
      } else {
        moreFmtLbl.textContent = 'More';
      }
    }

    if (selectMdBtn) selectMdBtn.setAttribute('aria-checked', String(isMd));
    if (selectCustomBtn) selectCustomBtn.setAttribute('aria-checked', String(isCustom));

    // Show Custom extension bar ONLY when Custom is selected
    if (customExtBar) customExtBar.hidden = !isCustom;

    // Show Markdown preview bar ONLY when Markdown is selected
    if (mdPreviewBar) mdPreviewBar.hidden = !isMd;
    if (!isMd && mdPreviewVisible) {
      mdPreviewVisible = false;
      if (mdPreviewPane) mdPreviewPane.hidden = true;
      if (mdPreviewToggle) {
        mdPreviewToggle.textContent = 'Show Preview';
        mdPreviewToggle.setAttribute('aria-expanded', 'false');
      }
    }
  }

  function selectLang(key, picked, nextCustomExt) {
    if (!LANGS[key]) return;
    lang = key;
    if (typeof nextCustomExt === 'string') {
      customExt = cleanCustomExt(nextCustomExt);
      if (customExtInput && customExtInput.value !== customExt) {
        customExtInput.value = customExt;
      }
    }
    if (picked) userPicked = true;
    syncFormatVisuals();
    refresh();
  }

  function autoSuggest() {
    if (userPicked) return;

    const fromName = detectExtFromName(fname.value);
    if (fromName) {
      selectLang(fromName.lang, false, fromName.lang === 'custom' ? fromName.customExt : undefined);
      if (langHint) {
        langHint.textContent = fromName.lang === 'custom'
          ? 'Custom format .' + fromName.customExt + ' selected from filename.'
          : LANGS[fromName.lang].label + ' selected from filename.';
      }
      return;
    }

    const guessed = sniff(code.value);
    if (guessed && LANGS[guessed]) {
      selectLang(guessed, false);
      if (langHint) langHint.textContent = LANGS[guessed].label + ' detected automatically.';
    }
  }

  if (moreFmtBtn) {
    moreFmtBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleMoreMenu();
    });
  }

  document.addEventListener('click', (e) => {
    if (!moreFmtMenu || moreFmtMenu.hidden) return;
    if (moreFmtMenu.contains(e.target) || (moreFmtBtn && moreFmtBtn.contains(e.target))) return;
    closeMoreMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && moreFmtMenu && !moreFmtMenu.hidden) {
      closeMoreMenu();
      if (moreFmtBtn) moreFmtBtn.focus();
    }
  });

  if (selectMdBtn) {
    selectMdBtn.addEventListener('click', () => {
      selectLang('md', true);
      closeMoreMenu();
      if (langHint) langHint.textContent = 'Markdown (.md) selected.';
    });
  }

  if (selectCustomBtn) {
    selectCustomBtn.addEventListener('click', () => {
      selectLang('custom', true, customExtInput ? customExtInput.value : customExt);
      closeMoreMenu();
      if (langHint) langHint.textContent = 'Custom format selected.';
      if (customExtInput) customExtInput.focus();
    });
  }

  if (customExtInput) {
    customExtInput.addEventListener('input', () => {
      const pos = customExtInput.selectionStart || 0;
      const rawBefore = customExtInput.value.slice(0, pos);
      const cleanedBefore = cleanCustomExt(rawBefore);
      const cleaned = cleanCustomExt(customExtInput.value);

      if (cleaned !== customExtInput.value) {
        customExtInput.value = cleaned;
        const nextPos = Math.min(cleanedBefore.length, cleaned.length);
        try {
          customExtInput.setSelectionRange(nextPos, nextPos);
        } catch (err) {}
      }

      customExt = cleaned;
      selectLang('custom', true, cleaned);
    });
  }

  radios.forEach((r) => {
    r.addEventListener('change', () => {
      if (!r.checked) return;
      closeMoreMenu();
      selectLang(r.value, true);
      if (langHint) langHint.textContent = LANGS[r.value].label + ' selected.';
    });
  });

  fname.addEventListener('input', () => {
    const start = fname.selectionStart || 0;
    const rawBefore = fname.value.slice(0, start);
    const cleanedBefore = rawBefore.replace(BAD_FILENAME_CHARS, '');
    const cleaned = fname.value.replace(BAD_FILENAME_CHARS, '');

    if (cleaned !== fname.value) {
      fname.value = cleaned;
      const newPos = Math.min(cleanedBefore.length, cleaned.length);
      try {
        fname.setSelectionRange(newPos, newPos);
      } catch (err) {}
    }

    autoSuggest();
    refresh();
  });

  fname.addEventListener('blur', () => {
    autoSuggest();
    fname.value = cleanName(fname.value);
    refresh();
  });

  /* ==========================================================================
     8. VALIDATION & PREVIEW
     ========================================================================== */
  function activeExtension() {
    if (!lang || !LANGS[lang]) return '';
    if (lang === 'custom') return isValidCustomExt(customExt) ? customExt : '';
    return LANGS[lang].ext;
  }

  function problem() {
    if (!code.value.trim()) return 'Add some code first.';
    const cleaned = cleanName(fname.value);
    if (!cleaned) return 'Enter a file name.';
    if (isWindowsReservedName(cleaned)) return 'Reserved Windows filename. Choose another name.';
    if (!lang) return 'Select a format.';
    if (lang === 'custom' && !isValidCustomExt(customExt)) return 'Enter a valid custom extension (e.g. json, py).';
    return '';
  }

  function finalName() {
    const cleaned = cleanName(fname.value);
    const ext = activeExtension();
    if (!cleaned || !ext || isWindowsReservedName(cleaned)) return '';
    return cleaned + '.' + ext;
  }

  function refresh() {
    const name = finalName();
    const p = problem();

    if (preview) preview.textContent = name || '—';

    if (statusEl) {
      if (locked) {
        statusEl.textContent = 'Preparing download…';
        statusEl.className = 'status';
      } else {
        statusEl.textContent = p || 'Ready';
        statusEl.className = 'status' + (p ? '' : ' ready');
      }
    }

    dlBtn.setAttribute('aria-disabled', String(!!p || locked));
  }

  /* ==========================================================================
     9. SAFE MARKDOWN PREVIEW (100% DOM API, ZERO innerHTML)
     ========================================================================== */
  function isSafeHref(url) {
    try {
      const parsed = new URL(url, window.location.href);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
    } catch (err) {
      return false;
    }
  }

  function appendInlineMarkdown(parent, text) {
    const tokenRe = /(`[^`]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\(([^)\s]+)\))/g;
    let lastIndex = 0;
    let match;

    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parent.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }
      const token = match[0];

      if (token.startsWith('`') && token.endsWith('`')) {
        const el = document.createElement('code');
        el.textContent = token.slice(1, -1);
        el.style.fontFamily = 'var(--mono)';
        el.style.fontSize = '0.88em';
        el.style.padding = '1px 5px';
        el.style.borderRadius = '5px';
        el.style.background = 'var(--bg-subtle)';
        parent.appendChild(el);
      } else if (token.startsWith('**') && token.endsWith('**')) {
        const el = document.createElement('strong');
        el.textContent = token.slice(2, -2);
        parent.appendChild(el);
      } else if (token.startsWith('*') && token.endsWith('*')) {
        const el = document.createElement('em');
        el.textContent = token.slice(1, -1);
        parent.appendChild(el);
      } else if (token.startsWith('[')) {
        const sep = token.indexOf('](');
        const label = token.slice(1, sep);
        const href = match[2] || '';
        if (isSafeHref(href)) {
          const a = document.createElement('a');
          a.textContent = label;
          a.href = href;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.style.color = 'var(--ac)';
          parent.appendChild(a);
        } else {
          parent.appendChild(document.createTextNode(token));
        }
      }
      lastIndex = tokenRe.lastIndex;
    }

    if (lastIndex < text.length) {
      parent.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
  }

  function renderMarkdownPreview() {
    if (!mdPreviewPane || !mdPreviewVisible) return;
    mdPreviewPane.textContent = '';

    const raw = code.value;
    if (!raw.trim()) {
      const empty = document.createElement('p');
      empty.textContent = 'Type Markdown in the editor to preview it here.';
      empty.style.margin = '0';
      empty.style.color = 'var(--mut)';
      mdPreviewPane.appendChild(empty);
      return;
    }

    if (raw.length > MD_PREVIEW_MAX_CHARS) {
      const note = document.createElement('p');
      note.textContent = 'Preview paused for files over ' + fmtSize(MD_PREVIEW_MAX_CHARS) + '.';
      note.style.margin = '0';
      note.style.color = 'var(--warn)';
      mdPreviewPane.appendChild(note);
      return;
    }

    const lines = raw.replace(/\r\n?/g, '\n').split('\n');
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }

      if (/^```/.test(line.trim())) {
        const codeLines = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i].trim())) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++;
        const pre = document.createElement('pre');
        pre.style.margin = '8px 0';
        pre.style.padding = '10px 12px';
        pre.style.borderRadius = '8px';
        pre.style.background = 'var(--bg-subtle)';
        pre.style.overflowX = 'auto';
        pre.style.fontFamily = 'var(--mono)';
        pre.style.fontSize = '0.84rem';
        const cEl = document.createElement('code');
        cEl.textContent = codeLines.join('\n');
        pre.appendChild(cEl);
        mdPreviewPane.appendChild(pre);
        continue;
      }

      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line.trim())) {
        const hr = document.createElement('hr');
        hr.style.border = '0';
        hr.style.borderTop = '1px solid var(--line)';
        hr.style.margin = '12px 0';
        mdPreviewPane.appendChild(hr);
        i++;
        continue;
      }

      const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const h = document.createElement('div');
        h.setAttribute('role', 'heading');
        h.setAttribute('aria-level', String(Math.min(level + 1, 6)));
        h.style.fontWeight = '750';
        h.style.margin = '8px 0 4px';
        h.style.fontSize = Math.max(0.92, 1.3 - level * 0.08) + 'rem';
        appendInlineMarkdown(h, hMatch[2].trim());
        mdPreviewPane.appendChild(h);
        i++;
        continue;
      }

      if (/^>\s?/.test(line)) {
        const bq = document.createElement('blockquote');
        bq.style.margin = '6px 0';
        bq.style.padding = '6px 10px';
        bq.style.borderLeft = '3px solid var(--ac)';
        bq.style.background = 'var(--bg-subtle)';
        const parts = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          parts.push(lines[i].replace(/^>\s?/, ''));
          i++;
        }
        appendInlineMarkdown(bq, parts.join(' '));
        mdPreviewPane.appendChild(bq);
        continue;
      }

      if (/^[-*+]\s+/.test(line.trim())) {
        const ul = document.createElement('ul');
        ul.style.margin = '6px 0';
        ul.style.paddingLeft = '20px';
        while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
          const li = document.createElement('li');
          appendInlineMarkdown(li, lines[i].trim().replace(/^[-*+]\s+/, ''));
          ul.appendChild(li);
          i++;
        }
        mdPreviewPane.appendChild(ul);
        continue;
      }

      if (/^\d+\.\s+/.test(line.trim())) {
        const ol = document.createElement('ol');
        ol.style.margin = '6px 0';
        ol.style.paddingLeft = '22px';
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          const li = document.createElement('li');
          appendInlineMarkdown(li, lines[i].trim().replace(/^\d+\.\s+/, ''));
          ol.appendChild(li);
          i++;
        }
        mdPreviewPane.appendChild(ol);
        continue;
      }

      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6}\s|```|>\s?|[-*+]\s|\d+\.\s|(\*{3,}|-{3,}|_{3,})\s*$)/.test(lines[i].trim())
      ) {
        pLines.push(lines[i]);
        i++;
      }
      const p = document.createElement('p');
      p.style.margin = '6px 0';
      appendInlineMarkdown(p, pLines.join(' '));
      mdPreviewPane.appendChild(p);
    }
  }

  function scheduleMarkdownPreview() {
    clearTimeout(mdPreviewTimer);
    mdPreviewTimer = setTimeout(renderMarkdownPreview, 180);
  }

  if (mdPreviewToggle && mdPreviewPane) {
    mdPreviewToggle.addEventListener('click', () => {
      mdPreviewVisible = !mdPreviewVisible;
      mdPreviewPane.hidden = !mdPreviewVisible;
      mdPreviewToggle.textContent = mdPreviewVisible ? 'Hide Preview' : 'Show Preview';
      mdPreviewToggle.setAttribute('aria-expanded', String(mdPreviewVisible));
      if (mdPreviewVisible) renderMarkdownPreview();
    });
  }

  /* ==========================================================================
     10. PRIMARY ACTIONS: START EDITING & PASTE CODE
     ========================================================================== */
  function openEditor() {
    reveal();
    requestAnimationFrame(() => {
      scrollToElement(step2);
      try {
        code.focus({ preventScroll: true });
      } catch (err) {
        code.focus();
      }
    });
  }

  function clipboardMessage(err) {
    if (!window.isSecureContext) return 'Clipboard needs HTTPS or localhost. Tap Start Editing to paste manually.';
    if (err && err.name === 'NotAllowedError') return 'Clipboard permission denied. Tap Start Editing to paste manually.';
    return 'Clipboard unavailable. Tap Start Editing to paste manually.';
  }

  async function pasteFromClipboard() {
    if (!pasteBtn || pasteBtn.classList.contains('busy')) return;
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      toast(clipboardMessage(), 'warn');
      return;
    }

    pasteBtn.classList.add('busy');
    if (pasteLbl) pasteLbl.textContent = 'Reading…';

    let text;
    try {
      text = await navigator.clipboard.readText();
    } catch (err) {
      toast(clipboardMessage(err), 'warn');
      return;
    } finally {
      pasteBtn.classList.remove('busy');
      if (pasteLbl) pasteLbl.textContent = 'Paste Code';
    }

    if (!text) return toast('Clipboard is empty.', 'warn');
    if (!text.trim()) return toast('Clipboard contains only whitespace.', 'warn');

    if (code.value.length) {
      const ok = await confirmBox('Replace existing code?', 'Pasting will replace the current code (you can still Undo).');
      if (!ok) return;
    }

    setCode(text, true);
    reveal();
    userPicked = false;
    autoSuggest();

    const lines = countLines(text);
    const bytes = utf8ByteLength(text);
    if (bytes > BIG_BYTES) {
      toast('Pasted ' + lines.toLocaleString() + ' lines (' + fmtSize(bytes) + '). Large files may feel slower.', 'warn');
    } else {
      toast('Pasted ' + lines.toLocaleString() + ' lines (' + fmtSize(bytes) + ').', 'ok');
    }

    requestAnimationFrame(() => scrollToElement(step2));
  }

  if (openBtn) openBtn.addEventListener('click', openEditor);
  if (pasteBtn) pasteBtn.addEventListener('click', pasteFromClipboard);

  /* ==========================================================================
     11. TOOLBAR CONTROLS
     ========================================================================== */
  if (selBtn) {
    selBtn.addEventListener('click', () => {
      if (!code.value) return toast('Editor is empty.', 'err');
      code.focus();
      code.select();
      try { code.setSelectionRange(0, code.value.length); } catch (err) {}
    });
  }

  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      if (!code.value) return toast('Nothing to copy.', 'err');
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(code.value);
          toast('Code copied.', 'ok');
          return;
        }
        throw new Error('Unavailable');
      } catch (err) {
        const s = code.selectionStart, e = code.selectionEnd;
        const top = code.scrollTop, left = code.scrollLeft;
        code.focus();
        code.select();
        let ok = false;
        try { ok = typeof document.execCommand === 'function' && document.execCommand('copy'); } catch (ex) {}
        try { code.setSelectionRange(s, e); } catch (ex) {}
        code.scrollTop = top;
        code.scrollLeft = left;
        toast(ok ? 'Code copied.' : 'Copy failed. Use Select All.', ok ? 'ok' : 'err');
      }
    });
  }

  if (undoBtn) undoBtn.addEventListener('click', performUndo);
  if (redoBtn) redoBtn.addEventListener('click', performRedo);

  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      if (!code.value) return toast('Editor is already empty.', 'info');
      const ok = await confirmBox('Clear all code?', 'You can tap Undo to restore it.');
      if (!ok) return;

      setCode('', true);
      if (!userPicked && !detectExtFromName(fname.value)) {
        lang = '';
        syncFormatVisuals();
        refresh();
      }
      toast('Editor cleared.', 'ok');
    });
  }

  /* ==========================================================================
     12. LOCAL FILE DOWNLOAD
     ========================================================================== */
  function download() {
    if (locked) return;
    const p = problem();
    if (p) return toast(p, 'err');

    locked = true;
    refresh();

    const name = finalName();
    try {
      const blob = new Blob([code.value], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();

      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, BLOB_REVOKE_MS);

      toast('Downloading: ' + name, 'ok');
    } catch (err) {
      toast('Download failed. Try Copy instead.', 'err');
    }

    setTimeout(() => {
      locked = false;
      refresh();
    }, DOWNLOAD_LOCK_MS);
  }

  dlBtn.addEventListener('click', download);

  /* ==========================================================================
     13. DARK / LIGHT THEME TOGGLE
     ========================================================================== */
  function initThemeToggle() {
    if (!themeToggleBtn) return;

    const THEME_KEY = 'cc_theme';
    const metaTheme = document.querySelector('meta[name="theme-color"]');

    function readSavedTheme() {
      try {
        const val = localStorage.getItem(THEME_KEY);
        return val === 'dark' || val === 'light' ? val : '';
      } catch (err) {
        return '';
      }
    }

    function applyTheme(mode, persist) {
      const isDark = mode === 'dark';
      document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
      themeToggleBtn.setAttribute('aria-pressed', String(isDark));
      themeToggleBtn.setAttribute('aria-label', isDark ? 'Switch to light theme' : 'Switch to dark theme');
      if (themeBtnLbl) themeBtnLbl.textContent = isDark ? 'Light' : 'Dark';
      if (metaTheme) metaTheme.setAttribute('content', isDark ? '#0B1120' : '#4F46E5');

      if (persist) {
        try {
          localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
        } catch (err) {}
      }
    }

    const saved = readSavedTheme();
    const systemDark = !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    applyTheme(saved || (systemDark ? 'dark' : 'light'), false);

    themeToggleBtn.addEventListener('click', () => {
      const currentDark = document.documentElement.dataset.theme === 'dark';
      applyTheme(currentDark ? 'light' : 'dark', true);
    });
  }

  /* ==========================================================================
     14. PWA INSTALL & SAFE SERVICE WORKER UPDATE HOOKS
     ========================================================================== */
  function showSwUpdateBanner(worker) {
    waitingWorker = worker;
    if (swUpdateBanner) swUpdateBanner.hidden = false;
  }

  function initPwaHooks() {
    if (installAppBtn) {
      window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        installAppBtn.hidden = false;
      });

      installAppBtn.addEventListener('click', async () => {
        if (!deferredInstallPrompt) return;
        installAppBtn.disabled = true;
        try {
          deferredInstallPrompt.prompt();
          const choice = await deferredInstallPrompt.userChoice;
          if (choice && choice.outcome === 'accepted') toast('Installing Code Compiler…', 'ok');
        } catch (err) {
          toast('Could not open install prompt.', 'warn');
        } finally {
          deferredInstallPrompt = null;
          installAppBtn.disabled = false;
          installAppBtn.hidden = true;
        }
      });

      window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        installAppBtn.hidden = true;
        toast('Code Compiler installed!', 'ok');
      });
    }

    const isSecureHost =
      window.location.protocol === 'https:' ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1';

    if (!('serviceWorker' in navigator) || !isSecureHost) return;

    if (swReloadBtn) {
      swReloadBtn.addEventListener('click', async () => {
        if (!waitingWorker) return;
        if (code.value.trim()) {
          const ok = await confirmBox('Update & reload?', 'Copy or download your code first so nothing is lost.');
          if (!ok) return;
        }
        swReloadBtn.disabled = true;
        waitingWorker.postMessage({ type: 'SKIP_WAITING' });
      });
    }

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (swRefreshing) return;
      swRefreshing = true;
      window.location.reload();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register(SW_PATH, { scope: SW_SCOPE })
        .then((reg) => {
          if (reg.waiting && navigator.serviceWorker.controller) {
            showSwUpdateBanner(reg.waiting);
          }
          reg.addEventListener('updatefound', () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                showSwUpdateBanner(installing);
              }
            });
          });
        })
        .catch(() => {});
    });
  }

  /* ==========================================================================
     15. INIT
     ========================================================================== */
  initThemeToggle();
  syncFormatVisuals();
  updateHistoryButtons();
  initPwaHooks();
  onInput();
})();