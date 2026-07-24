document.addEventListener('DOMContentLoaded', async () => {

  // ─── Element refs ─────────────────────────────────────────────────────────
  const statusBadge          = document.getElementById('status-badge');
  const pageWarning          = document.getElementById('page-warning');
  const controlsSection      = document.getElementById('controls-section');
  const filterType           = document.getElementById('filter-type');
  const yearInputGroup       = document.getElementById('year-input-group');
  const filterYear           = document.getElementById('filter-year');
  const durationInputGroup   = document.getElementById('duration-input-group');
  const filterMonths         = document.getElementById('filter-months');
  const whitelistNames       = document.getElementById('whitelist-names');
  const delaySlider          = document.getElementById('delay-slider');
  const delayVal             = document.getElementById('delay-val');
  const maxChats             = document.getElementById('max-chats');
  const dryRun               = document.getElementById('dry-run');
  const deleteUndetectedAfterOlder = document.getElementById('delete-undetected-after-older');
  const btnStart             = document.getElementById('btn-start');
  const btnPause             = document.getElementById('btn-pause');
  const btnStop              = document.getElementById('btn-stop');
  const btnClearLog          = document.getElementById('btn-clear-log');
  const btnViewReport        = document.getElementById('btn-view-report');
  const btnCloseReport       = document.getElementById('btn-close-report');
  const consoleOutput        = document.getElementById('console-output');
  const reportPanel          = document.getElementById('report-panel');
  const reportTableContainer = document.getElementById('report-table-container');
  const runSummary           = document.getElementById('run-summary');

  let activeTabId     = null;
  let currentPlatform = null;

  // ─── Console logger ───────────────────────────────────────────────────────
  function log(text, type = 'info') {
    const line = document.createElement('div');
    line.className = `log-line ${type}`;
    line.innerText  = `[${new Date().toLocaleTimeString()}] ${text}`;
    consoleOutput.appendChild(line);
    consoleOutput.scrollTop = consoleOutput.scrollHeight;
  }

  // ─── Filter type toggle ───────────────────────────────────────────────────
  delaySlider.addEventListener('input', e => { delayVal.innerText = `${e.target.value}s`; });

  filterType.addEventListener('change', () => {
    yearInputGroup.classList.add('hidden');
    durationInputGroup.classList.add('hidden');
    if (filterType.value === 'year')     yearInputGroup.classList.remove('hidden');
    if (filterType.value === 'duration') durationInputGroup.classList.remove('hidden');
  });

  // ─── Load saved settings ──────────────────────────────────────────────────
  const settings = await new Promise(resolve =>
    chrome.storage.local.get({
      filterType: 'all', filterYear: 2025, filterMonths: 12,
      whitelist: '', delay: 4.5, maxChats: 25, dryRun: false,
      deleteUndetectedAfterOlder: false,
    }, resolve)
  );
  filterType.value     = settings.filterType;
  filterType.dispatchEvent(new Event('change'));
  filterYear.value     = settings.filterYear;
  filterMonths.value   = settings.filterMonths;
  whitelistNames.value = settings.whitelist;
  delaySlider.value    = settings.delay;
  delayVal.innerText   = `${settings.delay}s`;
  maxChats.value       = settings.maxChats;
  dryRun.checked       = settings.dryRun;
  deleteUndetectedAfterOlder.checked = settings.deleteUndetectedAfterOlder;

  // Auto-save
  const saveSettings = () => chrome.storage.local.set({
    filterType: filterType.value,
    filterYear: parseInt(filterYear.value) || 2025,
    filterMonths: parseInt(filterMonths.value) || 12,
    whitelist: whitelistNames.value,
    delay: parseFloat(delaySlider.value) || 4.5,
    maxChats: parseInt(maxChats.value) || 25,
    dryRun: dryRun.checked,
    deleteUndetectedAfterOlder: deleteUndetectedAfterOlder.checked,
  });
  [filterType, filterYear, filterMonths, whitelistNames, delaySlider, maxChats, dryRun, deleteUndetectedAfterOlder]
    .forEach(el => el.addEventListener('change', saveSettings));
  delaySlider.addEventListener('input', saveSettings);

  // ─── Clear log ────────────────────────────────────────────────────────────
  btnClearLog.addEventListener('click', () => {
    consoleOutput.innerHTML = '';
    log('Logs cleared.', 'system');
  });

  // ─── Run report ───────────────────────────────────────────────────────────
  function renderReport(entries) {
    if (!entries || entries.length === 0) {
      reportTableContainer.innerHTML =
        '<p style="padding:10px 12px;color:#4B5563;font-size:12px">No report data yet — run the automation first.</p>';
      return;
    }
    const ICON = { deleted: '✅', skipped: '⏭', failed: '❌', 'would-delete': '🔍' };
    const rows = entries.map(e =>
      `<tr class="report-row report-${e.status}">
        <td>${ICON[e.status] || '•'} ${e.status}</td>
        <td>${e.name || '—'}</td>
        <td>${e.date || '—'}</td>
        <td>${e.reason || '—'}</td>
        <td>${e.at ? new Date(e.at).toLocaleTimeString() : '—'}</td>
      </tr>`
    ).join('');
    reportTableContainer.innerHTML =
      `<table class="report-table">
        <thead><tr><th>Status</th><th>Name</th><th>Date</th><th>Reason</th><th>Time</th></tr></thead>
        <tbody>${rows}</tbody>
       </table>`;
  }

  btnViewReport.addEventListener('click', () => {
    chrome.storage.local.get({ lastRunReport: [] }, ({ lastRunReport }) => {
      renderReport(lastRunReport);
      reportPanel.classList.remove('hidden');
      reportPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
  btnCloseReport.addEventListener('click', () => reportPanel.classList.add('hidden'));

  // ─── Page detection ───────────────────────────────────────────────────────
  // Strategy: query ALL open tabs (no window filter) and find a matching URL.
  // This sidesteps every chrome.windows / currentWindow / lastFocusedWindow
  // quirk — the extension popup is not a tab, so it never appears in results.
  async function checkPage() {
    try {
      const allTabs = await chrome.tabs.query({});
      const hit = allTabs.find(t => {
        const u = t.url || t.pendingUrl || '';
        return u.includes('messenger.com') ||
               u.includes('facebook.com/messages') ||
               u.includes('instagram.com/direct');
      });

      if (hit) {
        activeTabId = hit.id;
        const url = hit.url || hit.pendingUrl || '';
        if (url.includes('messenger.com') || url.includes('facebook.com/messages')) {
          currentPlatform = 'messenger';
          enableControls('Messenger');
        } else {
          currentPlatform = 'instagram';
          enableControls('Instagram');
        }
      } else {
        currentPlatform = null;
        disableControls();
      }
    } catch (err) {
      console.error('[Social Cleanse] checkPage:', err);
      disableControls();
    }
  }

  // ─── Enable / disable ─────────────────────────────────────────────────────
  function enableControls(platformName) {
    pageWarning.classList.add('hidden');
    controlsSection.classList.remove('hidden');
    controlsSection.classList.remove('disabled');
    statusBadge.innerText   = `${platformName} Connected`;
    statusBadge.className   = 'status-badge ready';

    // Inject / ping the content script
    chrome.tabs.sendMessage(activeTabId, { action: 'GET_STATE' }, response => {
      if (chrome.runtime.lastError) {
        chrome.scripting.executeScript(
          { target: { tabId: activeTabId }, files: ['content.js'] },
          () => {
            if (chrome.runtime.lastError) {
              log('Could not inject script. Refresh the Messenger/Instagram tab.', 'warning');
            } else {
              log('Extension connected to tab.', 'system');
            }
          }
        );
        return;
      }
      if (response && response.state) updateUIState(response.state);
    });
  }

  function disableControls() {
    pageWarning.classList.remove('hidden');
    controlsSection.classList.add('hidden');
    controlsSection.classList.add('disabled');
    statusBadge.innerText = 'Unsupported Page';
    statusBadge.className = 'status-badge idle';
  }

  // ─── UI state machine ─────────────────────────────────────────────────────
  function updateUIState(state) {
    if (state === 'running') {
      statusBadge.innerText = 'Cleansing Active';
      statusBadge.className = 'status-badge running';
      btnStart.classList.add('hidden');
      btnPause.classList.remove('hidden');
      btnStop.classList.remove('hidden');
    } else if (state === 'paused') {
      statusBadge.innerText = 'Cleansing Paused';
      statusBadge.className = 'status-badge paused';
      btnStart.innerText    = '▶ Resume';
      btnStart.classList.remove('hidden');
      btnPause.classList.add('hidden');
      btnStop.classList.remove('hidden');
    } else {
      const plat = currentPlatform;
      statusBadge.innerText = plat
        ? `${plat.charAt(0).toUpperCase() + plat.slice(1)} Ready`
        : 'Ready';
      statusBadge.className = 'status-badge ready';
      btnStart.innerHTML    = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z"/></svg> Start Deletion';
      btnStart.classList.remove('hidden');
      btnPause.classList.add('hidden');
      btnStop.classList.add('hidden');
    }
  }

  // ─── Start ────────────────────────────────────────────────────────────────
  btnStart.addEventListener('click', () => {
    if (!activeTabId) return;
    const whitelist = whitelistNames.value
      .split(/[\n,]+/).map(n => n.trim()).filter(Boolean);

    const config = {
      action: 'START', platform: currentPlatform,
      filterType: filterType.value,
      filterYear: parseInt(filterYear.value) || 2025,
      filterMonths: parseInt(filterMonths.value) || 12,
      whitelist,
      delay: (parseFloat(delaySlider.value) || 4.5) * 1000,
      maxChats: parseInt(maxChats.value) || 25,
      dryRun: dryRun.checked,
      deleteUndetectedAfterOlder: deleteUndetectedAfterOlder.checked,
    };

    const send = () => {
      chrome.tabs.sendMessage(activeTabId, config, response => {
        if (chrome.runtime.lastError) {
          chrome.scripting.executeScript(
            { target: { tabId: activeTabId }, files: ['content.js'] },
            () => {
              if (chrome.runtime.lastError) {
                log('Auto-injection failed. Refresh the tab.', 'error');
              } else {
                log('Script injected — starting loop…', 'system');
                setTimeout(() => {
                  chrome.tabs.sendMessage(activeTabId, config, r => {
                    if (!chrome.runtime.lastError && r?.success) {
                      log('Automation started.', 'system');
                      updateUIState('running');
                    }
                  });
                }, 400);
              }
            }
          );
          return;
        }
        if (response?.success) { log('Automation started.', 'system'); updateUIState('running'); }
      });
    };
    send();
  });

  // ─── Pause ────────────────────────────────────────────────────────────────
  btnPause.addEventListener('click', () => {
    if (!activeTabId) return;
    chrome.tabs.sendMessage(activeTabId, { action: 'PAUSE' }, r => {
      if (r?.success) { log('Automation paused.', 'system'); updateUIState('paused'); }
    });
  });

  // ─── Stop ─────────────────────────────────────────────────────────────────
  btnStop.addEventListener('click', () => {
    if (!activeTabId) return;
    chrome.tabs.sendMessage(activeTabId, { action: 'STOP' }, r => {
      if (r?.success) { log('Automation stopped.', 'system'); updateUIState('idle'); }
    });
  });

  // ─── Live messages from content script ────────────────────────────────────
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'LOG') {
      log(message.text, message.level || 'info');
    } else if (message.type === 'STATE_CHANGE') {
      updateUIState(message.state);
    } else if (message.type === 'RUN_COMPLETE') {
      const report  = message.report || [];
      const deleted = report.filter(r => r.status === 'deleted').length;
      const skipped = report.filter(r => r.status === 'skipped' || r.status === 'would-delete').length;
      const failed  = report.filter(r => r.status === 'failed').length;
      runSummary.className = 'run-summary';
      runSummary.innerHTML =
        `<strong>Session complete</strong> — ` +
        `<span class="s-ok">${deleted} deleted</span>, ` +
        `<span class="s-skip">${skipped} skipped</span>, ` +
        `<span class="s-fail">${failed} failed</span>. ` +
        `<button id="btn-sum-view" class="btn-inline">View Report</button>`;
      runSummary.classList.remove('hidden');
      document.getElementById('btn-sum-view')?.addEventListener('click', () => {
        renderReport(report);
        reportPanel.classList.remove('hidden');
      });
    }
  });

  // ─── Startup: replay background logs, then detect page ───────────────────
  chrome.storage.local.get({ liveLogs: [], liveState: {} }, ({ liveLogs, liveState }) => {
    if (liveLogs.length > 0) {
      const sep = document.createElement('div');
      sep.className   = 'log-line system';
      sep.textContent = `─── Resumed — ${liveLogs.length} background log(s) ───`;
      consoleOutput.appendChild(sep);

      liveLogs.forEach(entry => {
        const line = document.createElement('div');
        line.className = `log-line ${entry.level || 'info'}`;
        const ts = entry.at ? new Date(entry.at).toLocaleTimeString() : '';
        line.innerText = `[${ts}] ${entry.text}`;
        consoleOutput.appendChild(line);
      });
      consoleOutput.scrollTop = consoleOutput.scrollHeight;
      chrome.storage.local.set({ liveLogs: [] });
    }

    if (liveState.state && liveState.state !== 'idle') {
      updateUIState(liveState.state);
    }

    checkPage();
  });

});
