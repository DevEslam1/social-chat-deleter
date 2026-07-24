(function() {
  if (window.hasSocialDeleterInjected) return;
  window.hasSocialDeleterInjected = true;

  const DELETE_LABELS = [
    'delete', 'delete chat', 'delete conversation', 'permanently delete', 'remove conversation', 'remove',
    'حذف', 'حذف المحادثة', 'حذف الدردشة', 'مسح', 'إزالة',
    'supprimer', 'effacer', 'supprimer la conversation',
    'eliminar', 'borrar', 'eliminar conversación',
    'löschen', 'konversation löschen',
    'excluir', 'apagar', 'excluir conversa',
    'sil', 'konuşmayı sil',
    'hapus', 'hapus percakapan',
    'elimina', 'elimina conversazione',
    'हटाएं', 'हटाएँ',
  ];

  const CONFIRM_LABELS = [
    'delete', 'delete chat', 'permanently delete', 'confirm', 'ok', 'yes', 'delete anyway',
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

  let state = 'idle';
  let deletedCount = 0;
  let config = {};
  let currentTimer = null;
  let processedChats = new Set();
  let runReport = [];
  let dateCache = new Map();
  let hasEncounteredOlderChat = false;

  function logToPopup(text, level = 'info') {
    console.log(`[Social Cleanse] [${level}] ${text}`);
    try { chrome.runtime.sendMessage({ type: 'LOG', text, level }, () => void chrome.runtime.lastError); } catch(e){}
  }
  function sendStateChange(s) {
    state = s;
    try { chrome.runtime.sendMessage({ type: 'STATE_CHANGE', state: s }, () => void chrome.runtime.lastError); } catch(e){}
  }
  function recordOutcome(status, chat, reason='') {
    runReport.push({ status, name: chat.name, date: chat.dateText||'', reason, key: chat.key, at: new Date().toISOString() });
    if (runReport.length > 500) runReport.shift();
    chrome.storage.local.set({ lastRunReport: runReport, lastRunUpdatedAt: Date.now() });
  }
  function emitFinalReport() {
    const failed = runReport.filter(r=>r.status==='failed');
    const deleted = runReport.filter(r=>r.status==='deleted').length;
    const skipped = runReport.filter(r=>r.status==='skipped'||r.status==='would-delete').length;
    if (failed.length>0) {
      logToPopup(`⚠️ ${failed.length} failed:`, 'error');
      failed.forEach(f=>logToPopup(` • "${f.name}" — ${f.reason}`, 'error'));
    }
    logToPopup(`Done: ${deleted} deleted, ${skipped} skipped, ${failed.length} failed.`, 'system');
    try { chrome.runtime.sendMessage({ type: 'RUN_COMPLETE', report: runReport }, ()=>void chrome.runtime.lastError); } catch(e){}
  }

  async function simulateClick(el) {
    if (!el) return;
    try { el.focus(); } catch(e){}
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const clickId = 'tg-click-' + Math.random().toString(36).substring(2, 9);
    el.setAttribute('data-tg-click-id', clickId);
    await new Promise(resolve => {
      chrome.runtime.sendMessage({
        type: 'MAIN_WORLD_CLICK',
        clickId: clickId,
        cx: cx,
        cy: cy
      }, () => {
        try { el.removeAttribute('data-tg-click-id'); } catch(e){}
        resolve();
      });
    });
  }
  function isVisible(el) {
    if (!el) return false;
    const s = window.getComputedStyle(el);
    return s.display!=='none' && s.visibility!=='hidden' && el.getClientRects().length>0;
  }
  function sleep(ms){ return new Promise(r=>{ currentTimer=setTimeout(r,ms); }); }
  function waitFor(getEl, timeout=4000){
    const ex=getEl(); if(ex) return Promise.resolve(ex);
    return new Promise(res=>{
      let obs; const finish=v=>{obs?.disconnect(); clearTimeout(t); res(v);};
      const t=setTimeout(()=>finish(null), timeout);
      obs=new MutationObserver(()=>{ const el=getEl(); if(el) finish(el); });
      obs.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['style','class','aria-hidden','hidden']});
    });
  }
  function waitForGone(getEl, timeout=5000){
    if(!getEl()) return Promise.resolve(true);
    return new Promise(res=>{
      let obs; const finish=v=>{obs?.disconnect(); clearTimeout(t); res(v);};
      const t=setTimeout(()=>finish(false), timeout);
      obs=new MutationObserver(()=>{ if(!getEl()) finish(true); });
      obs.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['style','class','aria-hidden','hidden']});
    });
  }

  function matchesLabel(text, labels){
    const t=text.replace(/[\u200e\u200f\u202a-\u202e\u2060-\u206f\u200b-\u200d]/g,'').trim().toLowerCase();
    if(!t) return false;
    return labels.some(l=>{
      const ll=l.replace(/[\u200e\u200f\u202a-\u202e\u2060-\u206f\u200b-\u200d]/g,'').trim().toLowerCase();
      return t===ll || t.includes(ll);
    });
  }
  function findLabelInContainer(container, labels, selectors=null){
    const SEL=selectors||['[role="menuitem"]','[role="menuitemradio"]','[role="option"]','button','[role="button"]','span','div'];
    const SKIP=new Set(['h1','h2','h3','h4','h5','h6']);
    for(const sel of SEL){
      for(const el of container.querySelectorAll(sel)){
        if(SKIP.has(el.tagName.toLowerCase())) continue;
        if(!isVisible(el)) continue;
        const txt=el.textContent.trim();
        if(txt.length>60) continue;
        if(matchesLabel(txt, labels)) return el;
      }
    }
    return null;
  }
  function findVisibleDeleteMenu(){
    const popups=document.querySelectorAll('[role="menu"],[role="listbox"],[role="dialog"],div[style*="position: absolute"],div[style*="position: fixed"]');
    for(const p of popups){
      if(isVisible(p) && findLabelInContainer(p, DELETE_LABELS)) return p;
    }
    // Instagram sometimes renders menu as div with role dialog but labels inside
    for(const p of document.querySelectorAll('div[role="menu"], div[role="dialog"]')){
      if(isVisible(p) && p.textContent.toLowerCase().includes('delete')) return p;
    }
    // Fall back to document.body if Delete menu item is visible anywhere
    if (findLabelInContainer(document.body, DELETE_LABELS, ['div[role="button"]', 'button'])) {
      return document.body;
    }
    return null;
  }

  function findConversationRowMenuButton(row){
    const rowRect=row.getBoundingClientRect();
    // Fast path: Instagram More button
    const moreBtn=row.querySelector('button[aria-label*="More" i], div[role="button"][aria-label*="More" i], button[aria-label*="options" i]');
    if(moreBtn && isVisible(moreBtn)) return moreBtn;

    // Look for small 3-dot button on right side
    for(const btn of row.querySelectorAll('button, [role="button"]')){
      if(!isVisible(btn)) continue;
      if(btn.closest('header,nav,[role="banner"]')) continue;
      const r=btn.getBoundingClientRect();
      if(r.width===0 || r.width>56 || r.height>56) continue;
      if(r.left < rowRect.left + rowRect.width*0.5) continue;
      if(btn.querySelector('svg')) return btn;
    }

    const keywords=['more','option','menu','action','setting','gear','\u062e\u064a\u0627\u0631','\u0642\u0627\u0626\u0645\u0629'];
    const cands=[];
    let scope=row;
    for(let d=0; scope && d<8 && scope!==document.body; d++, scope=scope.parentElement){
      for(const b of scope.querySelectorAll('[role="button"],button,[aria-haspopup]')){
        if(cands.includes(b) || b.closest('header,nav')) continue;
        const r=b.getBoundingClientRect();
        const vert=r.bottom>=rowRect.top-20 && r.top<=rowRect.bottom+20;
        const horiz=r.right>=rowRect.left && r.left<=rowRect.right+60;
        if(!vert||!horiz||!r.width) continue;
        const label=`${b.getAttribute('aria-label')||''} ${b.getAttribute('title')||''}`.toLowerCase();
        if(b.hasAttribute('aria-haspopup') || keywords.some(k=>label.includes(k)) || b.querySelector('svg')) cands.push(b);
      }
    }
    return cands.find(b=>b.hasAttribute('aria-haspopup')) || cands[0] || null;
  }

  function extractConvId(row){
    const link=row.matches('a[href]')?row:row.querySelector('a[href]');
    if(!link) return null;
    const m=(link.href||'').match(/\/t\/([^/?#]+)/);
    return m?m[1]:null;
  }
  function chatKey(row, name, dateText){
    const id=extractConvId(row);
    if(id) return `conv:${id}`;
    const link=row.matches('a[href]')?row:row.querySelector('a[href]');
    if(link?.href) return link.href;
    return `${name.trim().toLowerCase()}|${(dateText||'').trim().toLowerCase()}`;
  }
  function conversationStillVisible(key){
    if(key.startsWith('conv:')){
      const id=key.replace('conv:','');
      if([...document.querySelectorAll('a[href]')].some(a=>a.href.includes(`/t/${id}`) && isVisible(a))) return true;
      return [...document.querySelectorAll('div[role="row"],div[role="listitem"],div[role="button"]')].some(r=>isVisible(r) && r.innerHTML.includes(id));
    }
    if(key.startsWith('http')){
      return [...document.querySelectorAll('a[href]')].some(a=>a.href===key && isVisible(a));
    }
    const name=key.split('|')[0].trim().toLowerCase();
    if(!name) return false;
    return [...document.querySelectorAll('div[role="row"],div[role="listitem"],div[role="button"],a[href*="/direct/"]')].some(el=>isVisible(el) && el.textContent.toLowerCase().includes(name));
  }

  // Date parsing (kept simple, safe)
  const STRICT_DATE_RE=new RegExp('^('+'\\d+\\s*[smhdwy]'+'|'+'\\d+\\s*(sec|second|min|minute|hr|hour|day|wk|week|mo|month|yr|year)s?'+'|'+'yesterday|today|just now|now'+'|'+'mon|tue|wed|thu|fri|sat|sun'+'|'+'20\\d{2}'+'|'+'\\d{1,4}[\\/\\.-]\\d{1,2}[\\/\\.-]\\d{1,4}'+'|'+'(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*'+'(?:\\s+\\d{1,2}(?:,?\\s*\\d{4})?)?'+')$','i');
  function isStrictDatePattern(t){ return STRICT_DATE_RE.test(t.trim()); }
  function tryParseDate(text){
    if(!text) return null;
    let clean=text.trim().toLowerCase();
    const now=new Date();
    if(['today','just now','now'].includes(clean)) return now;
    if(clean==='yesterday') return new Date(now.getTime()-86400000);
    const days=['sun','mon','tue','wed','thu','fri','sat'];
    const idx=days.findIndex(d=>clean.startsWith(d));
    if(idx!==-1){ let diff=now.getDay()-idx; if(diff<=0) diff+=7; return new Date(now.getTime()-diff*86400000); }
    if(/^\d{4}$/.test(clean)){ const y=parseInt(clean); if(y>=2000&&y<=now.getFullYear()) return new Date(y,0,1); }
    const rel=clean.match(/^(\d+)\s*([a-z]+)$/);
    if(rel){
      const v=parseInt(rel[1]); const u=rel[2].toLowerCase();
      if(u.startsWith('s')) return new Date(now-v*1000);
      if(u.startsWith('m') && !u.startsWith('mo')) return new Date(now-v*60000);
      if(u.startsWith('h')) return new Date(now-v*3600000);
      if(u.startsWith('d')) return new Date(now-v*86400000);
      if(u.startsWith('w')) return new Date(now-v*7*86400000);
      if(u.startsWith('mo')) return new Date(now.getFullYear(), now.getMonth()-v, now.getDate());
      if(u.startsWith('y')) return new Date(now.getFullYear()-v, now.getMonth(), now.getDate());
    }
    const parsed=Date.parse(clean.replace(/•.*$/,'').trim());
    if(!isNaN(parsed)){ const d=new Date(parsed); if(d.getFullYear()===1970) d.setFullYear(now.getFullYear()); return d; }
    return null;
  }
  function parseDateFromRow(row, key=null){
    if(key && dateCache.has(key)) return dateCache.get(key);
    const result=(()=>{
      for(const t of row.querySelectorAll('time[datetime]')){
        const iso=t.getAttribute('datetime'); if(iso){ const d=new Date(iso); if(!isNaN(d)) return {date:d,text:t.textContent.trim()||iso};}
      }
      for(const el of row.querySelectorAll('span')){
        if(el.children.length>0) continue;
        const raw=el.textContent.trim(); if(!raw||raw.length>30) continue;
        const clean=raw.replace(/^[•·.\s]+|[•·.\s]+$/g,'').replace(/\bago\b/i,'').trim();
        if(!isStrictDatePattern(clean)) continue;
        const d=tryParseDate(clean); if(d) return {date:d,text:clean};
      }
      return null;
    })();
    if (result) {
      console.log(`[Debug] parseDateFromRow parsed date successfully: "${result.text}" (${result.date.toISOString()})`);
    } else {
      console.log(`[Debug] parseDateFromRow failed to parse date for row. HTML: ${row.outerHTML.substring(0, 150)}`);
    }
    if(key&&result) dateCache.set(key,result);
    return result;
  }

  function isWhitelisted(name){
    if(!config.whitelist||config.whitelist.length===0) return false;
    const l=name.toLowerCase();
    return config.whitelist.some(item=>{ const ci=item.toLowerCase(); return l.includes(ci)||ci.includes(l); });
  }

  // ─── FIXED: Chat Links ────────────────────────────────────────────────
  function getScrollContainer(){
    const chatBtns = [...document.querySelectorAll('div[role="button"]')].filter(btn => !btn.closest('[role="presentation"]'));
    for (const btn of chatBtns) {
      let parent = btn.parentElement;
      while (parent && parent !== document.body) {
        if (parent.getAttribute('role') === 'presentation') break;
        if (parent.scrollWidth > parent.scrollHeight) {
          parent = parent.parentElement;
          continue;
        }
        const s = window.getComputedStyle(parent);
        if (s.overflowY === 'auto' || s.overflowY === 'scroll') return parent;
        parent = parent.parentElement;
      }
    }
    // Fallback: search all divs on page (ignoring presentation role and horizontal scroll)
    const divs = document.querySelectorAll('div');
    for (const div of divs) {
      if (div.getAttribute('role') === 'presentation') continue;
      if (div.scrollWidth > div.scrollHeight) continue;
      const s = window.getComputedStyle(div);
      if (s.overflowY === 'auto' || s.overflowY === 'scroll') {
        if (div.querySelector('[role="button"]')) return div;
      }
    }
    return null;
  }

  function getChatLinks(){
    if(config.platform==='messenger'){
      const sel='a[href*="/t/"], a[href*="messenger.com/t/"]';
      return [...document.querySelectorAll(sel)].filter(isVisible);
    }
    // Instagram 2025 - try anchors, then rows
    const anchorSel=['a[href*="/direct/t/"]','a[href*="/direct/c/"]','a[href*="/direct/m/"]','div[role="listitem"] a','div[role="row"] a'];
    let raw=[...document.querySelectorAll(anchorSel.join(','))].filter(el=>{
      if(!isVisible(el)) return false;
      const h=(el.getAttribute('href')||'').toLowerCase();
      if(h==='/direct/'||h.includes('/direct/inbox')||h.includes('/direct/requests')||h.includes('/direct/new')) return false;
      return true;
    });
    if(raw.length===0){
      // Instagram 2026 scrollable container and generic role="button" elements
      const container = getScrollContainer();
      const selectors = [
        'div[role="listitem"]',
        'div[role="row"]'
      ];
      let candidates = [...document.querySelectorAll(selectors.join(','))];
      if (container) {
        candidates = candidates.concat([...container.querySelectorAll('div[role="button"]')]);
      }
      raw=candidates.filter(el=>{
        if(!isVisible(el)) return false;
        const t=el.textContent.trim();
        if(t.length<3||t.length>600) return false;
        if(!el.querySelector('span')) return false;
        if(['Primary','General','Requests','Messages','Direct','Notes'].some(x=>t.startsWith(x) && t.length<20)) return false;
        return true;
      });
    }
    const links = raw;
    console.log(`[Debug] getChatLinks found ${links.length} chats in DOM.`);
    return links;
  }

  async function scrollSidebarDown(){
    try{
      const links=getChatLinks();
      if(links.length>0) {
        console.log(`[Debug] Triggering scrollIntoView on last element of list...`);
        links[links.length-1].scrollIntoView({block:'end',behavior:'instant'});
      }
      let scrollable = getScrollContainer();
      if(scrollable){
        const oldScrollTop = scrollable.scrollTop;
        scrollable.scrollTop+=700;
        scrollable.dispatchEvent(new Event('scroll',{bubbles:true}));
        const newScrollTop = scrollable.scrollTop;
        if (newScrollTop > oldScrollTop) {
          logToPopup(`[Debug] Scroll container moved: ${oldScrollTop} -> ${newScrollTop}`, 'success');
        } else {
          logToPopup(`[Debug] Scroll position did not increase (at bottom? value: ${oldScrollTop})`, 'warning');
        }
      } else {
        logToPopup(`[Debug] Scroll container not found, using window fallback.`, 'warning');
        window.scrollBy(0,700);
      }
    }catch(e){
      logToPopup(`[Debug] scrollSidebarDown failed: ${e.message}`, 'error');
    }
  }

  function findMessengerChat(){
    const links=getChatLinks();
    for(const link of links){
      const row=link.closest('[role="row"],[role="gridcell"],li')||link.parentElement||link;
      const nameNode=row.querySelector('span[dir="auto"]')||link.querySelector('span[dir="auto"]')||row.querySelector('span');
      if(!nameNode) continue;
      const name=nameNode.textContent.trim(); if(!name) continue;
      const key=chatKey(row,name,''); if(processedChats.has(key)) continue;
      const dateResult=parseDateFromRow(row,key);
      return {element:row,link,name,dateText:dateResult?.text||'',parsedDate:dateResult?.date||null,key};
    }
    return null;
  }

  function findInstagramChat(){
    const links=getChatLinks();
    for(const link of links){
      const row=link.closest('[role="row"],[role="listitem"],div[role="button"]')||link.parentElement||link;
      if(!isVisible(row)) continue;
      const nameNode=row.querySelector('span[dir="auto"]')||row.querySelector('span');
      let name=nameNode?nameNode.textContent.trim():'';
      if(!name||name.length>80){
        const raw=(link.textContent||row.textContent||'').trim();
        name=raw.split('\n')[0].split('·')[0].trim();
      }
      if(!name||['Direct','Primary','General','Requests','Messages','Notes'].includes(name)) continue;
      if(name.length<2) continue;
      const key=chatKey(row,name,''); if(processedChats.has(key)) continue;
      const dateResult=parseDateFromRow(row,key);
      return {element:row,link,name,dateText:dateResult?.text||'',parsedDate:dateResult?.date||null,key};
    }
    return null;
  }

  async function findNextTargetChat(){
    if(config.platform==='messenger') return findMessengerChat();
    if(config.platform==='instagram') return findInstagramChat();
    return null;
  }

  function markSkipped(el){ el.style.opacity='0.35'; el.style.outline='2px solid #f59e0b'; }
  function markDryRun(el){
    el.style.outline='3px solid #6366f1'; el.style.borderRadius='6px'; el.style.position='relative';
    if(el.querySelector('.__dry-badge')) return;
    const b=document.createElement('span'); b.className='__dry-badge'; b.textContent='🗑 DRY RUN';
    b.style.cssText='position:absolute;top:4px;right:4px;background:#6366f1;color:#fff;font-size:10px;padding:2px 6px;border-radius:4px;z-index:9999;pointer-events:none;font-family:system-ui;font-weight:600;';
    el.appendChild(b);
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse)=>{
    if(message.action==='GET_STATE'){ sendResponse({state}); }
    else if(message.action==='START'){
      config=message; deletedCount=0; processedChats=new Set(); runReport=[]; dateCache=new Map(); hasEncounteredOlderChat=false;
      chrome.storage.local.set({lastRunReport:[],lastRunUpdatedAt:Date.now()});
      sendStateChange('running'); logToPopup('Automation started...','system'); runLoop(); sendResponse({success:true});
    } else if(message.action==='PAUSE'){
      sendStateChange('paused'); if(currentTimer) clearTimeout(currentTimer); logToPopup('Paused','warning'); sendResponse({success:true});
    } else if(message.action==='STOP'){
      sendStateChange('idle'); if(currentTimer) clearTimeout(currentTimer); logToPopup('Stopped','system'); emitFinalReport(); sendResponse({success:true});
    }
    return false;
  });

  async function fastScanToTarget(){
    if(config.filterType==='all') return;
    logToPopup('⏩ Fast scan to date boundary...','system');
    function isTargetDate(date){
      if(!date) return false; const now=new Date();
      if(config.filterType==='year') return date.getFullYear()<config.filterYear;
      if(config.filterType==='duration'){
        const months=(now.getFullYear()-date.getFullYear())*12+now.getMonth()-date.getMonth();
        return months>=config.filterMonths;
      }
      return false;
    }
    let scrolls=0, stale=0, lastChatKey=null;
    while(state==='running' && scrolls<300){
      const links=getChatLinks();
      let currentLastKey=null;
      if(links.length>0){
        const last=links[links.length-1];
        const row=last.closest('[role="row"],[role="listitem"],li,div[role="button"]')||last;
        currentLastKey=chatKey(row,last.textContent,'');
        const res=parseDateFromRow(row, currentLastKey);
        
        // Log details about last parsed chat row
        const nameNode = row.querySelector('span[dir="auto"]') || row.querySelector('span');
        const chatName = nameNode ? nameNode.textContent.trim() : last.textContent.substring(0, 20).trim();
        logToPopup(`[Debug] Scan scroll ${scrolls}: Last visible chat is "${chatName}", parsed date: ${res ? res.text : 'none'}`, 'info');
        
        if(res && isTargetDate(res.date)){
          logToPopup(`🎯 First match at scroll ${scrolls}: ${res.text}`,'success');
          return;
        }
      } else {
        logToPopup(`[Debug] Scan scroll ${scrolls}: No chats found in DOM.`, 'warning');
      }
      if(currentLastKey && currentLastKey===lastChatKey){
        if(++stale>=12){
          logToPopup(`[Debug] Scroll did not fetch new items. End of list reached (stale key: ${currentLastKey}).`, 'warning');
          return;
        }
      }
      else { stale=0; lastChatKey=currentLastKey; }
      await scrollSidebarDown();
      await sleep(250); scrolls++;
    }
  }

  async function runLoop(){
    let empty=0;
    await fastScanToTarget();
    if(state!=='running') return;
    while(state==='running'){
      if(deletedCount>=config.maxChats){ logToPopup(`Limit ${config.maxChats} reached`,'system'); sendStateChange('idle'); emitFinalReport(); break; }
      try{
        const target=await findNextTargetChat();
        if(!target){
          if(++empty>8){ logToPopup('No more chats found','system'); sendStateChange('idle'); emitFinalReport(); break; }
          await scrollSidebarDown(); await sleep(1200); continue;
        }
        empty=0;
        logToPopup(`Evaluating: "${target.name}" (${target.dateText||'no date'})`);
        if(isWhitelisted(target.name)){
          logToPopup(`Skipping whitelisted: "${target.name}"`,'warning');
          processedChats.add(target.key); recordOutcome('skipped',target,'whitelisted'); markSkipped(target.element); await sleep(150); continue;
        }
        if(config.filterType!=='all'){
          const d=target.parsedDate;
          if(!d){
            if(config.deleteUndetectedAfterOlder && hasEncounteredOlderChat) {
              logToPopup(`Undetected date for "${target.name}", but deleting anyway because we already encountered an older chat.`,'info');
            } else {
              logToPopup(`No date for "${target.name}" - skipping`,'warning');
              processedChats.add(target.key); recordOutcome('skipped',target,'date-unknown'); markSkipped(target.element); await sleep(150); continue;
            }
          } else {
            let isOlder = false;
            if(config.filterType==='year' && d.getFullYear()<config.filterYear){
              isOlder = true;
            } else if(config.filterType==='duration'){
              const now=new Date(); const months=(now.getFullYear()-d.getFullYear())*12+now.getMonth()-d.getMonth();
              if(months>=config.filterMonths){
                isOlder = true;
              }
            }
            if (isOlder) {
              hasEncounteredOlderChat = true;
            } else {
              // Too recent
              processedChats.add(target.key); recordOutcome('skipped',target,'too-recent'); markSkipped(target.element); await sleep(150); continue;
            }
          }
        }
        if(config.dryRun){
          logToPopup(`[DRY] Would delete "${target.name}"`,'info');
          processedChats.add(target.key); recordOutcome('would-delete',target,'dry-run'); markDryRun(target.element); await sleep(300); continue;
        }

        logToPopup(`Deleting "${target.name}"...`,'system');
        let result;
        if(config.platform==='messenger') result=await executeMessengerDelete(target);
        else result=await executeInstagramDelete(target);

        if(result.success){
          deletedCount++; processedChats.add(target.key); recordOutcome('deleted',target,'');
          logToPopup(`✅ Deleted "${target.name}"`,'success');
          try{ chrome.runtime.sendMessage({type:'BADGE_UPDATE',deletedCount},()=>void chrome.runtime.lastError);}catch(e){}
          const rawDelay = parseFloat(config.delay) || 4.5;
          const delayMs = rawDelay > 100 ? rawDelay : rawDelay * 1000;
          await sleep(delayMs + Math.random() * 1500);
        } else {
          const attempts=(processedChats.has(target.key)?1:0);
          if(result.reason==='row-menu-not-found' || result.reason==='delete-option-missing'){
            logToPopup(`Menu not found for "${target.name}" - will retry once`,'warning');
            await sleep(1000); // retry will happen next loop if not in processed set
            // mark as processed after 2 fails
            if(runReport.filter(r=>r.name===target.name && r.status==='failed').length>=1){
              processedChats.add(target.key); recordOutcome('failed',target,result.reason);
            }
          } else {
            processedChats.add(target.key); recordOutcome('failed',target,result.reason);
            logToPopup(`❌ Failed "${target.name}": ${result.reason}`,'error');
          }
          await sleep(800);
        }
      }catch(e){
        logToPopup(`Loop error: ${e.message}`,'error'); await sleep(1000);
      }
    }
  }

  async function executeMessengerDelete(target){
    const {element:rowElement,link,key}=target;
    try{
      rowElement.scrollIntoView({block:'center',behavior:'instant'}); await sleep(250);
      let menuBtn=findConversationRowMenuButton(rowElement);
      let menuContainer=null;
      if(menuBtn){ await simulateClick(menuBtn); menuContainer=await waitFor(findVisibleDeleteMenu,1500); }
      if(!menuContainer){
        const rect=rowElement.getBoundingClientRect();
        rowElement.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,button:2,clientX:rect.left+50,clientY:rect.top+20}));
        menuContainer=await waitFor(findVisibleDeleteMenu,1200);
      }
      if(!menuContainer) return {success:false,reason:'menu-not-found'};
      const del=findLabelInContainer(menuContainer,DELETE_LABELS);
      if(!del){ document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return {success:false,reason:'delete-option-missing'}; }
      await simulateClick(del);
      const dialog=await waitFor(()=>[...document.querySelectorAll('[role="dialog"]')].find(isVisible),1500);
      if(!dialog) return {success:false,reason:'confirmation-missing'};
      const confirm=findLabelInContainer(dialog,CONFIRM_LABELS,['button','[role="button"]']);
      if(!confirm){ document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return {success:false,reason:'confirmation-missing'}; }
      await simulateClick(confirm);
      const gone=await waitForGone(()=>[...document.querySelectorAll('[role="dialog"]')].find(isVisible),2000);
      if(!gone) return {success:false,reason:'deletion-not-verified'};
      await sleep(400);
      const chatGone=await waitForGone(()=>conversationStillVisible(key)?{}:null,2500);
      if(!chatGone) return {success:false,reason:'deletion-not-verified'};
      return {success:true,reason:''};
    }catch(e){ return {success:false,reason:`error:${e.message}`}; }
  }

  function findConfirmationModal() {
    const buttons = [...document.querySelectorAll('button')].filter(isVisible);
    const deleteBtn = buttons.find(b => matchesLabel(b.textContent, CONFIRM_LABELS));
    const cancelLabels = ['cancel','cancel chat','not now','dismiss','إلغاء','الغاء','abbrechen','annuler','cancelar','annulla','batal','iptal','close','close chat'];
    const cancelBtn = buttons.find(b => matchesLabel(b.textContent, cancelLabels) || (!matchesLabel(b.textContent, CONFIRM_LABELS) && b.textContent.trim().length > 0));
    if (deleteBtn && cancelBtn) {
      let parent = deleteBtn.parentElement;
      while (parent && parent !== document.body) {
        if (parent.contains(cancelBtn)) return parent;
        parent = parent.parentElement;
      }
    }
    return null;
  }

  async function executeInstagramDelete(target){
    const {element:rowElement, name:chatName}=target;
    try{
      logToPopup(`[Debug] Hovering chat row for "${chatName}"...`,'info');
      rowElement.scrollIntoView({block:'center',behavior:'instant'}); await sleep(400);
      const rect=rowElement.getBoundingClientRect();
      const hx=rect.left+rect.width*0.75; const hy=rect.top+rect.height/2;
      for(const type of ['pointerenter','mouseenter','mouseover','mousemove']){
        try{
          rowElement.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,clientX:hx,clientY:hy}));
          const a=rowElement.querySelector('a')||rowElement;
          if(a!==rowElement) a.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,clientX:hx,clientY:hy}));
        }catch(e){}
      }
      await sleep(700);
      let menuBtn=findConversationRowMenuButton(rowElement);
      let menuContainer=null;
      if(menuBtn){
        logToPopup(`[Debug] Clicking 3-dots options menu button...`,'info');
        try{ menuBtn.style.setProperty('opacity','1','important'); menuBtn.style.setProperty('visibility','visible','important'); menuBtn.style.setProperty('pointer-events','auto','important'); }catch(e){}
        await simulateClick(menuBtn);
        menuContainer=await waitFor(findVisibleDeleteMenu,2500);
      }
      if(!menuContainer){
        logToPopup(`[Debug] 3-dots menu not found, attempting contextmenu right-click fallback...`,'warning');
        rowElement.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,view:window,button:2,clientX:hx,clientY:hy}));
        menuContainer=await waitFor(findVisibleDeleteMenu,1500);
      }
      if(!menuContainer){ logToPopup('[Debug] Options menu not opened (IG menu not found)','error'); return {success:false,reason:'row-menu-not-found'}; }
      logToPopup(`[Debug] Options menu opened successfully.`,'success');
      await sleep(300);
      const delRaw=findLabelInContainer(menuContainer,DELETE_LABELS);
      if(!delRaw){ logToPopup('[Debug] "Delete" option not found in menu','error'); document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return {success:false,reason:'delete-option-missing'}; }
      const del = delRaw.closest('button, [role="button"]') || delRaw;
      logToPopup(`[Debug] Clicking "Delete" menu option...`,'info');
      await simulateClick(del);
      const dialog=await waitFor(()=>{
        const modal = findConfirmationModal();
        if(modal) return modal;
        let d=[...document.querySelectorAll('[role="dialog"]')].find(el => {
          if (!isVisible(el)) return false;
          const txt = el.textContent.toLowerCase();
          const cancelLabels = ['cancel','cancel chat','not now','dismiss','إلغاء','الغاء','abbrechen','annuler','cancelar','annulla','batal','iptal','close','close chat'];
          return cancelLabels.some(lbl => txt.includes(lbl));
        });
        if(d) return d;
        return null;
      },4000);
      if(!dialog){ logToPopup('[Debug] Confirmation modal did not open (timed out)','error'); return {success:false,reason:'confirmation-missing'}; }
      logToPopup(`[Debug] Confirmation modal opened successfully (Tag: "${dialog.tagName}", Class: "${dialog.className}").`,'success');
      await sleep(500);
      const confirmRaw=findLabelInContainer(dialog,CONFIRM_LABELS,['button','[role="button"]']);
      if(!confirmRaw){ logToPopup('[Debug] "Delete" confirmation button not found in modal','error'); document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); return {success:false,reason:'confirmation-missing'}; }
      const confirm = confirmRaw.closest('button, [role="button"]') || confirmRaw;
      logToPopup(`[Debug] Clicking "Delete" confirmation button...`,'info');
      await simulateClick(confirm);
      const gone=await waitForGone(()=>{
        let d=[...document.querySelectorAll('[role="dialog"]')].find(isVisible);
        if(d) return d;
        return findConfirmationModal() ? {} : null;
      },5000);
      if(!gone){ logToPopup('[Debug] Deletion not verified (modal is still open)','error'); return {success:false,reason:'deletion-not-verified'}; }
      logToPopup(`[Debug] Deletion verified successfully (modal closed).`,'success');
      await sleep(1000);
      return {success:true,reason:''};
    }catch(e){ logToPopup(`[Debug] executeInstagramDelete error: ${e.message}`,'error'); return {success:false,reason:`error:${e.message}`}; }
  }

})();
