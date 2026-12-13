// Downloads stay in the scheduler. The panel only owns their visual state.
(() => {
  'use strict';
  const ui = window.PixivPlusUI;
  const tr = text => ui?.t(text) || text;
  const api = () => window.PixivPlusDownload;
  const downloads = new Map();
  const groups = { in_progress: new Set(), queued: new Set(), interrupted: new Set(), finished: new Set() };
  const active = state => state === 'queued' || state === 'in_progress';
  const STORAGE_KEY = 'pp_download_history';
  const $ = id => shadow.getElementById('pp-' + id);
  let panelHost, shadow, panel, template, historyClose, dismissTimer;
  let history = [], historyChanged = false, folder = '', expanded = false, paused = false;
  let scheduled = false, limit = 30, totalProgress = 0, preparingCount = 0;

  const css = `
    .pp-panel{position:absolute;right:12px;bottom:60px;width:min(380px,100vw - 24px);background:var(--paper);border:1px solid var(--line);border-radius:16px;pointer-events:auto;box-shadow:var(--shadow);animation:enter .18s ease-out}
    .pp-panel:not(.expanded) section,.expanded #pp-inline-current{display:none}
    header,footer,.pp-download-item,.pp-download-actions,.pp-history-header,.meta{display:flex;align-items:center;gap:5px}
    header{padding:6px}
    #pp-queue-toggle{min-width:0;flex:1;justify-content:start}
    .expanded #pp-queue-toggle{font-size:15px;font-weight:650}
    #pp-queue-toggle svg{color:var(--blue);rotate:-90deg}
    .expanded #pp-queue-toggle svg{rotate:90deg}
    #pp-panel-count,#pp-inline-status{color:var(--muted);font-size:12px;white-space:nowrap}
    #pp-inline-current,.pp-download-name,.pp-history-card-title,.artist,#pp-inline-status,#pp-choose-folder span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #pp-inline-status{max-width:34%}
    .track{height:3px;border-radius:4px;overflow:hidden;background:var(--soft)}
    header+.track{margin:0 16px 7px}
    .track i{display:block;height:100%;background:var(--blue);transition:width .18s}
    .error,[data-state=interrupted] .pp-download-status,#pp-panel-cancel-all,.interrupted{color:var(--red)}
    .complete,[data-state=complete] .pp-download-status{color:var(--green)}
    .track i.error{background:var(--red)}
    .track i.complete{background:var(--green)}
    section{padding:0 9px 9px;max-height:calc(90vh - 130px);overflow:auto;overscroll-behavior:contain}
    #pp-choose-folder{width:100%;justify-content:start;background:var(--soft);font-size:12px;color:var(--muted)}
    #pp-panel-body{max-height:44vh;overflow:auto;overscroll-behavior:contain}
    .empty{padding:32px 0;text-align:center;color:var(--muted)}
    #pp-panel-body:not(:empty)+.empty{display:none}
    footer{border-top:1px solid var(--line);padding-top:7px}
    #pp-show-more{margin-right:auto;color:var(--blue)}
    .pp-download-item{gap:10px;padding:10px 5px;content-visibility:auto;contain-intrinsic-size:auto 65px}
    .pp-download-item img{width:44px;height:44px;border-radius:8px;object-fit:cover}
    .pp-download-item main{flex:1;min-width:0}
    .pp-download-name{font-weight:550}
    .pp-download-status{color:var(--muted);font-size:12px;overflow-wrap:anywhere}
    .pp-download-item .track{margin:5px 0;display:none}
    [data-state=in_progress] .track{display:block}
    .pp-download-actions{gap:0}
    .pp-download-actions button{padding:0 6px}
    .pp-dl-retry{color:var(--blue)}
    .pp-history-header{padding:0 0 12px;font-size:16px;font-weight:600}
    #pp-history-close{margin-left:auto}
    .pp-history-card{min-width:0;color:inherit;text-decoration:none;border-radius:10px}
    a:hover .pp-history-card-title{color:var(--blue)}
    .pp-history-card img,.placeholder{width:100%;aspect-ratio:1;object-fit:cover;background:var(--soft);border-radius:10px}
    .pp-history-card-title{font-weight:600;margin:4px 0}
    .meta{justify-content:space-between;color:var(--muted);font-size:12px}
    .meta span:last-child{flex:none}
    #pp-notices{position:absolute;bottom:65px;left:50%;translate:-50% 0;width:max-content;max-width:85vw;text-align:center;pointer-events:none}
    .pp-toast{margin-top:6px;border-radius:11px;background:#172037f2;color:#fff;padding:10px 15px;animation:enter .16s ease-out;overflow-wrap:anywhere}
    .pp-toast.error{background:#991c3c}
    @media(max-width:520px){.pp-panel{right:6px;width:calc(100vw - 12px)}header button,footer button{padding:0 6px}}
  `;

  function init() {
    if (panelHost) {
      if (!panelHost.isConnected) document.body.append(panelHost);
      return;
    }
    panelHost = document.createElement('div');
    panelHost.id = 'pp-panel-host';
    panelHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646';
    shadow = panelHost.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <div class="pp-panel" id="pp-download-panel" hidden>
        <header>
          <button id="pp-queue-toggle" data-i="next" aria-controls="pp-panel-body" aria-expanded="false">
            <span>Downloads</span><span id="pp-panel-count"></span><span id="pp-inline-current"></span>
          </button>
          <span id="pp-inline-status"></span>
          <button id="pp-panel-pause" data-i="pause" title="Pause queued downloads"></button>
          <button id="pp-panel-close" data-i="close" title="Close"></button>
        </header>
        <div class="track" hidden><i id="pp-inline-fill"></i></div>
        <section>
          <button id="pp-choose-folder" data-i="folder" title="Choose download folder"><span></span></button>
          <div id="pp-panel-body"></div>
          <div class="empty">No active downloads</div>
          <button id="pp-next" hidden>Show more</button>
          <footer>
            <button id="pp-show-more">History</button>
            <button id="pp-panel-clear" hidden>Clear</button>
            <button id="pp-panel-cancel-all" hidden>Cancel all</button>
          </footer>
        </section>
      </div>
      <div id="pp-notices" role="status"></div>
      <div id="pp-history-overlay" class="overlay" hidden>
        <div class="dialog">
          <div class="pp-history-header"><span>Download History</span><span id="pp-history-count"></span><button id="pp-history-close" data-i="close" aria-label="Close"></button></div>
          <div class="wall" id="pp-history-grid"></div>
        </div>
      </div>
      <div class="pp-download-item" id="pp-template" hidden>
        <img alt="" loading="lazy" hidden>
        <main><div class="pp-download-name"></div><div class="track"><i></i></div><div class="pp-download-status"></div></main>
        <div class="pp-download-actions">
          <button class="pp-dl-cancel" title="Cancel" data-i="close"></button>
          <button class="pp-dl-retry" title="Retry" data-i="retry"></button>
          <button class="pp-dl-remove" title="Remove" data-i="close"></button>
        </div>
      </div>
    `;
    ui.dialogStyle(shadow, css);
    ui.localize(shadow);
    template = $('template');
    template.remove();
    template.removeAttribute('id');
    template.hidden = false;
    panel = $('download-panel');
    $('queue-toggle').onclick = () => openQueue(!expanded);
    $('panel-close').onclick = closeQueue;
    $('panel-pause').onclick = event => {
      paused = api().toggleQueuePaused();
      const button = event.currentTarget;
      ui.icon(button, paused ? 'play' : 'pause');
      button.title = tr(paused ? 'Resume queued downloads' : 'Pause queued downloads');
      button.classList.toggle('active', paused);
      schedule();
    };
    $('panel-cancel-all').onclick = () => api().cancelAllDownloads();
    $('choose-folder').onclick = () => api().chooseDirectory();
    $('panel-clear').onclick = () => {
      for (const job of groups.interrupted) if (!job.retrying) remove(job);
      for (const job of groups.finished) remove(job);
    };
    $('next').onclick = () => { limit += 30; schedule(); };
    $('panel-body').onclick = async event => {
      const button = event.target.closest('button');
      const job = button?.closest('.pp-download-item')?.job;
      if (!job || job.retrying || job.committing) return;
      if (button.classList.contains('pp-dl-cancel')) api().cancelDownload(job.id);
      else if (button.classList.contains('pp-dl-remove')) remove(job);
      else {
        job.retrying = true;
        schedule();
        try { await api().retryDownload(job.id); }
        finally { job.retrying = false; schedule(); }
      }
    };
    $('history-overlay').onclick = event => { if (event.target === $('history-overlay')) historyClose?.(); };
    $('history-close').onclick = () => historyClose?.();
    $('show-more').onclick = () => {
      renderHistory();
      const overlay = $('history-overlay');
      overlay.hidden = false;
      overlay.setAttribute('aria-label', tr('Download History'));
      historyClose = ui.openDialog(overlay, () => {
        overlay.hidden = true;
        $('history-grid').replaceChildren();
        historyClose = null;
      });
    };
    document.body.appendChild(panelHost);
    setFolderName(folder);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[STORAGE_KEY]) {
        historyChanged = true;
        setHistory(changes[STORAGE_KEY].newValue);
      }
    });
    chrome.storage.local.get(STORAGE_KEY, result => {
      if (!historyChanged) setHistory(result?.[STORAGE_KEY]);
    });
  }

  function setFolderName(name) {
    folder = name || '';
    if (!shadow) return;
    const node = $('choose-folder').lastElementChild;
    node.title = node.textContent = tr('Folder: ' + (folder || 'not selected'));
  }

  function openQueue(showDetails = true) {
    init();
    clearTimeout(dismissTimer);
    panel.hidden = false;
    expanded = showDetails;
    panel.classList.toggle('expanded', expanded);
    const toggle = $('queue-toggle');
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.title = tr(expanded ? 'Collapse download queue' : 'Expand download queue');
    if (!expanded) {
      limit = 30;
      const body = $('panel-body');
      for (const child of body.children) child.job.row = null;
      body.replaceChildren();
    }
    schedule();
  }

  function closeQueue() {
    if (!panel || panel.hidden || historyClose) return false;
    openQueue(false);
    panel.hidden = true;
    return true;
  }

  function preparing(delta) {
    preparingCount += delta;
    if (delta > 0 && panel.hidden) openQueue(false);
    if (!preparingCount && !downloads.size && !expanded && !paused) closeQueue();
    else schedule();
  }

  function setWorkbenchActive(visible) {
    if (!panel) return;
    if (!visible) closeQueue();
    else if (downloads.size || preparingCount) openQueue(false);
  }

  function remove(job) {
    if (active(job.state) || !downloads.delete(job.id)) return;
    job.group.delete(job);
    api()?.forgetDownload(job.id);
    schedule();
  }

  // A burst of network chunks costs one paint. Collapsed queues keep no
  // per-job DOM, including when hundreds of files are waiting for a slot.
  function schedule() {
    if (scheduled || panel.hidden) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (!panel.hidden) render();
    });
  }

  function updateDownload(data) {
    const id = data.id || data.filename;
    const job = downloads.get(id) || { id };
    const before = job.state;
    const state = data.state;
    if (active(before)) totalProgress -= job.progress;
    if (before !== state) {
      if (!before) downloads.set(id, job);
      job.group?.delete(job);
      job.group = groups[state] || groups.finished;
      job.group.add(job);
      job.state = state;
      if (state === 'queued' || !before) {
        if (panel.hidden && window.PixivPlusWorkbench?.isActive() !== false) panel.hidden = false;
        clearTimeout(dismissTimer);
      }
    }
    job.dirty = true;
    job.filename = data.filename;
    if (data.title || data.artist || data.thumbUrl || data.workId) job.meta = data;
    job.committing = Boolean(data.committing);
    job.progress = state === 'queued' ? 0 : state === 'complete' || data.speed === 'Saving...' ? 100
      : data.totalBytes > 0 ? Math.min(100, Math.round(data.bytesReceived / data.totalBytes * 100)) : job.progress || 0;
    job.speed = data.speed;
    job.known = data.totalBytes > 0;
    job.error = data.error;
    if (active(state)) totalProgress += job.progress;
    else if (active(before)) {
      if (state !== 'skipped') addToHistory(data, job.meta || {});
      if (state !== 'interrupted') {
        setTimeout(() => remove(job), 1200);
        if (!groups.queued.size && !groups.in_progress.size) {
          clearTimeout(dismissTimer);
          dismissTimer = setTimeout(() => {
            if (!expanded && !paused && !preparingCount && !downloads.size) closeQueue();
          }, 2300);
        }
      }
    }
    schedule();
  }

  function status(job) {
    if (job.error) return tr(job.error);
    if (job.state === 'in_progress') return (job.known ? job.progress + '% ' : '') + tr(job.speed || 'Connecting...');
    return tr(({queued:paused ? 'Paused' : 'Queued', complete:'Done', skipped:'Skipped', cancelled:'Cancelled'})[job.state] || 'Failed');
  }

  function render() {
    const { in_progress, queued, interrupted, finished } = groups;
    const count = in_progress.size + queued.size;
    const current = in_progress.values().next().value || queued.values().next().value
      || interrupted.values().next().value || finished.values().next().value;
    $('panel-count').textContent = count ? '· ' + count : '';
    $('inline-current').textContent = current?.filename || '';
    const message = current ? status(current) : paused ? tr('Paused') : preparingCount ? tr('Preparing') : '';
    const summary = $('inline-status');
    summary.title = summary.textContent = message;
    const fill = $('inline-fill');
    fill.parentElement.hidden = !current;
    fill.style.width = (count ? totalProgress / count : 100) + '%';
    fill.className = summary.className = !count && interrupted.size ? 'error' : !count ? 'complete' : '';
    if (!expanded) return;
    $('panel-clear').hidden = !interrupted.size && !finished.size;
    $('panel-cancel-all').hidden = !count && !preparingCount;
    panel.querySelector('.empty').hidden = !!preparingCount;
    $('next').hidden = downloads.size <= limit;
    const body = $('panel-body');
    let cursor = body.firstChild, shown = 0;
    list: for (const group of [in_progress, interrupted, queued, finished]) {
      for (const job of group) {
        if (++shown > limit) break list;
        const row = job.row ||= template.cloneNode(true);
        if (cursor !== row) body.insertBefore(row, cursor);
        else cursor = row.nextSibling;
        if (!row.job || job.dirty || job.paused !== paused || !!job.retrying !== row.retry.disabled) renderRow(row, job);
      }
    }
    while (cursor) { const next = cursor.nextSibling; cursor.job.row = null; cursor.remove(); cursor = next; }
  }

  function renderRow(item, job) {
    if (!item.job) {
      item.job = job;
      item.nameLabel = item.querySelector('.pp-download-name');
      item.statusLabel = item.querySelector('.pp-download-status');
      item.bar = item.querySelector('i');
      [item.cancel, item.retry, item.removeButton] = item.querySelectorAll('button');
      const img = item.firstElementChild;
      if (job.meta?.thumbUrl) {
        img.onload = () => { img.hidden = false; };
        img.src = job.meta.thumbUrl;
      }
    }
    job.paused = paused;
    job.dirty = false;
    const failed = job.state === 'interrupted';
    if (item.dataset.state !== job.state) {
      item.dataset.state = job.state;
      item.cancel.hidden = !active(job.state);
      item.retry.hidden = item.removeButton.hidden = !failed;
    }
    if (item.nameLabel.textContent !== job.filename) item.nameLabel.textContent = item.nameLabel.title = job.filename;
    item.cancel.disabled = item.removeButton.disabled = item.retry.disabled = job.committing || job.retrying || false;
    const message = status(job);
    if (item.statusLabel.textContent !== message) item.statusLabel.textContent = message;
    if (item.progress !== job.progress) {
      item.progress = job.progress;
      item.bar.style.width = job.progress + '%';
    }
  }

  function addToHistory(data, meta) {
    const item = {
      id: data.id || crypto.randomUUID(), filename: data.filename,
      thumbUrl: meta.thumbUrl || '', title: meta.title || '', artist: meta.artist || '',
      workId: meta.workId || '', pageIndex: meta.pageIndex ?? 0, state: data.state,
      error: data.error || '', timestamp: Date.now()
    };
    chrome.runtime.sendMessage({ type: 'addDownloadHistory', item }, response => {
      if (chrome.runtime.lastError || !response?.ok) showToast('Could not save download history', 'error');
    });
  }

  function setHistory(items) {
    history = Array.isArray(items) ? items.filter(item => item?.filename).slice(0,100) : [];
    $('show-more').textContent = tr('History') + ' (' + history.length + ')';
    if (historyClose && !renderHistory.queued) {
      renderHistory.queued = true;
      requestAnimationFrame(() => {
        renderHistory.queued = false;
        if (historyClose) renderHistory();
      });
    }
  }

  function renderHistory() {
    const grid = $('history-grid');
    const existing = new Map(Array.from(grid.children, node => [node.item.id, node]));
    $('history-count').textContent = '(' + history.length + ')';
    if (!history.length) { grid.textContent = tr('No download history'); return; }
    if (!existing.size) grid.replaceChildren();
    let cursor = grid.firstChild;
    for (const item of history) {
      const old = existing.get(item.id);
      if (old && item.id && old.item.timestamp === item.timestamp && old.item.state === item.state) {
        existing.delete(item.id);
        if (cursor === old) cursor = old.nextSibling;
        else grid.insertBefore(old, cursor);
        continue;
      }
      const link = /^\d+$/.test(item.workId);
      const card = document.createElement(link ? 'a' : 'div');
      card.item = item;
      if (link) {
        card.href = 'https://www.pixiv.net/artworks/' + item.workId;
        card.target = '_blank';
        card.rel = 'noopener';
      }
      card.className = 'pp-history-card';
      card.innerHTML = `<div class="placeholder"></div><div class="pp-history-card-title"></div><div class="meta"><span class="artist"></span><span></span></div>`;
      if (item.thumbUrl) {
        const thumb = document.createElement('img');
        thumb.loading = 'lazy';
        thumb.alt = '';
        thumb.src = item.thumbUrl;
        const fallback = card.firstChild;
        thumb.onerror = () => thumb.replaceWith(fallback);
        fallback.replaceWith(thumb);
      }
      const title = card.children[1];
      title.textContent = item.title || item.filename;
      title.title = item.filename;
      const meta = card.lastElementChild;
      meta.firstChild.textContent = item.artist;
      meta.lastChild.className = item.state;
      meta.lastChild.title = tr(item.error || '');
      meta.lastChild.textContent = item.error ? tr('Failed') : status(item);
      grid.insertBefore(card, cursor);
    }
    while (cursor) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
  }

  function showToast(message, type) {
    init();
    const stack = $('notices');
    const toast = document.createElement('div');
    toast.className = 'pp-toast ' + (type || 'info');
    toast.textContent = tr(message);
    stack.append(toast);
    if (stack.childElementCount > 3) stack.firstChild.remove();
    setTimeout(() => toast.remove(), 3000);
  }

  window.PixivPlusDownloadPanel = {
    init, openQueue, closeQueue, preparing,
    showToast, updateDownload, setFolderName, setWorkbenchActive
  };
})();
