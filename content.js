(function() {
  if (window.hasSocialDeleterInjected) return;
  window.hasSocialDeleterInjected = true;

  // ─── Localization Dictionary ────────────────────────────────────────────────
  // Proper Unicode strings for each language. Extend freely.
  const DELETE_LABELS = [
    // English
    'delete', 'delete chat', 'delete conversation', 'permanently delete', 'remove conversation',
    // Arabic – correct Unicode
    'حذف', 'حذف المحادثة', 'حذف الدردشة', 'مسح', 'إزالة',
    // French
    'supprimer', 'effacer', 'supprimer la conversation',
    // Spanish
    'eliminar', 'borrar', 'eliminar conversación',
    // German
    'löschen', 'konversation löschen',
    // Portuguese
    'excluir', 'apagar', 'excluir conversa',
    // Turkish
    'sil', 'konuşmayı sil',
    // Indonesian / Malay
    'hapus', 'hapus percakapan',
    // Italian
    'elimina', 'elimina conversazione',
    // Hindi
    'हटाएं', 'हटाएँ',
  ];

  const CONFIRM_LABELS = [
    'delete', 'delete chat', 'permanently delete', 'confirm', 'ok', 'yes',
    'حذف', 'تأكيد', 'نعم', 'حذف الدردشة',
    'supprimer', 'confirmer', 'oui',
    'eliminar', 'confirmar', 'sí',
    'löschen', 'bestätigen', 'ja',
    'excluir', 'confirmar', 'sim',
    'sil', 'onayla', 'evet',
    'hapus', 'konfirmasi', 'ya',
    'elimina', 'conferma', 'sì',
    'हटाएं', 'हाँ',
  ];

  // ─── State ──────────────────────────────────────────────────────────────────
  let state = 'idle';
  let deletedCount = 0;
  let config = {};
  let currentTimer = null;
  let processedChats = new Set();
  let failedDeleteAttempts = new Map();
  let runReport = [];
  let dateCache = new Map(); // Cache parsed dates by chatKey to avoid repeated DOM queries

  // ─── Logging ────────────────────────────────────────────────────────────────
  function logToPopup(text, level = 'info') {
    console.log(`[Social Cleanse] [${level.toUpperCase()}] ${text}`);
    try {
      chrome.runtime.sendMessage({ type: 'LOG', text, level }, () => {
        void chrome.runtime.lastError;
      });
    } catch (e) {}
  }

  function sendStateChange(newState) {
    state = newState;
    try {
      chrome.runtime.sendMessage({ type: 'STATE_CHANGE', state: newState }, () => {
        void chrome.runtime.lastError;
      });
    } catch (e) {}
  }

  function recordOutcome(status, chat, reason = '') {
    runReport.push({
      status,
      name: chat.name,
      date: chat.dateText || '',
      reason,
      key: chat.key,
      at: new Date().toISOString(),
    });
    if (runReport.length > 500) runReport.shift();
    chrome.storage.local.set({ lastRunReport: runReport, lastRunUpdatedAt: Date.now() });
  }

  function emitFinalReport() {
    const failed  = runReport.filter(r => r.status === 'failed');
    const deleted = runReport.filter(r => r.status === 'deleted').length;
    const skipped = runReport.filter(r => r.status === 'skipped' || r.status === 'would-delete').length;

    if (failed.length > 0) {
      logToPopup(`⚠️ ${failed.length} chat(s) could not be deleted:`, 'error');
      failed.forEach(f => logToPopup(`  • "${f.name}" — ${f.reason}`, 'error'));
    }
    logToPopup(
      `Session ended: ${deleted} deleted, ${skipped} skipped/dry-run, ${failed.length} failed.`,
      'system'
    );
    try {
      chrome.runtime.sendMessage({ type: 'RUN_COMPLETE', report: runReport }, () => {
        void chrome.runtime.lastError;
      });
    } catch (e) {}
  }

  // ─── DOM Utilities ──────────────────────────────────────────────────────────
  function simulateClick(element) {
    if (!element) return;
    try { element.focus(); } catch (e) {}
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(type => {
      try {
        element.dispatchEvent(new MouseEvent(type, {
          bubbles: true, cancelable: true, view: window, buttons: 1,
        }));
      } catch (e) {}
    });
    try { element.click(); } catch (e) {}
  }

  function isVisible(element) {
    if (!element) return false;
    const s = window.getComputedStyle(element);
    return s.display !== 'none' && s.visibility !== 'hidden' && element.getClientRects().length > 0;
  }

  function sleep(ms) {
    return new Promise(resolve => { currentTimer = setTimeout(resolve, ms); });
  }

  /**
   * waitFor – MutationObserver-based wait. Polls getElement() on every DOM mutation.
   * Returns the element when found, or null on timeout. Never uses fixed sleeps.
   */
  function waitFor(getElement, timeout = 4000) {
    const existing = getElement();
    if (existing) return Promise.resolve(existing);

    return new Promise(resolve => {
      let observer;
      const finish = value => {
        observer?.disconnect();
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), timeout);
      observer = new MutationObserver(() => {
        const el = getElement();
        if (el) finish(el);
      });
      observer.observe(document.documentElement, {
        childList: true, subtree: true,
        attributes: true, attributeFilter: ['style', 'class', 'aria-hidden', 'hidden'],
      });
    });
  }

  /**
   * waitForGone – resolves true when getElement() returns falsy, false on timeout.
   */
  function waitForGone(getElement, timeout = 5000) {
    if (!getElement()) return Promise.resolve(true);

    return new Promise(resolve => {
      let observer;
      const finish = value => {
        observer?.disconnect();
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(false), timeout);
      observer = new MutationObserver(() => {
        if (!getElement()) finish(true);
      });
      observer.observe(document.documentElement, {
        childList: true, subtree: true,
        attributes: true, attributeFilter: ['style', 'class', 'aria-hidden', 'hidden'],
      });
    });
  }

  // ─── Label Matching ─────────────────────────────────────────────────────────
  function matchesLabel(text, labels) {
    // Strip bidirectional markers (\u200e, \u200f, \u202a-\u202e) and zero-width spaces/joiners
    const t = text.replace(/[\u200e\u200f\u202a-\u202e\u2060-\u206f\u200b-\u200d]/g, '').trim().toLowerCase();
    if (!t) return false;
    return labels.some(label => {
      const l = label.replace(/[\u200e\u200f\u202a-\u202e\u2060-\u206f\u200b-\u200d]/g, '').trim().toLowerCase();
      return t === l || t.includes(l);
    });
  }

  /**
   * findLabelInContainer – searches an element tree for the first visible element
   * whose text content matches a label in `labels`.
   * Selectors are tried from most-semantic to least-semantic to minimise false positives.
   */
  function findLabelInContainer(container, labels, selectors = null) {
    const SEL = selectors || [
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="option"]',
      'button',
      '[role="button"]',
      'span',
      'div',
    ];
    const SKIP_TAGS = new Set(['h1','h2','h3','h4','h5','h6']);

    for (const sel of SEL) {
      for (const el of container.querySelectorAll(sel)) {
        const tag = el.tagName.toLowerCase();
        if (SKIP_TAGS.has(tag)) continue;
        if (!isVisible(el)) continue;
        // Use only this element's own text, not children's aggregated text, to
        // avoid matching a parent whose child is the real button.
        const ownText = el.childNodes.length === 1 && el.childNodes[0].nodeType === 3
          ? el.textContent.trim()
          : el.textContent.trim(); // fallback to full text
        if (matchesLabel(ownText, labels)) return el;
      }
    }
    return null;
  }

  // A Facebook page can already have unrelated popovers in the DOM (including
  // the global navigation menu).  Treat a popup as a conversation-actions menu
  // only when it exposes one of the deletion labels we can act on.
  function findVisibleDeleteMenu() {
    const popups = document.querySelectorAll('[role="menu"],[role="listbox"],[role="dialog"]');
    for (const popup of popups) {
      if (isVisible(popup) && findLabelInContainer(popup, DELETE_LABELS)) return popup;
    }
    return null;
  }

  // Messenger virtualizes its inbox and, depending on the layout, renders a
  // row's hover controls in an ancestor overlay rather than inside the row.
  // Search a few local ancestors and keep only controls aligned with that row;
  // this avoids accidentally selecting a button from Facebook's page chrome.
  function findConversationRowMenuButton(row) {
    const rowRect = row.getBoundingClientRect();
    const keywords = ['action', 'option', 'more', 'menu', 'setting', 'gear', '\u062e\u064a\u0627\u0631', '\u0642\u0627\u0626\u0645\u0629'];
    const candidates = [];
    let scope = row;

    for (let depth = 0; scope && depth < 5 && scope !== document.body; depth++, scope = scope.parentElement) {
      for (const button of scope.querySelectorAll('[role="button"],button,[aria-haspopup="menu"],[aria-haspopup="true"]')) {
        if (candidates.includes(button) || button.closest('header,nav,[role="banner"]')) continue;
        const rect = button.getBoundingClientRect();
        const verticallyAligned = rect.bottom >= rowRect.top - 10 && rect.top <= rowRect.bottom + 10;
        const inRowArea = rect.right >= rowRect.left && rect.left <= rowRect.right + 24;
        if (!verticallyAligned || !inRowArea || !rect.width || !rect.height) continue;

        const label = `${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''} ${button.textContent || ''}`.toLowerCase();
        const explicitAction = button.hasAttribute('aria-haspopup') || keywords.some(word => label.includes(word));
        const iconOnly = !label.trim() && Boolean(button.querySelector('svg')) && rect.width <= 64 && rect.height <= 64;
        if (explicitAction || iconOnly) candidates.push(button);
      }
    }

    return candidates.find(button => button.hasAttribute('aria-haspopup')) ||
      candidates.find(button => {
        const label = `${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''}`.toLowerCase();
        return keywords.some(word => label.includes(word));
      }) || candidates[0] || null;
  }

  // ─── Chat Identity & Key ────────────────────────────────────────────────────
  function extractConvId(row) {
    const link = row.matches('a[href]') ? row : row.querySelector('a[href]');
    if (!link) return null;
    // Messenger: /t/<id>  Instagram: /direct/t/<id>
    const m = (link.href || '').match(/\/t\/([^/?#]+)/);
    return m ? m[1] : null;
  }

  function chatKey(row, name, dateText) {
    const convId = extractConvId(row);
    if (convId) return `conv:${convId}`;
    const link = row.matches('a[href]') ? row : row.querySelector('a[href]');
    if (link?.href) return link.href;
    return `${name.trim().toLowerCase()}|${(dateText || '').trim().toLowerCase()}`;
  }

  /**
   * conversationStillVisible – checks whether the conversation's stable URL/ID
   * is still present in the sidebar. This is the "deletion verified" gate.
   */
  function conversationStillVisible(key) {
    if (key.startsWith('conv:')) {
      const convId = key.replace('conv:', '');
      return [...document.querySelectorAll('a[href]')].some(a =>
        a.href.includes(`/t/${convId}`) && isVisible(a)
      );
    }
    if (key.startsWith('http')) {
      return [...document.querySelectorAll('a[href]')].some(a =>
        a.href === key && isVisible(a)
      );
    }
    // Fallback: name substring match
    const name = key.split('|')[0];
    return [...document.querySelectorAll('a[href]')].some(a =>
      isVisible(a) && a.textContent.toLowerCase().includes(name)
    );
  }

  // ─── Date Parsing ───────────────────────────────────────────────────────────
  //
  // Strict pattern: the ENTIRE span text must be an unambiguous date token.
  // This avoids false-positives from names, message previews, or unread counts.
  //
  //  Relative shorthands : 5m  2h  3d  48w  3y  (single digit+unit letter)
  //  Relative long-form  : 5 min  2 hours  3 days  48 weeks  3 years
  //                        (also: mo, hr, wk, sec variants)
  //  Standalone year     : 2018 … current year
  //  Month + optional day/year: Jan 3  Dec 25  Jan 2023  December 25, 2022
  //
  // Bare numbers like "3" or "12" (unread counts) intentionally do NOT match.
  const STRICT_DATE_RE = new RegExp(
    '^(' +
      // relative shorthand  e.g. 3y  48w  2h  5m  10d
      '\\d+[smhdwy]' +
    '|' +
      // relative long-form  e.g. 3 years  48 weeks  2 hours
      '\\d+\\s*(sec(?:ond)?|min(?:ute)?|hr|hour|day|wk|week|mo(?:nth)?|yr|year)s?' +
    '|' +
      // standalone 4-digit year in range 2000–2099
      '20\\d{2}' +
    '|' +
      // Month name + optional day and/or year  (Jan 3  Dec 25  Jan 2023  Dec 25, 2022)
      '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|' +
        'Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)' +
      '(?:\\s+\\d{1,2}(?:,?\\s*\\d{4})?)?' +
    ')$',
    'i'
  );

  function isStrictDatePattern(text) {
    return STRICT_DATE_RE.test(text.trim());
  }

  /**
   * parseDateFromRow – tries sources in reliability order:
   *   1. <time datetime="…"> ISO attribute        (most reliable)
   *   2. aria-label on row or children
   *   3. title attribute on any child
   *   4. <time> element text content
   *   5. Any visible span whose ENTIRE text matches STRICT_DATE_RE
   *      (Messenger & Instagram use plain spans for timestamps, not <time>)
   *
   * Returns { date: Date, text: string } or null.
   */
  function parseDateFromRow(row, key = null) {
    if (key && dateCache.has(key)) {
      return dateCache.get(key);
    }

    const result = (() => {
      // 1. <time datetime="…">
      for (const timeEl of row.querySelectorAll('time[datetime]')) {
        const iso = timeEl.getAttribute('datetime');
        if (iso) {
          const d = new Date(iso);
          if (!isNaN(d.getTime())) return { date: d, text: timeEl.textContent.trim() || iso };
        }
      }

      // 2. aria-label on row + children
      for (const el of [row, ...row.querySelectorAll('[aria-label]')]) {
        const label = el.getAttribute('aria-label') || '';
        if (label.length > 3 && isStrictDatePattern(label)) {
          const d = tryParseDate(label);
          if (d) return { date: d, text: label };
        }
      }

      // 3. title attribute
      for (const el of row.querySelectorAll('[title]')) {
        const title = el.getAttribute('title') || '';
        if (title.length > 2 && isStrictDatePattern(title)) {
          const d = tryParseDate(title);
          if (d) return { date: d, text: title };
        }
      }

      // 4. <time> text content
      for (const timeEl of row.querySelectorAll('time')) {
        const text = timeEl.textContent.trim();
        if (text) {
          const d = tryParseDate(text);
          if (d) return { date: d, text };
        }
      }

      // 5. Span whose full text is a strict date token
      //    (Messenger and Instagram put timestamps in plain spans, never <time>)
      for (const el of row.querySelectorAll('span')) {
        if (el.children.length > 0) continue;   // leaf nodes only
        const text = el.textContent.trim();
        if (!text || text.length > 25) continue; // dates are short
        if (!isStrictDatePattern(text)) continue;
        const d = tryParseDate(text);
        if (d) return { date: d, text };
      }

      return null;
    })();

    if (key && result) {
      dateCache.set(key, result);
    }
    return result;
  }

  function tryParseDate(text) {
    if (!text) return null;
    const clean = text.trim();
    const now = new Date();

    // Standalone 4-digit year: "2023", "2024"
    if (/^\d{4}$/.test(clean)) {
      const yr = parseInt(clean, 10);
      if (yr >= 2000 && yr <= now.getFullYear()) return new Date(yr, 0, 1);
    }

    // Relative shorthand: "5m", "2h", "3d", "48w", "2mo", "3y"
    const rel = clean.match(/^(\d+)\s*([a-zA-Z]+)$/);
    if (rel) {
      const val = parseInt(rel[1], 10);
      const unit = rel[2].toLowerCase();
      if (unit === 's')                   return new Date(now - val * 1000);
      if (unit === 'm' || unit.startsWith('mi')) return new Date(now - val * 60_000);
      if (unit.startsWith('h'))           return new Date(now - val * 3_600_000);
      if (unit.startsWith('d'))           return new Date(now - val * 86_400_000);
      if (unit.startsWith('w'))           return new Date(now - val * 7 * 86_400_000);
      if (unit.startsWith('mo'))          return new Date(now.getFullYear(), now.getMonth() - val, now.getDate());
      if (unit.startsWith('y'))           return new Date(now.getFullYear() - val, now.getMonth(), now.getDate());
    }

    // Standard date string: "Jan 12, 2023", "December 25", etc.
    const stripped = clean.replace(/•.*$/, '').trim();
    const parsed = Date.parse(stripped);
    if (!isNaN(parsed)) {
      const d = new Date(parsed);
      // Date.parse returns 1970 when no year is given
      if (d.getFullYear() === 1970 && !stripped.includes('1970')) {
        d.setFullYear(now.getFullYear());
      }
      return d;
    }

    return null;
  }

  // ─── Whitelist ──────────────────────────────────────────────────────────────
  function isWhitelisted(name) {
    if (!config.whitelist || config.whitelist.length === 0) return false;
    const lower = name.toLowerCase();
    return config.whitelist.some(item => {
      const ci = item.toLowerCase();
      return lower.includes(ci) || ci.includes(lower);
    });
  }

  // ─── Fast Scan ───────────────────────────────────────────────────────────
  /**
   * Rapidly scroll through the conversation list until we find a chat that
   * satisfies the date filter.  No deletions happen here — we are just
   * positioning the sidebar at the right date boundary.
   *
   * Strategy:
   *   - After each quick scroll, inspect the LAST (oldest) visible chat.
   *   - If its date matches the filter we are done.
   *   - If the scroll height stops growing, we have hit the end of the list.
   *   - During the scan we emit a single line that is updated in place so
   *     the console doesn’t flood with hundreds of "Scanning..." messages.
   */
  async function fastScanToTarget() {
    if (config.filterType === 'all') return; // nothing to skip past

    logToPopup('\u23e9 Fast scan: scrolling to first matching chat…', 'system');

    // Decide whether a parsed Date satisfies the current filter
    function isTargetDate(date) {
      if (!date) return false;
      const now = new Date();
      if (config.filterType === 'year') {
        return date.getFullYear() < config.filterYear;
      }
      if (config.filterType === 'duration') {
        const months = (now.getFullYear() - date.getFullYear()) * 12
          + now.getMonth() - date.getMonth();
        return months >= config.filterMonths;
      }
      return false;
    }

    // Get all visible conversation links in DOM order (top = newest)
    function getAllChatLinks() {
      const sel = config.platform === 'messenger'
        ? 'a[href*="/t/"]' : 'a[href*="/direct/t/"]';
      return [...document.querySelectorAll(sel)].filter(isVisible);
    }

    const MAX_SCROLLS = 300;       // safety cap
    const SCROLL_PAUSE = 80;       // 80ms pause (extremely fast browser scroll pace)
    const STALE_LIMIT = 6;         // stop if chat count doesn't grow in N ticks

    let scrolls     = 0;
    let staleCount  = 0;
    let lastLength  = 0;

    while (state === 'running' && scrolls < MAX_SCROLLS) {
      const links = getAllChatLinks();
      const currentLength = links.length;

      // Check only the bottom-most 5 chats (oldest loaded) to avoid scanning the entire sidebar
      const checkCount = Math.min(5, currentLength);
      for (let i = currentLength - 1; i >= currentLength - checkCount; i--) {
        if (i < 0) break;
        const link = links[i];
        const row  = link.closest('[role="row"],[role="gridcell"],li')
                     || link.parentElement || link;
        const nameNode = row.querySelector('span[dir="auto"]') || row.querySelector('span');
        const name = nameNode?.textContent.trim() || '?';
        const key  = chatKey(row, name, '');
        
        const result = parseDateFromRow(row, key);
        if (!result) continue;

        if (isTargetDate(result.date)) {
          const nameNode2 = row.querySelector('span[dir="auto"]') || row.querySelector('span');
          const name2 = nameNode2?.textContent.trim() || '?';
          logToPopup(
            `\uD83C\uDFAF Fast scan done after ${scrolls} scrolls. ` +
            `First match: "${name2}" (${result.text})`, 'success'
          );
          return;
        }
      }

      // Check for stale scroll (end of list)
      if (currentLength === lastLength && currentLength > 0) {
        if (++staleCount >= STALE_LIMIT) {
          logToPopup(
            `\u23e9 Fast scan: reached end of list after ${scrolls} scrolls (${currentLength} chats loaded).`,
            'warning'
          );
          return;
        }
      } else {
        staleCount = 0;
        lastLength = currentLength;
      }

      // Log progress every 5 ticks
      if (scrolls % 5 === 0 && currentLength > 0) {
        const lastLink = links[links.length - 1];
        const row = lastLink.closest('[role="row"],[role="gridcell"],li')
                    || lastLink.parentElement || lastLink;
        const r = parseDateFromRow(row, chatKey(row, lastLink.textContent, ''));
        const indicator = r ? ` — oldest visible: ${r.text}` : '';
        logToPopup(`\u23e9 Fast scan scroll ${scrolls}${indicator}…`, 'info');
      }

      // Native browser-driven scroll to the bottom-most visible item
      if (currentLength > 0) {
        const lastLink = links[links.length - 1];
        lastLink.scrollIntoView({ block: 'end', behavior: 'instant' });
      } else {
        // Fallback if no links loaded yet
        window.scrollBy(0, 800);
      }

      await sleep(SCROLL_PAUSE);
      scrolls++;
    }

    logToPopup(`\u23e9 Fast scan cap reached (${scrolls} scrolls). Starting delete pass.`, 'warning');
  }

  // ─── Scroll ───────────────────────────────────────────────────────────
  async function scrollSidebarDown() {
    logToPopup('Scrolling conversation list to load more chats...', 'info');
    try {
      const sel = config.platform === 'messenger'
        ? 'a[href*="/t/"]' : 'a[href*="/direct/t/"]';
      const links = [...document.querySelectorAll(sel)].filter(isVisible);

      if (links.length > 0) {
        // Native browser-driven scroll to the bottom-most loaded row
        const lastLink = links[links.length - 1];
        lastLink.scrollIntoView({ block: 'end', behavior: 'instant' });
      } else {
        window.scrollBy(0, 600);
      }
    } catch (e) {
      console.error('Scroll error:', e);
    }
  }

  // ─── Chat Finders ───────────────────────────────────────────────────────────
  function findMessengerChat() {
    // Anchor to stable conversation links: a[href*="/t/"]
    // These are the unique per-thread URLs Messenger always uses.
    const links = document.querySelectorAll(
      'a[href*="/t/"], a[href*="messenger.com/t/"], a[href*="facebook.com/messages/t/"]'
    );

    for (const link of links) {
      if (!isVisible(link)) continue;

      // Walk up to logical row container
      const row = link.closest('[role="row"], [role="gridcell"], li') || link.parentElement || link;

      // Must have a non-empty name span
      const nameNode = row.querySelector('span[dir="auto"]') ||
                       link.querySelector('span[dir="auto"]') ||
                       link.querySelector('span');
      if (!nameNode) continue;
      const name = nameNode.textContent.trim();
      if (!name || name.length < 2) continue;

      const key = chatKey(row, name, '');
      if (processedChats.has(key)) continue;

      const dateResult = parseDateFromRow(row, key);

      return { element: row, link, name, dateText: dateResult?.text || '', parsedDate: dateResult?.date || null, key };
    }
    return null;
  }

  function findInstagramChat() {
    // Anchor to /direct/t/ conversation URLs
    const links = document.querySelectorAll('a[href*="/direct/t/"]');

    for (const link of links) {
      if (!isVisible(link)) continue;

      const row = link.closest('[role="row"], li') || link.parentElement || link;

      const nameNode = row.querySelector('span[dir="auto"]') ||
                       link.querySelector('span[dir="auto"]') ||
                       link.querySelector('span');
      if (!nameNode) continue;
      const name = nameNode.textContent.trim();
      if (!name || name.length < 2) continue;

      const key = chatKey(row, name, '');
      if (processedChats.has(key)) continue;

      const dateResult = parseDateFromRow(row, key);

      return { element: row, link, name, dateText: dateResult?.text || '', parsedDate: dateResult?.date || null, key };
    }
    return null;
  }

  async function findNextTargetChat() {
    if (config.platform === 'messenger') return findMessengerChat();
    if (config.platform === 'instagram') return findInstagramChat();
    return null;
  }

  // ─── Visual Markers ─────────────────────────────────────────────────────────
  function markSkipped(element) {
    element.style.opacity = '0.35';
    element.style.outline = '2px solid #f59e0b';
    element.style.borderRadius = '4px';
  }

  function markDryRun(element) {
    element.style.outline = '3px solid #6366f1';
    element.style.borderRadius = '6px';
    element.style.position = 'relative';
    if (element.querySelector('.__dry-badge')) return;
    const badge = document.createElement('span');
    badge.className = '__dry-badge';
    badge.textContent = '🗑 DRY RUN';
    badge.style.cssText = [
      'position:absolute', 'top:4px', 'right:4px',
      'background:#6366f1', 'color:#fff', 'font-size:10px',
      'padding:2px 6px', 'border-radius:4px', 'z-index:9999',
      'pointer-events:none', "font-family:system-ui,sans-serif",
      'font-weight:600', 'letter-spacing:.3px',
    ].join(';');
    element.appendChild(badge);
  }

  // ─── Message Handler ─────────────────────────────────────────────────────────
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'GET_STATE') {
      if (typeof sendResponse === 'function') sendResponse({ state });
    } else if (message.action === 'START') {
      config = message;
      deletedCount = 0;
      processedChats = new Set();
      failedDeleteAttempts = new Map();
      runReport = [];
      dateCache = new Map(); // Clear cache for new run
      chrome.storage.local.set({ lastRunReport: [], lastRunUpdatedAt: Date.now() });
      sendStateChange('running');
      logToPopup('Automation started...', 'system');
      runLoop();
      if (typeof sendResponse === 'function') sendResponse({ success: true });
    } else if (message.action === 'PAUSE') {
      sendStateChange('paused');
      if (currentTimer) clearTimeout(currentTimer);
      logToPopup('Automation paused by user.', 'warning');
      if (typeof sendResponse === 'function') sendResponse({ success: true });
    } else if (message.action === 'STOP') {
      sendStateChange('idle');
      if (currentTimer) clearTimeout(currentTimer);
      logToPopup('Automation stopped.', 'system');
      emitFinalReport();
      if (typeof sendResponse === 'function') sendResponse({ success: true });
    }
    return false; // All responses are synchronous
  });

  // ─── Main Loop ──────────────────────────────────────────────────────────────
  async function runLoop() {
    let emptyScansCount = 0;

    // ── Phase 0: fast-scroll to date boundary before deleting ─────────────
    await fastScanToTarget();
    if (state !== 'running') return; // user may have paused/stopped during scan

    while (state === 'running') {
      if (deletedCount >= config.maxChats) {
        logToPopup(`Reached deletion limit: ${config.maxChats} chats.`, 'system');
        sendStateChange('idle');
        emitFinalReport();
        break;
      }

      try {
        const target = await findNextTargetChat();

        if (!target) {
          if (emptyScansCount < 8) {
            emptyScansCount++;
            logToPopup(`No matching chats visible. Scrolling (${emptyScansCount}/8)...`, 'info');
            await scrollSidebarDown();
            await sleep(1500);
            continue;
          }
          logToPopup('No more matching chats after scrolling. Finished.', 'warning');
          sendStateChange('idle');
          emitFinalReport();
          break;
        }

        emptyScansCount = 0;
        logToPopup(`Evaluating: "${target.name}" (${target.dateText || 'no date'})`);

        // ── Whitelist ──
        if (isWhitelisted(target.name)) {
          logToPopup(`Skipping whitelisted: "${target.name}"`, 'warning');
          processedChats.add(target.key);
          recordOutcome('skipped', target, 'whitelisted');
          markSkipped(target.element);
          await sleep(150);
          continue;
        }

        // ── Date Filter ──
        if (config.filterType !== 'all') {
          const chatDate = target.parsedDate;
          if (!chatDate) {
            logToPopup(`No parseable date for "${target.name}". Skipping for safety.`, 'warning');
            processedChats.add(target.key);
            recordOutcome('skipped', target, 'date-unknown');
            markSkipped(target.element);
            await sleep(150);
            continue;
          }

          if (config.filterType === 'year') {
            if (chatDate.getFullYear() >= config.filterYear) {
              logToPopup(`Skipping (newer than ${config.filterYear}): "${target.name}"`);
              processedChats.add(target.key);
              recordOutcome('skipped', target, 'too-recent');
              markSkipped(target.element);
              await sleep(150);
              continue;
            }
          } else if (config.filterType === 'duration') {
            const now = new Date();
            const monthDiff = (now.getFullYear() - chatDate.getFullYear()) * 12
              + now.getMonth() - chatDate.getMonth();
            if (monthDiff < config.filterMonths) {
              logToPopup(`Skipping (${monthDiff}mo old, need >${config.filterMonths}mo): "${target.name}"`);
              processedChats.add(target.key);
              recordOutcome('skipped', target, 'too-recent');
              markSkipped(target.element);
              await sleep(150);
              continue;
            }
          }
        }

        // ── Dry Run ──
        if (config.dryRun) {
          processedChats.add(target.key);
          markDryRun(target.element);
          recordOutcome('would-delete', target, 'dry-run');
          logToPopup(`[DRY RUN] Would delete: "${target.name}" (${target.dateText || 'no date'}).`, 'success');
          await sleep(150);
          continue;
        }

        // ── Delete ──
        logToPopup(`Deleting: "${target.name}"...`);
        const { success, reason } = await executeDelete(target);

        if (success) {
          processedChats.add(target.key);
          failedDeleteAttempts.delete(target.key);
          deletedCount++;
          recordOutcome('deleted', target);
          // Notify background to update the badge counter
          try {
            chrome.runtime.sendMessage({ type: 'BADGE_UPDATE', deletedCount }, () => {
              void chrome.runtime.lastError;
            });
          } catch (e) {}
          logToPopup(`✅ Deleted: "${target.name}" (#${deletedCount})`, 'success');
        } else {
          const attempts = (failedDeleteAttempts.get(target.key) || 0) + 1;
          failedDeleteAttempts.set(target.key, attempts);
          if (attempts < 2) {
            logToPopup(`Delete failed for "${target.name}" [${reason}]. Retrying…`, 'warning');
          } else {
            logToPopup(`❌ Failed: "${target.name}" after 2 attempts [${reason}]. Skipping.`, 'error');
            processedChats.add(target.key);
            recordOutcome('failed', target, reason);
            markSkipped(target.element);
          }
        }

        // Safety delay (only between real deletion attempts)
        const jitter = Math.random() * 1000 - 500;
        await sleep(Math.max(1000, config.delay + jitter));

      } catch (err) {
        logToPopup(`Runtime error: ${err.message}`, 'error');
        console.error(err);
        sendStateChange('idle');
        emitFinalReport();
        break;
      }
    }
  }

  // ─── Delete Orchestrator ────────────────────────────────────────────────────
  async function executeDelete(target) {
    if (config.platform === 'messenger') return executeMessengerDelete(target);
    if (config.platform === 'instagram') return executeInstagramDelete(target);
    return { success: false, reason: 'unknown-platform' };
  }

  // ─── Messenger Delete ───────────────────────────────────────────────────────────
  async function executeMessengerDelete(target) {
    const { element: rowElement, link, key } = target;
    try {
      const anchor = link || rowElement.querySelector('a[href*="/t/"]') || rowElement;
      const rowRect = rowElement.getBoundingClientRect();
      // Coordinates of the right edge of the row (where the "..." button lives)
      const hoverX = rowRect.right - 24;
      const hoverY = rowRect.top + rowRect.height / 2;

      let menuContainer = null;

      // ────────────────────────────────────────────────────────────────────────
      // Strategy A: contextmenu (right-click)
      // Messenger has a React onContextMenu handler that opens a full popup menu
      // without requiring CSS :hover to be active. This is the most reliable.
      // ────────────────────────────────────────────────────────────────────────
      anchor.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, view: window,
        button: 2, buttons: 2,
        clientX: hoverX, clientY: hoverY,
      }));
      rowElement.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, view: window,
        button: 2, buttons: 2,
        clientX: hoverX, clientY: hoverY,
      }));

      menuContainer = await waitFor(findVisibleDeleteMenu, 800);

      // ────────────────────────────────────────────────────────────────────────
      // Strategy B: dispatch real-coordinate mouseenter so React's onMouseEnter
      // fires and makes the "..." button visible via state (not CSS :hover),
      // then click the button directly. We do NOT filter by isVisible because
      // the button may still be opacity:0 while React processes the event.
      // ────────────────────────────────────────────────────────────────────────
      if (!menuContainer) {
        ['mouseenter', 'mouseover', 'mousemove'].forEach(type => {
          try {
            rowElement.dispatchEvent(new MouseEvent(type, {
              bubbles: true, cancelable: true, view: window,
              clientX: hoverX, clientY: hoverY,
            }));
          } catch (e) {}
        });

        // Wait briefly for React state update to add the button
        await sleep(150);

        // Find the menu button. DO NOT gate on isVisible – CSS opacity may still
        // be 0 while React processes the hover, but the element is clickable.
        const MENU_BTN_LABELS = [
          'menu', 'action', 'more', 'option',
          // Arabic
          '\u0642\u0627\u0626\u0645\u0629', '\u062e\u064a\u0627\u0631\u0627\u062a',
          // French / Spanish / German variants
          'menu', 'plus', 'mehr', 'm\u00e1s',
        ];

        const menuBtn = findConversationRowMenuButton(rowElement) ||
          // ARIA standard accessibility popup flags (independent of language)
          rowElement.querySelector('[aria-haspopup="menu"],[aria-haspopup="true"]') ||
          // Prefer explicit aria-label match (most reliable cross-locale)
          rowElement.querySelector(
            '[aria-label="Menu"],[aria-label="Conversation actions"],' +
            '[aria-label="More options"],[aria-label="More"],' +
            '[aria-label="\u0642\u0627\u0626\u0645\u0629"]' // Arabic: قائمة
          ) ||
          // Partial aria-label match
          [...rowElement.querySelectorAll('[role="button"][aria-label]')].find(b => {
            const lbl = (b.getAttribute('aria-label') || '').toLowerCase();
            return MENU_BTN_LABELS.some(kw => lbl.includes(kw));
          }) ||
          // Small SVG-only button (the "..." icon)
          [...rowElement.querySelectorAll('[role="button"]')].find(b =>
            b.querySelector('svg') && !b.querySelector('img') &&
            b.offsetWidth < 56 && b.offsetHeight < 56
          ) ||
          // Search one level above rowElement (sibling portals)
          [...(rowElement.parentElement?.querySelectorAll('[role="button"]') || [])].find(b => {
            const lbl = (b.getAttribute('aria-label') || '').toLowerCase();
            return MENU_BTN_LABELS.some(kw => lbl.includes(kw));
          });

        if (menuBtn) {
          // Force the button visible before clicking — it may be opacity:0 because
          // CSS :hover isn't triggered by JS events. Setting inline style overrides it.
          menuBtn.style.setProperty('opacity', '1', 'important');
          menuBtn.style.setProperty('visibility', 'visible', 'important');
          menuBtn.style.setProperty('display', 'flex', 'important');
          menuBtn.style.setProperty('pointer-events', 'auto', 'important');
          simulateClick(menuBtn);
          setTimeout(() => { try { menuBtn.style.cssText = ''; } catch(e) {} }, 800);
          menuContainer = await waitFor(findVisibleDeleteMenu, 1000);
        }
      }

      // ────────────────────────────────────────────────────────────────────────
      // Never navigate into a chat as part of deletion. If Messenger did not
      // expose a row-level action menu, leave this conversation untouched.
      if (!menuContainer) {
        logToPopup('Row action menu not found; skipped without opening the chat.', 'warning');
        return { success: false, reason: 'row-menu-not-found' };
      }

      // Legacy header fallback retained below for reference, but unreachable:
      // deletion must stay on the inbox page.
      // Strategy C: open the chat, then use the header "..." (actions) button.
      // KEY: We must NOT click the "i" (View conversation info) button — it opens
      // an info panel with no Delete option.  We explicitly exclude call/info/search
      // buttons and target only the "More actions" or "..." button.
      // ────────────────────────────────────────────────────────────────────────
      if (!menuContainer) {
        logToPopup('Hover strategies failed. Opening chat to use header actions…', 'warning');
        simulateClick(anchor);

        // Wait for chat header to render and find the "..." / More actions button.
        // We query both [role="button"] (explicit role) and button elements (implicit
        // role) because the chat header "..." button may be a plain <button> without
        // an explicit role="button" attribute.
        const headerActionsBtn = await waitFor(() => {
          const candidates = [
            ...document.querySelectorAll('[role="button"], button'),
          ];
          // Exclude page chrome (Facebook's global Menu is usually inside a
          // role=banner rather than a semantic <header> element).
          // Narrow candidates to the open-chat panel by finding the conversation
          // name span and checking proximity
          const chatPanel = document.querySelector(
            '[role="main"], [role="region"]'
          );
          for (const btn of candidates) {
            if (!isVisible(btn)) continue;
            if (btn.closest('header,nav,[role="banner"]')) continue;
            const lbl = (btn.getAttribute('aria-label') || '').toLowerCase();
            // Skip known non-action buttons
            if (lbl.includes('call') || lbl.includes('video') || lbl.includes('audio') ||
                lbl.includes('search') || lbl.includes('info') || lbl.includes('details') ||
                lbl.includes('\u062a\u0641\u0627\u0635') /* Arabic: تفاصيل */) continue;
            // Primary match: explicit action-related labels
            if (lbl.includes('action') || lbl.includes('option') || lbl.includes('more') ||
                lbl.includes('gear') || lbl.includes('setting') ||
                lbl.includes('\u062e\u064a\u0627\u0631') /* Arabic: خيار */) return btn;
            // Secondary match: no aria-label + small size (likely the "..." SVG button)
            if (!lbl && chatPanel && chatPanel.contains(btn)) {
              const rect = btn.getBoundingClientRect();
              const isSmall = rect.width < 48 && rect.height < 48;
              const hasSvg = btn.querySelector('svg');
              if (isSmall && hasSvg) return btn;
            }
          }
          return null;
        }, 2000);

        if (headerActionsBtn) {
          simulateClick(headerActionsBtn);
          menuContainer = await waitFor(findVisibleDeleteMenu, 1000);
        }

        // ── Strategy C2: right-click the conversation name in the chat header ──
        if (!menuContainer) {
          logToPopup('Header button not found. Right-clicking conversation name…', 'warning');
          const headerName = document.querySelector(
            '[role="main"] span[dir="auto"], [role="region"] span[dir="auto"]'
          ) || document.querySelector('span[dir="auto"]');
          if (headerName) {
            const rect = headerName.getBoundingClientRect();
            headerName.dispatchEvent(new MouseEvent('contextmenu', {
              bubbles: true, cancelable: true, view: window,
              button: 2, buttons: 2,
              clientX: rect.left + rect.width / 2,
              clientY: rect.top + rect.height / 2,
            }));
            menuContainer = await waitFor(findVisibleDeleteMenu, 1500);
          }
        }
      }

      if (!menuContainer) return { success: false, reason: 'menu-not-found' };

      // ── Find and click the Delete option ────────────────────────────────────
      const deleteOption = findLabelInContainer(menuContainer, DELETE_LABELS);
      if (!deleteOption) {
        // Collect labels for debugging
        const allLabels = [...menuContainer.querySelectorAll('[role="menuitem"], [role="option"], span, div')]
          .map(el => {
             // Only get elements with no element children to avoid huge dumps
             if (el.children.length === 0) return el.textContent.trim();
             return null;
          })
          .filter(Boolean);
        const uniqueLabels = [...new Set(allLabels)].join(' | ');
        logToPopup(`Menu options found: ${uniqueLabels}`, 'warning');

        // Close the menu cleanly
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { success: false, reason: 'delete-option-missing' };
      }
      simulateClick(deleteOption);

      // ── Step 3: confirmation dialog ──────────────────────────────────────
      const dialog = await waitFor(() =>
        [...document.querySelectorAll('[role="dialog"]')].find(isVisible), 1500);

      if (!dialog) return { success: false, reason: 'confirmation-missing' };

      const confirmBtn = findLabelInContainer(dialog, CONFIRM_LABELS,
        ['button', '[role="button"]', '[role="menuitem"]', 'span', 'div']);
      if (!confirmBtn) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { success: false, reason: 'confirmation-missing' };
      }
      simulateClick(confirmBtn);

      // ── Step 4: wait for dialog to dismiss ───────────────────────────────
      const dialogGone = await waitForGone(() =>
        [...document.querySelectorAll('[role="dialog"]')].find(isVisible), 2000);
      if (!dialogGone) return { success: false, reason: 'deletion-not-verified' };

      // ── Step 5: verify chat is gone from the sidebar ─────────────────────
      await sleep(400);
      const chatGone = await waitForGone(() =>
        conversationStillVisible(key) ? {} : null, 2500);

      if (!chatGone) {
        logToPopup(`Dialog closed but "${target.name}" still visible in sidebar.`, 'warning');
        return { success: false, reason: 'deletion-not-verified' };
      }

      return { success: true, reason: '' };

    } catch (e) {
      console.error(e);
      return { success: false, reason: `error: ${e.message}` };
    }
  }

  // ─── Instagram Delete ───────────────────────────────────────────────────────
  async function executeInstagramDelete(target) {
    const { element: rowElement, link, key } = target;
    try {
      simulateClick(link || rowElement);

      // Wait for the conversation details button to appear in the chat header
      const detailsBtn = await waitFor(() =>
        document.querySelector(
          '[aria-label="Conversation information"],[aria-label="Details"],[aria-label="Conversation details"],' +
          'svg[aria-label="Details"],svg[aria-label="Conversation information"]'
        ), 4000);

      if (detailsBtn) {
        simulateClick(detailsBtn);
        // Wait for the details panel to open (delete button will appear)
        await waitFor(() =>
          [...document.querySelectorAll('button,[role="button"],[role="menuitem"]')]
            .find(el => isVisible(el) && matchesLabel(el.textContent, DELETE_LABELS)), 2500);
      }

      // Find delete option anywhere on screen (details panel or context menu)
      let deleteBtn = await waitFor(() => {
        const all = [...document.querySelectorAll('button,[role="button"],[role="menuitem"]')];
        return all.find(el => isVisible(el) && matchesLabel(el.textContent, DELETE_LABELS)) || null;
      }, 3000);

      // Fallback: right-click the row item for a context menu
      if (!deleteBtn) {
        rowElement.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, view: window, button: 2, buttons: 2,
        }));
        const ctxMenu = await waitFor(() =>
          [...document.querySelectorAll('[role="menu"],[role="dialog"]')].find(isVisible), 3000);
        if (ctxMenu) deleteBtn = findLabelInContainer(ctxMenu, DELETE_LABELS);
      }

      if (!deleteBtn) return { success: false, reason: 'delete-option-missing' };

      simulateClick(deleteBtn);

      const dialog = await waitFor(() =>
        [...document.querySelectorAll('[role="dialog"]')].find(isVisible), 4500);
      if (!dialog) return { success: false, reason: 'confirmation-missing' };

      const confirmBtn = findLabelInContainer(dialog, CONFIRM_LABELS,
        ['button', '[role="button"]', 'span', 'div']);
      if (!confirmBtn) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { success: false, reason: 'confirmation-missing' };
      }
      simulateClick(confirmBtn);

      const dialogGone = await waitForGone(() =>
        [...document.querySelectorAll('[role="dialog"]')].find(isVisible), 5000);
      if (!dialogGone) return { success: false, reason: 'deletion-not-verified' };

      await sleep(600);
      const chatGone = await waitForGone(() =>
        conversationStillVisible(key) ? {} : null, 4000);

      if (!chatGone) return { success: false, reason: 'deletion-not-verified' };

      return { success: true, reason: '' };

    } catch (e) {
      console.error(e);
      return { success: false, reason: `error: ${e.message}` };
    }
  }

})();
