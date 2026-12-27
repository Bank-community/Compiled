/* Code Compiler – Multi-Format Code Editor & File Exporter (scriptC.js)
 *
 * Architectural Guarantees:
 * - 100% client-side, plain-text only: user code is NEVER executed, NEVER uploaded.
 * - Zero external dependencies, zero innerHTML usage, zero alert()/confirm() calls.
 * - Backward-compatible with all existing compiled.html element IDs and radio inputs,
 *   while progressively activating Markdown (.md), Custom Format, and PWA hooks.
 *
 * Deployment Path Notes (GitHub Pages /Amp_tool/):
 * - SW_PATH ('./sw.js') and SW_SCOPE ('./') resolve automatically to
 *   '/Amp_tool/sw.js' and '/Amp_tool/' on https://bank-community.github.io/Amp_tool/compiled.html,
 *   and also stay portable if the deployment base path changes later.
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

  // Known built-in extensions mapped to built-in language keys
  const KNOWN_EXT_MAP = {
    htm: 'html',
    html: 'html',
    css: 'css',
    js: 'js',
    mjs: 'js',
    txt: 'txt',
    md: 'md',
    markdown: 'md'
  };

  // Common plain-text / developer extensions auto-routed to Custom Format when typed in #fname
  const COMMON_CUSTOM_EXTS = new Set([
    'json', 'xml', 'csv', 'yaml', 'yml', 'sql', 'log', 'py', 'java',
    'ts', 'jsx', 'tsx', 'sh', 'bash', 'env', 'ini', 'toml', 'php',
    'rb', 'go', 'rs', 'c', 'cpp', 'h', 'hpp', 'svg', 'conf', 'cfg'
  ]);

  // Security sanitization patterns:
  // Strips C0 controls (0x00-0x1F), DEL (0x7F), OS-illegal filename chars,
  // and Unicode BiDi override/isolate controls that can spoof file extensions (Audit S3).
  const BAD_FILENAME_CHARS = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"\/\\|?*]/g;
  const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  const VALID_CUSTOM_EXT_RE = /^[a-z0-9][a-z0-9_-]{0,14}$/;
  const KNOWN_EXT_TAIL_RE = /\.(html?|css|m?js|txt|md|markdown)$/i;

  // Performance & history thresholds
  const BIG_BYTES = 5 * 1024 * 1024;           // 5 MB warning threshold
  const FAST_SIZE_LIMIT = 200000;              // Debounce exact byte count above 200k chars
  const MD_PREVIEW_MAX_CHARS = 250000;         // Guard Markdown preview on massive files
  const BLOB_REVOKE_MS = 30000;                // 30s cleanup window for mobile browsers (Audit J8)
  const DOWNLOAD_LOCK_MS = 1200;
  const HISTORY_MAX_NORMAL = 80;
  const HISTORY_MAX_LARGE = 4;                 // Preserves Paste/Clear undo even on > 2 MB files
  const HISTORY_LARGE_THRESHOLD = 2 * 1024 * 1024;

  /* ==========================================================================
     2. DOM ELEMENT REFERENCES (NULL-SAFE FOR BACKWARD COMPATIBILITY)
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

  // Staged / progressive UI elements from updated compiled.html (all optional / null-safe)
  const chromeTitle = document.querySelector('.chrome-title');
  const futureFormatsPanel = $('futureFormatsPanel');
  const futureFormatsTitle = $('futureFormatsTitle');
  const markdownStageCard = $('markdownStageCard');
  const mdPreviewToggle = $('mdPreviewToggle');
  const customFormatPanel = $('customFormatPanel');
  const customExtInput = $('customExt');
  const customExtExamples = $('customExtExamples');
  const installAppBtn = $('installAppBtn');
  const swUpdateBanner = $('swUpdateBanner');
  const swReloadBtn = $('swReloadBtn');

  // Stop safely if essential core elements are missing
  if (!code || !gutter || !fname || !dlBtn) return;

  /* ==========================================================================
     3. APPLICATION STATE
     ========================================================================== */
  let lang = '';                 // '', 'html', 'css', 'js', 'txt', 'md', 'custom'
  let customExt = '';            // Sanitized custom extension without leading dot
  let userPicked = false;        // True once user explicitly chooses a format
  let locked = false;            // Prevents accidental double downloads
  let tabTrap = true;            // Esc releases Tab so keyboard users can exit editor

  let lastLines = 1;
  let gutterArr = ['1'];
  let lastByteSize = 0;
  let rafId = 0;
  let toastTimer = 0;
  let sizeTimer = 0;
  let typingSuggestTimer = 0;
  let mdPreviewTimer = 0;
  let historyTimer = 0;

  let mdPreviewVisible = false;
  let mdPreviewPane = null;
  let selectMdBtn = null;
  let selectCustomBtn = null;

  // Hybrid Undo/Redo history stack (Audit J2)
  const history = {
    stack: [{ value: code.value || '', start: 0, end: 0 }],
    index: 0
  };

  // PWA state
  let deferredInstallPrompt = null;
  let waitingWorker = null;
  let swRefreshing = false;

  /* ==========================================================================
     4. UTILITY HELPERS (ZERO-ALLOCATION & SECURITY SAFE)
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

  // Exact UTF-8 byte length without allocating a Blob on every keystroke (Audit P1)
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
    }, 3600);
  }

  // Native <dialog> confirmation without window.confirm() fallback
  function confirmBox(title, msg) {
    if (!dlg || !dlgT || !dlgM) return Promise.resolve(true);

    dlgT.textContent = title;
    dlgM.textContent = msg;
    dlg.returnValue = '';

    // Standard modern modal <dialog>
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

    // Safe non-confirm() fallback for legacy browsers lacking showModal()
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
     5. HYBRID UNDO / REDO HISTORY STACK (Audit J2)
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

    // Drop redo branch when a new edit happens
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
    historyTimer = setTimeout(() => {
      pushHistory(false);
    }, 350);
  }

  function applyHistoryEntry(entry) {
    clearTimeout(historyTimer);
    code.value = entry.value;
    code.focus();
    const len = code.value.length;
    const s = Math.min(entry.start, len);
    const e = Math.min(entry.end, len);
    try {
      code.setSelectionRange(s, e);
    } catch (err) {
      // Ignore selection error on unsupported environments
    }
    updateHistoryButtons();
    onInput();
  }

  function performUndo() {
    // Capture any pending unsaved typing burst before stepping back
    clearTimeout(historyTimer);
    const cur = history.stack[history.index];
    if (cur && cur.value !== code.value) {
      pushHistory(true);
    }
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
     6. EDITOR: INCREMENTAL GUTTER, STATS & SMART INPUT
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
      // O(1) incremental DOM append when adding small batches to large files (Audit P2)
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
      lastByteSize = utf8ByteLength(v);
      stSize.textContent = fmtSize(lastByteSize);
      return;
    }

    // Immediate non-blocking estimate for 200k+ char files, followed by exact count on idle
    stSize.textContent = '~' + fmtSize(v.length);
    sizeTimer = setTimeout(() => {
      lastByteSize = utf8ByteLength(code.value);
      stSize.textContent = fmtSize(lastByteSize);
    }, 180);
  }

  function onInput() {
    if (rafId) return; // Coalesce rapid bursts into one update per animation frame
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
    if (recordHistory) {
      pushHistory(true);
    }
    onInput();
  }

  function keepCaretVisible() {
    // Helps keep the caret in view when setRangeText fallback inserts lines near bottom (Audit J13)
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

    // Auto-suggest language during manual typing as well (Audit J4)
    if (!userPicked) {
      clearTimeout(typingSuggestTimer);
      typingSuggestTimer = setTimeout(() => {
        if (!userPicked && code.value.trim().length >= 8) {
          autoSuggest();
        }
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

    // Keep keyboard Undo/Redo synchronized with the hybrid history stack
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

  // Auto-indent on Enter (beforeinput works on desktop and Android soft keyboards)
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
     7. FILENAME SANITIZATION, CUSTOM EXTENSIONS & LANGUAGE DETECTION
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

  // Iteratively removes trailing dots/spaces and duplicate built-in/custom extensions (Audit J1)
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
      if (activeCustomRe) {
        n = n.replace(activeCustomRe, '');
      }
    } while (n !== prev);

    return n.replace(/^[. \u00a0]+/, '').slice(0, 100);
  }

  function isWindowsReservedName(name) {
    if (!name) return false;
    // Windows reserves device names even before dots (e.g. CON.txt or CON.backup.txt)
    const baseSegment = name.split('.')[0];
    return WINDOWS_RESERVED_RE.test(name) || WINDOWS_RESERVED_RE.test(baseSegment);
  }

  // Detects either a built-in extension or a common custom extension typed in #fname
  function detectExtFromName(raw) {
    const trimmed = String(raw || '').replace(BAD_FILENAME_CHARS, '').trim().replace(/[. \u00a0]+$/, '');
    const m = trimmed.match(/\.([a-z0-9_-]{1,15})$/i);
    if (!m) return null;

    const ext = m[1].toLowerCase();
    if (KNOWN_EXT_MAP[ext]) {
      return { lang: KNOWN_EXT_MAP[ext], customExt: '' };
    }
    if (COMMON_CUSTOM_EXTS.has(ext) && isValidCustomExt(ext)) {
      return { lang: 'custom', customExt: ext };
    }
    return null;
  }

  // Improved language heuristic avoiding CSS-comment JS & JSON-as-CSS false positives (Audit J7)
  function sniff(text) {
    const s = text.trimStart().slice(0, 4000);
    if (!s) return '';

    // 1. HTML detection
    if (/^<(!doctype\s+html|!--|html\b|head\b|body\b|div\b|section\b|main\b|header\b|footer\b|article\b|nav\b|form\b|table\b|svg\b|script\b|style\b|link\b|meta\b|h[1-6]\b|p\b|ul\b|ol\b|a\b|span\b)/i.test(s)) {
      return 'html';
    }
    if (/^<[a-z][\w-]*(\s[^>]*)?>[\s\S]*<\/[a-z][\w-]*>/i.test(s)) {
      return 'html';
    }

    // Strip block comments for cleaner CSS vs JS disambiguation
    const noBlockComments = s.replace(/\/\*[\s\S]*?\*\//g, ' ').trimStart();

    // 2. CSS detection (check explicit CSS constructs before JS to prevent comment false positives)
    const looksLikeJson = /^\s*[\[{]/.test(noBlockComments);
    const hasCssAtRule = /(^|\n)\s*@(media|import|keyframes|font-face|supports|layer|charset|container)\b/i.test(noBlockComments);
    const hasCssBlock = !looksLikeJson && /(^|\n)\s*(:root|[.#]?[a-zA-Z*][\w\-:,.\s>+~[\]="']*)\{\s*([a-z-]+\s*:\s*[^;{}]+;|\s*--[a-z0-9-]+\s*:)/i.test(noBlockComments);
    if (hasCssAtRule || hasCssBlock) {
      // Make sure it isn't actually a JS function/class block
      if (!/\b(function\s*\w*\s*\(|(?:const|let|var)\s+[\w$]+\s*=|=>|import\s+.+\s+from\s+|export\s+)/.test(noBlockComments)) {
        return 'css';
      }
    }

    // 3. JavaScript detection
    if (
      /\b(function\s*[\w$]*\s*\(|(?:const|let|var)\s+[\w$[{]+\s*[=;,]|import\s[^\n]*\sfrom\s|export\s+(?:default|const|let|function|class|async)|class\s+\w+\s*(?:extends\s+\w+\s*)?\{|console\.\w+\s*\(|document\.\w+|window\.\w+|addEventListener\s*\(|fetch\s*\(|JSON\.(?:parse|stringify)\s*\(|require\s*\(|=>)/.test(noBlockComments)
    ) {
      return 'js';
    }

    // 4. Markdown detection (clear structural markers)
    if (
      /(^|\n)#{1,6}\s+\S/.test(s) &&
      (/(^|\n)```/.test(s) || /\[[^\]]+\]\(https?:\/\/[^)]+\)/.test(s) || /(^|\n)[-*+]\s+\S/.test(s) || /\*\*[^*\n]+\*\*/.test(s))
    ) {
      return 'md';
    }
    if (/(^|\n)```[a-z0-9_-]*\n[\s\S]*?\n```/.test(s)) {
      return 'md';
    }

    return 'txt';
  }

  function syncFormatVisuals() {
    radios.forEach((r) => {
      r.checked = r.value === lang;
    });

    if (markdownStageCard) {
      const active = lang === 'md';
      markdownStageCard.style.borderColor = active ? 'var(--ac)' : '';
      markdownStageCard.style.background = active ? 'var(--ac-soft)' : '';
      markdownStageCard.style.boxShadow = active ? '0 0 0 1px var(--ac)' : '';
    }
    if (selectMdBtn) {
      const active = lang === 'md';
      selectMdBtn.setAttribute('aria-pressed', String(active));
      selectMdBtn.className = active ? 'btn sm primary' : 'btn sm';
      selectMdBtn.textContent = active ? 'Selected (.md)' : 'Use Markdown (.md)';
    }

    if (customFormatPanel) {
      const active = lang === 'custom';
      customFormatPanel.style.borderColor = active ? 'var(--ac)' : '';
      customFormatPanel.style.background = active ? 'var(--ac-soft)' : '';
      customFormatPanel.style.boxShadow = active ? '0 0 0 1px var(--ac)' : '';
    }
    if (selectCustomBtn) {
      const active = lang === 'custom';
      selectCustomBtn.setAttribute('aria-pressed', String(active));
      selectCustomBtn.className = active ? 'btn sm primary' : 'btn sm';
      selectCustomBtn.textContent = active
        ? (isValidCustomExt(customExt) ? 'Selected (.' + customExt + ')' : 'Custom Active')
        : 'Use Custom Format';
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
          ? 'Custom format (.' + fromName.customExt + ') suggested from your filename.'
          : LANGS[fromName.lang].label + ' suggested automatically from your filename.';
      }
      return;
    }

    const guessed = sniff(code.value);
    if (guessed && LANGS[guessed]) {
      selectLang(guessed, false);
      if (langHint) {
        langHint.textContent = LANGS[guessed].label + ' suggested automatically. Select another format to change it.';
      }
    }
  }

  /* ==========================================================================
     8. VALIDATION, PREVIEW & STATUS
     ========================================================================== */
  function activeExtension() {
    if (!lang || !LANGS[lang]) return '';
    if (lang === 'custom') return isValidCustomExt(customExt) ? customExt : '';
    return LANGS[lang].ext;
  }

  function problem() {
    if (!code.value.trim()) return 'Add some code or text first.';

    const cleaned = cleanName(fname.value);
    if (!cleaned) return 'Enter a file name.';
    if (isWindowsReservedName(cleaned)) {
      return 'That file name is reserved by Windows (CON, PRN, AUX, NUL, COM1–9, LPT1–9). Choose another name.';
    }

    if (!lang) return 'Select a format: HTML, CSS, JavaScript, Plain Text, Markdown or Custom.';
    if (lang === 'custom' && !isValidCustomExt(customExt)) {
      return 'Enter a valid custom extension (1–15 characters: letters, numbers, hyphen or underscore, e.g. json, csv, py).';
    }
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
    if (chromeTitle) chromeTitle.textContent = name || 'editor-workspace';

    if (statusEl) {
      if (locked) {
        statusEl.textContent = 'Preparing local download…';
        statusEl.className = 'status';
      } else {
        statusEl.textContent = p || 'Ready to download.';
        statusEl.className = 'status' + (p ? '' : ' ready');
      }
    }

    dlBtn.setAttribute('aria-disabled', String(!!p || locked));
  }

  /* ==========================================================================
     9. SAFE MARKDOWN PREVIEW (100% DOM API, ZERO innerHTML, ZERO SCRIPT EXEC)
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
    // Tokenizes `code`, **bold**, *italic*, and [label](url) safely using text nodes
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
      empty.textContent = 'Start typing Markdown in the editor to see a live plain-DOM preview here.';
      empty.style.margin = '0';
      empty.style.color = 'var(--mut)';
      mdPreviewPane.appendChild(empty);
      return;
    }

    if (raw.length > MD_PREVIEW_MAX_CHARS) {
      const note = document.createElement('p');
      note.textContent = 'Preview paused for large files over ' + fmtSize(MD_PREVIEW_MAX_CHARS) + ' to keep editing fast.';
      note.style.margin = '0';
      note.style.color = 'var(--warn)';
      mdPreviewPane.appendChild(note);
      return;
    }

    const lines = raw.replace(/\r\n?/g, '\n').split('\n');
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Blank line
      if (!line.trim()) {
        i++;
        continue;
      }

      // Fenced code block
      if (/^```/.test(line.trim())) {
        const codeLines = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i].trim())) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++; // consume closing fence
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

      // Horizontal rule
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line.trim())) {
        const hr = document.createElement('hr');
        hr.style.border = '0';
        hr.style.borderTop = '1px solid var(--line)';
        hr.style.margin = '12px 0';
        mdPreviewPane.appendChild(hr);
        i++;
        continue;
      }

      // Headings (# to ######)
      const hMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (hMatch) {
        const level = hMatch[1].length;
        const h = document.createElement('div');
        h.setAttribute('role', 'heading');
        h.setAttribute('aria-level', String(Math.min(level + 2, 6)));
        h.style.fontWeight = '750';
        h.style.margin = '10px 0 6px';
        h.style.lineHeight = '1.25';
        h.style.fontSize = Math.max(0.92, 1.32 - level * 0.08) + 'rem';
        appendInlineMarkdown(h, hMatch[2].trim());
        mdPreviewPane.appendChild(h);
        i++;
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(line)) {
        const bq = document.createElement('blockquote');
        bq.style.margin = '8px 0';
        bq.style.padding = '6px 12px';
        bq.style.borderLeft = '3px solid var(--ac)';
        bq.style.background = 'var(--surface)';
        bq.style.color = 'var(--tx-body)';
        const parts = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          parts.push(lines[i].replace(/^>\s?/, ''));
          i++;
        }
        appendInlineMarkdown(bq, parts.join(' '));
        mdPreviewPane.appendChild(bq);
        continue;
      }

      // Unordered list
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

      // Ordered list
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

      // Regular paragraph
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

  /* ==========================================================================
     10. PROGRESSIVE ACTIVATION OF MARKDOWN & CUSTOM FORMAT UI IN compiled.html
     ========================================================================== */
  function activateAdditionalFormatsUI() {
    // Update Step 01 format strip chips from "staged" to active
    const stagedChips = document.querySelectorAll('.format-chip.staged');
    stagedChips.forEach((chip) => chip.classList.remove('staged'));
    const formatStrip = document.querySelector('.format-strip');
    if (formatStrip) {
      formatStrip.querySelectorAll('span').forEach((sp) => {
        if (sp.textContent.trim() === 'Next update:') {
          sp.textContent = 'Plus:';
        }
      });
    }

    // Update Additional Formats panel heading & badge
    if (futureFormatsPanel) {
      futureFormatsPanel.style.borderStyle = 'solid';
      if (futureFormatsTitle) {
        futureFormatsTitle.textContent = 'Markdown & Custom Formats';
      }
      const pendingBadge = futureFormatsPanel.querySelector('.pending-badge');
      if (pendingBadge) {
        pendingBadge.textContent = 'Active';
        pendingBadge.className = 'format-pill-ok';
      }
    }

    // 1. Activate Markdown card & preview toggle
    if (markdownStageCard) {
      const topRow = markdownStageCard.querySelector('.future-card-top');
      selectMdBtn = document.createElement('button');
      selectMdBtn.type = 'button';
      selectMdBtn.id = 'selectMdBtn';
      selectMdBtn.className = 'btn sm';
      selectMdBtn.setAttribute('aria-pressed', 'false');
      selectMdBtn.textContent = 'Use Markdown (.md)';
      selectMdBtn.addEventListener('click', () => {
        selectLang('md', true);
        if (langHint) langHint.textContent = 'Markdown (.md) selected.';
      });
      if (topRow) topRow.appendChild(selectMdBtn);

      if (mdPreviewToggle) {
        mdPreviewToggle.disabled = false;
        mdPreviewToggle.textContent = 'Show Preview';
        mdPreviewToggle.setAttribute('aria-label', 'Toggle safe Markdown preview');
        mdPreviewToggle.setAttribute('aria-expanded', 'false');

        mdPreviewPane = document.createElement('div');
        mdPreviewPane.id = 'mdPreviewPane';
        mdPreviewPane.hidden = true;
        mdPreviewPane.setAttribute('aria-label', 'Markdown read-only preview');
        mdPreviewPane.style.marginTop = '8px';
        mdPreviewPane.style.padding = '12px 14px';
        mdPreviewPane.style.borderRadius = '10px';
        mdPreviewPane.style.border = '1px solid var(--line)';
        mdPreviewPane.style.background = '#FFFFFF';
        mdPreviewPane.style.maxHeight = '280px';
        mdPreviewPane.style.overflow = 'auto';
        mdPreviewPane.style.fontSize = '0.9rem';
        mdPreviewPane.style.lineHeight = '1.55';
        markdownStageCard.appendChild(mdPreviewPane);

        mdPreviewToggle.addEventListener('click', () => {
          mdPreviewVisible = !mdPreviewVisible;
          mdPreviewPane.hidden = !mdPreviewVisible;
          mdPreviewToggle.textContent = mdPreviewVisible ? 'Hide Preview' : 'Show Preview';
          mdPreviewToggle.setAttribute('aria-expanded', String(mdPreviewVisible));
          if (mdPreviewVisible) {
            renderMarkdownPreview();
          }
        });
      }
    }

    // 2. Activate Custom Format card, extension input & quick chips
    if (customFormatPanel) {
      const topRow = customFormatPanel.querySelector('.future-card-top');
      selectCustomBtn = document.createElement('button');
      selectCustomBtn.type = 'button';
      selectCustomBtn.id = 'selectCustomBtn';
      selectCustomBtn.className = 'btn sm';
      selectCustomBtn.setAttribute('aria-pressed', 'false');
      selectCustomBtn.textContent = 'Use Custom Format';
      selectCustomBtn.addEventListener('click', () => {
        selectLang('custom', true, customExtInput ? customExtInput.value : customExt);
        if (langHint) {
          langHint.textContent = isValidCustomExt(customExt)
            ? 'Custom format (.' + customExt + ') selected.'
            : 'Custom format selected. Enter an extension like json, csv, sql or py.';
        }
        if (customExtInput && !isValidCustomExt(customExt)) {
          customExtInput.focus();
        }
      });
      if (topRow) topRow.appendChild(selectCustomBtn);

      if (customExtInput) {
        customExtInput.disabled = false;
        customExtInput.style.color = 'var(--tx)';
        const rowWrap = customExtInput.closest('.custom-ext-row');
        if (rowWrap) rowWrap.style.background = '#FFFFFF';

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
            } catch (err) {
              // Ignore selection restore failure
            }
          }

          customExt = cleaned;
          selectLang('custom', true, cleaned);
          if (langHint) {
            langHint.textContent = isValidCustomExt(cleaned)
              ? 'Custom format (.' + cleaned + ') selected.'
              : 'Enter a valid custom extension (letters, numbers, hyphen or underscore).';
          }
        });
      }

      if (customExtExamples) {
        const chips = customExtExamples.querySelectorAll('.mini-chip');
        chips.forEach((chip) => {
          const ext = cleanCustomExt(chip.textContent);
          if (!ext) return;
          chip.setAttribute('role', 'button');
          chip.setAttribute('tabindex', '0');
          chip.style.cursor = 'pointer';
          chip.style.color = 'var(--tx-body)';

          const pickChip = () => {
            selectLang('custom', true, ext);
            if (langHint) langHint.textContent = 'Custom format (.' + ext + ') selected.';
          };

          chip.addEventListener('click', pickChip);
          chip.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              pickChip();
            }
          });
        });
      }
    }

    syncFormatVisuals();
  }

  /* ==========================================================================
     11. EXISTING FORMAT RADIOS & FILENAME INPUT HANDLERS
     ========================================================================== */
  radios.forEach((r) => {
    r.addEventListener('change', () => {
      if (!r.checked) return;
      selectLang(r.value, true);
      if (langHint) langHint.textContent = LANGS[r.value].label + ' selected.';
    });
  });

  // Preserve cursor position when stripping disallowed filename characters (Audit J6)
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
      } catch (err) {
        // Ignore cursor restoration error
      }
    }

    autoSuggest();
    refresh();
  });

  // Always tidy filename cleanly on blur after letting typed extension suggest format (Audit J5)
  fname.addEventListener('blur', () => {
    autoSuggest();
    fname.value = cleanName(fname.value);
    refresh();
  });

  /* ==========================================================================
     12. STEP 01 ACTIONS: OPEN EDITOR & PASTE CODE
     ========================================================================== */
  function openEditor() {
    reveal();
    scrollToElement(step2);
    code.focus({ preventScroll: true });
  }

  function clipboardMessage(err) {
    if (!window.isSecureContext) {
      return 'Clipboard needs a secure page (HTTPS or localhost). Tap Start Editing to paste manually.';
    }
    if (err && err.name === 'NotAllowedError') {
      return 'Clipboard permission was denied. Allow it in site settings, or tap Start Editing to paste manually.';
    }
    return 'Clipboard access unavailable. Tap Start Editing to paste manually.';
  }

  async function pasteFromClipboard() {
    if (!pasteBtn || pasteBtn.classList.contains('busy')) return;
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      toast(clipboardMessage(), 'warn');
      return;
    }

    pasteBtn.classList.add('busy');
    if (pasteLbl) pasteLbl.textContent = 'Reading clipboard…';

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

    if (!text) {
      toast('Clipboard is empty. Copy your code first.', 'warn');
      return;
    }

    // Handle whitespace-only clipboard clearly (Audit J10)
    if (!text.trim()) {
      toast('Clipboard contains only whitespace. Copy some code or text first.', 'warn');
      return;
    }

    if (code.value.length) {
      const ok = await confirmBox('Replace existing code?', 'The editor already has content. Pasting will replace it (you can still Undo).');
      if (!ok) return;
    }

    setCode(text, true);
    reveal();
    userPicked = false;
    autoSuggest();

    const lines = countLines(text);
    const bytes = utf8ByteLength(text);

    // Single combined toast with accurate UTF-8 byte size (Audit J3)
    if (bytes > BIG_BYTES) {
      toast(
        'Code pasted (' + lines.toLocaleString() + ' lines, ' + fmtSize(bytes) + '). Large files may feel slower.',
        'warn'
      );
    } else {
      toast('Code pasted! ' + lines.toLocaleString() + ' lines (' + fmtSize(bytes) + ').', 'ok');
    }

    scrollToElement(step2);
  }

  if (pasteBtn) pasteBtn.addEventListener('click', pasteFromClipboard);
  if (openBtn) openBtn.addEventListener('click', openEditor);

  /* ==========================================================================
     13. EDITOR TOOLBAR CONTROLS
     ========================================================================== */
  if (selBtn) {
    selBtn.addEventListener('click', () => {
      if (!code.value) return toast('Editor is empty.', 'err');
      code.focus();
      code.select();
      try {
        code.setSelectionRange(0, code.value.length); // Required on iOS/Android
      } catch (err) {
        // Ignore if unsupported
      }
    });
  }

  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      if (!code.value) return toast('Nothing to copy.', 'err');
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(code.value);
          toast('Code copied to clipboard.', 'ok');
          return;
        }
        throw new Error('Clipboard write unavailable');
      } catch (err) {
        // Fallback copy that restores user selection & scroll position (Audit J11)
        const prevStart = code.selectionStart;
        const prevEnd = code.selectionEnd;
        const prevTop = code.scrollTop;
        const prevLeft = code.scrollLeft;

        code.focus();
        code.select();
        let ok = false;
        try {
          ok = typeof document.execCommand === 'function' && document.execCommand('copy');
        } catch (e) {
          ok = false;
        }

        try {
          code.setSelectionRange(prevStart, prevEnd);
        } catch (e) {
          // Ignore restore errors
        }
        code.scrollTop = prevTop;
        code.scrollLeft = prevLeft;

        toast(ok ? 'Code copied to clipboard.' : 'Copy failed. Use Select All, then copy manually.', ok ? 'ok' : 'err');
      }
    });
  }

  if (undoBtn) undoBtn.addEventListener('click', performUndo);
  if (redoBtn) redoBtn.addEventListener('click', performRedo);

  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      if (!code.value) return toast('Editor is already empty.', 'info');
      const ok = await confirmBox('Clear all code?', 'This removes all content from the editor. You can press Undo to restore it.');
      if (!ok) return;

      setCode('', true);

      // Reset stale auto-suggested hint if user didn't explicitly pick a format (Audit J12)
      if (!userPicked && !detectExtFromName(fname.value)) {
        lang = '';
        syncFormatVisuals();
        if (langHint) {
          langHint.textContent = 'Pick a format above. Your filename extension or pasted code can suggest one automatically.';
        }
        refresh();
      }
      toast('Editor cleared. Tap Undo if you want it back.', 'ok');
    });
  }

  /* ==========================================================================
     14. LOCAL FILE DOWNLOAD (SECURITY HARDENED — Audit S2 & J8)
     ========================================================================== */
  function download() {
    if (locked) return;
    const p = problem();
    if (p) {
      toast(p, 'err');
      return;
    }

    locked = true;
    refresh();

    const name = finalName();
    try {
      // Use application/octet-stream so fallback WebViews never execute untrusted HTML/JS
      // inline in this origin, while a.download preserves the exact extension & plain text content.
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

      toast('Download started: ' + name, 'ok');
    } catch (err) {
      toast('Download failed. Try again or use Copy instead.', 'err');
    }

    setTimeout(() => {
      locked = false;
      refresh();
    }, DOWNLOAD_LOCK_MS);
  }

  dlBtn.addEventListener('click', download);

  /* ==========================================================================
     15. FORWARD-COMPATIBLE PWA HOOKS (INSTALL & SAFE SERVICE WORKER UPDATES)
         Active automatically once manifest.webmanifest and sw.js are deployed.
     ========================================================================== */
  function showSwUpdateBanner(worker) {
    waitingWorker = worker;
    if (swUpdateBanner) {
      swUpdateBanner.hidden = false;
    }
  }

  function initPwaHooks() {
    // 1. Install App button hook (Chromium/Edge/Android beforeinstallprompt)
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
          if (choice && choice.outcome === 'accepted') {
            toast('Installing Code Compiler…', 'ok');
          }
        } catch (err) {
          toast('Installation prompt could not be opened.', 'warn');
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

    // 2. Safe Service Worker registration & non-destructive update flow
    const isSecureHost =
      window.location.protocol === 'https:' ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1';

    if (!('serviceWorker' in navigator) || !isSecureHost) return;

    if (swReloadBtn) {
      swReloadBtn.addEventListener('click', async () => {
        if (!waitingWorker) return;
        if (code.value.trim()) {
          const ok = await confirmBox(
            'Update & reload app?',
            'You have content in the editor. Copy or download it first so nothing is lost during the reload.'
          );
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
        .catch(() => {
          // Safe silent fail while sw.js is still pending creation in the next step
        });
    });
  }

  /* ==========================================================================
     16. INITIALIZATION
     ========================================================================== */
  activateAdditionalFormatsUI();
  updateHistoryButtons();
  initPwaHooks();
  onInput();
})();
