// ─── Social Cleanse – Background Service Worker ─────────────────────────────
// Handles badge updates, desktop notifications, and log/state persistence so
// the deletion loop can keep running after the popup is closed.

const BADGE_COLOR_RUNNING = '#6366f1'; // indigo
const BADGE_COLOR_DONE    = '#10b981'; // green
const BADGE_COLOR_FAILED  = '#ef4444'; // red

chrome.runtime.onInstalled.addListener(() => {
  console.log('[Social Cleanse] Extension installed / updated.');
  chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR_RUNNING });
});

// ─── Message Router ──────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender?.tab?.id;

  switch (message.type) {

    // A log line from the content script
    case 'LOG':
      persistLog(message.text, message.level || 'info');
      break;

    // Automation state changed (running / paused / idle)
    case 'STATE_CHANGE':
      persistState(message.state, tabId);
      updateBadgeForState(message.state, tabId);
      break;

    // Deleted-count tick – update badge number
    case 'BADGE_UPDATE':
      persistState(null, tabId, message.deletedCount);
      if (message.deletedCount > 0) {
        chrome.action.setBadgeText({ text: String(message.deletedCount), tabId });
      }
      break;

    // Session finished – show desktop notification, green badge
    case 'RUN_COMPLETE': {
      const report   = message.report || [];
      const deleted  = report.filter(r => r.status === 'deleted').length;
      const failed   = report.filter(r => r.status === 'failed').length;

      const badgeColor = failed > 0 ? BADGE_COLOR_FAILED : BADGE_COLOR_DONE;
      chrome.action.setBadgeBackgroundColor({ color: badgeColor, tabId });
      chrome.action.setBadgeText({ text: deleted > 0 ? `✓${deleted}` : '✓', tabId });

      // Desktop notification
      chrome.notifications.create('run-complete-' + Date.now(), {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: 'Social Cleanse – Done',
        message: `${deleted} chat${deleted !== 1 ? 's' : ''} deleted` +
                 (failed > 0 ? `, ${failed} failed` : '') + '.',
        priority: 1,
      }, () => { void chrome.runtime.lastError; });
      break;
    }
    case 'MAIN_WORLD_CLICK': {
      chrome.scripting.executeScript({
        target: { tabId: tabId },
        world: 'MAIN',
        args: [message.clickId, message.cx, message.cy],
        func: (clickId, cx, cy) => {
          const el = document.querySelector(`[data-tg-click-id="${clickId}"]`);
          if (el) {
            el.dispatchEvent(new MouseEvent('click', {
              bubbles: true,
              cancelable: true,
              clientX: cx,
              clientY: cy
            }));
            el.removeAttribute('data-tg-click-id');
          }
        }
      }, () => {
        sendResponse({ success: true });
      });
      return true; // keep channel open
    }
  }
});

// ─── Persist Helpers ─────────────────────────────────────────────────────────
const LOG_KEY   = 'liveLogs';
const STATE_KEY = 'liveState';
const MAX_LOGS  = 300;

function persistLog(text, level) {
  chrome.storage.local.get({ [LOG_KEY]: [] }, ({ [LOG_KEY]: logs }) => {
    logs.push({ text, level, at: Date.now() });
    if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
    chrome.storage.local.set({ [LOG_KEY]: logs });
  });
}

function persistState(state, tabId, deletedCount) {
  chrome.storage.local.get({ [STATE_KEY]: {} }, ({ [STATE_KEY]: cur }) => {
    const next = { ...cur };
    if (state !== null && state !== undefined) next.state = state;
    if (deletedCount !== undefined)            next.deletedCount = deletedCount;
    if (tabId)                                 next.tabId = tabId;
    next.updatedAt = Date.now();
    chrome.storage.local.set({ [STATE_KEY]: next });
  });
}

function updateBadgeForState(state, tabId) {
  if (state === 'running') {
    chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR_RUNNING, tabId });
    chrome.action.setBadgeText({ text: '▶', tabId });
  } else if (state === 'paused') {
    chrome.action.setBadgeBackgroundColor({ color: '#f59e0b', tabId });
    chrome.action.setBadgeText({ text: '⏸', tabId });
  } else {
    // idle – clear badge after a short delay so the ✓ result stays visible
    setTimeout(() => {
      chrome.action.getBadgeText({ tabId }, text => {
        if (!text || text === '▶' || text === '⏸') {
          chrome.action.setBadgeText({ text: '', tabId });
        }
      });
    }, 8000);
  }
}
