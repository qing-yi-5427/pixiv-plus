// PixivPlus - Follow-feed workbench
// The following-feed workbench is the extension's sole browsing surface.

(() => {
  'use strict';

  const ROUTE = '/bookmark_new_illust.php';
  const model = window.PixivPlusWorkbenchModel;
  const SEEN_WORKS_STORAGE_KEY = 'workbenchSeenWorkIds';
  const store = model.createStore();
  const sourceLinks = new Map();
  let previousPageLinks = new WeakMap();
  let feedObserver, feedKey = null, unreadCount = 0, cachedCount = 0;
  const originalIdsByUrl = new Map();
  const thumbElements = new Map();
  // Lightweight per-feed completion markers are not image/metadata caches.
  // Keep them across memory cleanup so automatic preload never loops.
  const preloadedOriginalWorkIds = new Set();
  const failedOriginalWorkIds = new Set();
  const originalStates = new Map(); // artwork id -> first-page URL, state and byte progress
  let previewObjectUrl = null;
  let previewBlob = null;
  let previewController = null;
  let imageDragActive = false;
  let dragObjectUrl = null;
  let dragReleaseTimer = null;
  // The pre-2.6 array stays readable without rewriting or deleting it.
  const seenLists = new Map([[SEEN_WORKS_STORAGE_KEY, []]]);
  const seenWorkIds = new Set();
  const pendingSeenIds = new Set();
  const bookmarkRequests = new Set();
  const batchSelection = new Set();

  let host = null;
  let shadow = null;
  let shell = null;
  let feed = null;
  let emptyState = null;
  let previewImage = null;
  let loading = null;
  let error = null;
  let title = null;
  let poster, search, thumbObserver;
  let facts = null;
  let tags = null;
  let pageLabel = null;
  let feedPageInput = null;
  let feedPrevButton = null;
  let feedNextButton = null;
  let downloadCurrentButton = null;
  let downloadAllButton = null;
  let bookmarkButton = null;
  let loadOriginalsButton = null;
  let batchBar = null;
  let batchCount = null;
  let currentWorkId = null;
  let currentInfo = null;
  let currentPage = 0;
  let requestVersion = 0;
  let selectionController = null;
  let workspaceVisible = false;
  let focusMode = false;
  let batchMode = false;
  let lastBatchWorkId = null;
  let scanQueued = false;
  let nativeLoadRequested = false;
  let leftWidth = 340;
  let density = 'balanced', allPages = false;
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let pointerStart = null;
  let transformQueued = false, imageWidth = 0, imageHeight = 0;
  let preloadOriginalsByDefault = false;
  let originalMode = false;
  let preloadRun = null;
  let preloadController = null;
  let autoPreloadTimer = null;
  const BACKGROUND_IDLE_MS = 10 * 60 * 1000;
  let hiddenSince = document.hidden ? Date.now() : null;
  let backgroundIdleTimer = null;
  let pageSuspended = false;
  let nextPrefetchController = null;
  let nextPrefetchCancel = null;

  const ui = window.PixivPlusUI;
  const t = (cn, en) => ui?.zh ? cn : en;
  const $ = id => shadow?.getElementById('ppw-' + id);

  function isWorkbenchRoute() {
    return location.pathname === ROUTE || /^\/[a-z]{2}(?:-[a-z]{2})?\/bookmark_new_illust\.php$/i.test(location.pathname);
  }

  function init() {
    feedObserver = new MutationObserver(observeChanges);
    window.PixivPlusOriginalCache.subscribe((url, state) => {
      const ids = originalIdsByUrl.get(url);
      if (!ids) return;
      for (const id of ids) setOriginalState(id, { state, progress: state === 'cached' ? 100 : 0 });
      if (!preloadRun && loadOriginalsButton?.dataset.i !== 'play') updatePreloadButton(0, 0, 'ready');
    });
    chrome.runtime.onMessage.addListener((message, _sender, respond) => {
      if (message.type !== 'showWorkbench') return;
      syncRoute();
      respond({ active: workspaceVisible });
    });
    for (const key of PixivPlusSettings.seenBuckets) seenLists.set(key, []);
    chrome.storage.local.get({
      workbenchLeftWidth: 340,
      workbenchDensity: 'balanced', multiDownloadDefault: 'ask',
      workbenchPreloadOriginals: false,
      ...Object.fromEntries(seenLists)
    }, settings => {
      settings ||= {};
      leftWidth = clamp(Number(settings.workbenchLeftWidth) || 340, 240, 520);
      density = ['compact', 'balanced', 'filmstrip'].includes(settings.workbenchDensity)
        ? settings.workbenchDensity
        : 'balanced';
      allPages = settings.multiDownloadDefault === 'all';
      preloadOriginalsByDefault = settings.workbenchPreloadOriginals === true;
      originalMode = preloadOriginalsByDefault;
      for (const key of seenLists.keys()) {
        if (Array.isArray(settings[key])) seenLists.set(key, settings[key]);
      }
      replaceSeenWorkIds();
      syncRoute();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area && area !== 'local') return;
      if (changes.multiDownloadDefault) {
        allPages = changes.multiDownloadDefault.newValue === 'all';
        if (currentInfo) renderInfo();
      }
      if (changes.workbenchDensity) {
        const value = changes.workbenchDensity.newValue;
        density = ['compact', 'balanced', 'filmstrip'].includes(value) ? value : 'balanced';
        applyDensity();
      }
      if (changes.workbenchLeftWidth) {
        leftWidth = clamp(Number(changes.workbenchLeftWidth.newValue) || 340, 240, 520);
        shell?.style.setProperty('--ppw-left-width', `${leftWidth}px`);
        $('resizer')?.setAttribute('aria-valuenow', String(leftWidth));
      }
      let rebuild = false;
      for (const key of Object.keys(changes)) {
        if (!seenLists.has(key)) continue;
        const value = changes[key].newValue;
        seenLists.set(key, Array.isArray(value) ? value : []);
        if (!rebuild) rebuild = syncSeenChanges(changes[key]);
      }
      if (rebuild) { replaceSeenWorkIds(); syncSeenState(); }
      if (changes.workbenchPreloadOriginals) {
        preloadOriginalsByDefault = changes.workbenchPreloadOriginals.newValue === true;
        if (preloadOriginalsByDefault) {
          originalMode = true;
          scheduleAutoOriginalPreload();
        } else pauseOriginals('idle');
      }
    });

    // The Navigation API also observes pushState/replaceState in the page's
    // main world. Older browsers only need a cheap URL check as a fallback.
    if (window.navigation) window.navigation.addEventListener('currententrychange', syncRoute);
    else {
      let lastPath = location.pathname + location.search;
      setInterval(() => {
        const path = location.pathname + location.search;
        if (lastPath !== path) { lastPath = path; syncRoute(); }
      }, 800);
    }
    window.addEventListener('popstate', syncRoute);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', () => {
      pageSuspended = true;
      feedObserver.disconnect();
      releaseDragExport();
      cancelPreview();
      clearTimeout(backgroundIdleTimer);
      stopBackgroundLoading();
    });
    window.addEventListener('pageshow', () => {
      pageSuspended = false;
      if (isWorkbenchRoute() && workspaceVisible) {
        feedObserver.observe(document.documentElement, observationOptions);
        scheduleScan();
        if (currentInfo) showPage(currentPage);
      }
      syncRoute();
      onVisibilityChange();
    });
    onVisibilityChange();
  }

  const observationOptions = {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['href', 'src', 'srcset', 'data-src', 'alt', 'aria-label']
    };
  function syncRoute() {
    if (pageSuspended) return;
    if (!isWorkbenchRoute()) {
      feedObserver?.disconnect();
      deactivate();
      return;
    }
    const key = location.pathname + location.search;
    if (feedKey !== key) {
      if (feedKey !== null) {
        previousPageLinks = new WeakMap();
        // pushState can precede the render of the next page. Don't discover
        // the old page a second time while Pixiv still has it mounted.
        const params = path => new URL(path, location.href).searchParams;
        const before = params(feedKey), after = params(key);
        if (['p', 'mode'].some(name => before.get(name) !== after.get(name))) {
          for (const [id, ref] of sourceLinks) {
            const link = ref.deref();
            if (link?.isConnected) previousPageLinks.set(link, id);
          }
        }
        resetFeed();
      }
      feedKey = key;
    } else if (workspaceVisible && host?.isConnected) return;
    else if (store.size && !Array.from(sourceLinks).some(([id, ref]) => {
      const link = ref.deref();
      return link?.isConnected && model.extractWorkId(link.href) === id;
    })) resetFeed();
    feedObserver.observe(document.documentElement, observationOptions);
    if (store.size) showWorkbench();
    // Keep native sign-in, error and empty states reachable until cards exist.
    scheduleScan();
  }

  function resetFeed() {
    deactivate();
    dirtyLinks.clear();
    nativeLoadRequested = false;
    requestVersion++;
    store.clear();
    sourceLinks.clear();
    thumbElements.clear();
    originalStates.clear();
    originalIdsByUrl.clear();
    preloadedOriginalWorkIds.clear();
    failedOriginalWorkIds.clear();
    cachedCount = 0;
    currentInfo = currentWorkId = null;
    currentPage = unreadCount = 0;
    originalMode = preloadOriginalsByDefault;
    if (!shell) return;
    if (focusMode) toggleFocus();
    setBatchMode(false);
    thumbObserver.disconnect();
    search.value = '';
    $('filter').value = 'all';
    feed.replaceChildren(emptyState);
    feed.scrollTop = 0;
    emptyState.hidden = false;
    updatePreloadButton(0, 0, 'idle');
  }

  function ensureUI() {
    if (host) {
      if (!host.isConnected) document.documentElement.appendChild(host);
      return;
    }
    host = document.createElement('div');
    host.id = 'pixivplus-workbench-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483600;pointer-events:none;';
    shadow = host.attachShadow({ mode: 'open' });
    createMarkup();
    bindEvents();
    document.documentElement.appendChild(host);
    applyDensity();
    shell.style.setProperty('--ppw-left-width', `${leftWidth}px`);
  }

  const css = `
    .ppw-shell{height:100%;background:var(--paper);pointer-events:auto;display:flex;flex-direction:column;overflow:hidden;isolation:isolate;font-variant-numeric:tabular-nums}
    header,nav,footer,.row,summary{display:flex;align-items:center;gap:4px}
    header{height:58px;padding:0 16px;flex:none;border-bottom:1px solid var(--line)}
    header a{color:inherit;text-decoration:none;border-radius:8px;min-height:38px;font-weight:700;font-size:17px;letter-spacing:-.5px;display:flex;align-items:center;gap:9px}
    header a:hover{color:var(--blue)}
    header a:hover .logo{box-shadow:0 0 0 3px var(--tint)}
    .logo{width:30px;height:30px;border-radius:25%;background:#086bdc;fill:white;stroke:none}
    header strong{margin:0 8px 0 14px;padding-left:16px;border-left:1px solid var(--line);font-size:14px}
    #ppw-summary,#ppw-count,#ppw-facts,nav{color:var(--muted);font-size:12px}
    #ppw-count{margin-right:auto}
    .search{min-width:0;flex:0 1 316px;margin:0 auto;padding:0 12px}
    .search label{height:35px;border-radius:11px;color:var(--muted);background:var(--soft);gap:8px;padding:0 10px}
    .search label:focus-within{box-shadow:0 0 0 2px var(--blue)}
    .search:focus-within kbd{display:none}
    input{border:none;background:none;outline:0;min-width:0}
    #ppw-search{flex:1;padding:0;outline:0;color:var(--ink)}
    input::placeholder{color:var(--muted)}
    kbd{background:var(--paper);border:1px solid var(--line);padding:1px 6px;border-radius:5px;font:12px system-ui;text-align:center}
    #ppw-load-originals{color:var(--blue);background:var(--tint);margin-right:4px}
    details{position:relative}
    summary{cursor:pointer;border-radius:8px;list-style:none;justify-content:center}
    summary:hover{background:var(--soft)}
    header summary{font:bold 14px system-ui;width:32px;height:34px}
    .pop,#ppw-batch-bar,.error{background:var(--paper);z-index:5;box-shadow:var(--shadow);border-radius:14px;border:1px solid var(--line);padding:12px;animation:enter .17s ease-out}
    .pop{position:absolute}
    header .pop{top:39px;right:0;display:grid;grid-template-columns:auto max-content;align-items:center;gap:9px 16px;padding:16px}
    .ppw-body{flex:1;min-height:0;display:grid;grid-template-columns:min(var(--ppw-left-width),50vw) 5px minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
    aside,main{display:flex;flex-direction:column;min-width:0;min-height:0;container-type:inline-size}
    .head{flex:none;height:64px;padding:0 12px}
    select{font-weight:650;font-size:14px;padding-left:4px;max-width:calc(100% - 124px)}
    .ppw-feed{contain:layout paint;--cols:2;flex:1;min-height:0;display:flex;flex-wrap:wrap;align-items:flex-start;align-content:flex-start;overflow:auto;overscroll-behavior:contain;gap:9px;padding:5px 12px 14px}
    [data-density=compact] .ppw-feed{--cols:3}
    [data-density=filmstrip] .ppw-feed{--cols:1}
    #ppw-empty{width:100%;color:var(--muted);padding:24px 0;text-align:center}
    .ppw-thumb{position:relative;isolation:isolate;display:block;flex:0 0 calc((100% + 9px) / var(--cols) - 9px);height:auto;aspect-ratio:1;overflow:hidden;border-radius:10px;background:var(--soft);padding:0;color:white;font-size:12px;text-align:left}
    .ppw-thumb img{display:block;width:100%;height:100%;position:absolute;inset:0;object-fit:cover;transition:scale .27s ease-out}
    .ppw-thumb:hover img{scale:1.055}
    .ppw-thumb.selected,.ppw-thumb.batch-selected{outline:2px solid var(--blue);outline-offset:2px}
    .batch .selected:not(.batch-selected){outline:none}
    .ppw-thumb:focus-visible{box-shadow:0 0 0 4px var(--ink)}
    .ppw-thumb-label{position:absolute;bottom:0;left:0;width:100%;padding:23px 9px 8px;background:linear-gradient(transparent,#030d20cb);opacity:0;transition:opacity .16s}
    .ppw-thumb:is(:hover,:focus-visible,.selected) .ppw-thumb-label{opacity:1}
    .ppw-unread,.ppw-badge,.ppw-check{position:absolute;top:7px;border-radius:6px}
    .ppw-unread{left:7px;width:10px;height:10px;background:#167dfd;border:2px solid white;box-shadow:0 1px 4px #0004}
    .ppw-badge{right:7px;background:#101a29bf;padding:1px 5px}
    .ppw-check,.batch .ppw-unread{display:none}
    .batch .ppw-check{display:grid;place-items:center;left:7px;background:#15233540;color:transparent;border:2px solid white;width:20px;height:20px}
    .batch-selected .ppw-check{background:#086bdc;color:white;animation:pop .25s}
    .ppw-cache-progress{overflow:hidden;position:absolute;bottom:0;left:0;right:0;height:4px;background:#64748ba6}
    .ppw-cache-progress i{display:block;width:var(--progress);height:100%;background:#34aaff}
    [data-state=cached] i{background:#28d99b}
    [data-state=failed] i{width:100%;background:#ff5371}
    [data-state=released]{display:none}
    nav,footer{justify-content:center;min-height:52px;border-top:1px solid var(--line);padding:0 12px;flex:none}
    nav label{display:flex;align-items:center;gap:6px}
    #ppw-feed-page{text-align:center;width:45px;height:29px;border-radius:7px;background:var(--soft)}
    #ppw-resizer{cursor:col-resize;touch-action:none;background:linear-gradient(to right,transparent 2px,var(--line) 2px 3px,transparent 3px);border-radius:3px}
    #ppw-resizer:hover,#ppw-resizer.dragging{background:var(--blue)}
    .identity{flex:1;min-width:0;margin-left:6px}
    .identity div,.ppw-thumb-label,#ppw-tags summary{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
    #ppw-current-title{font-size:16px;font-weight:660;line-height:1.65}
    #ppw-bookmark.active{background:none;color:var(--red)}
    #ppw-bookmark.active svg{fill:currentColor;animation:pop .29s}
    #ppw-bookmark[aria-busy=true] svg{animation:pop .7s infinite}
    @keyframes pop{50%{scale:1.26}}
    #ppw-download-all{background:var(--soft)}
    #ppw-download-current{padding:0 14px}
    .ppw-stage{flex:1;min-height:0;position:relative;display:flex;align-items:center;justify-content:center;background:var(--stage);overflow:hidden;user-select:none;touch-action:none;isolation:isolate}
    .ppw-stage img{max-width:calc(100% - 104px);max-height:calc(100% - 36px);width:auto;height:auto;box-shadow:0 4px 17px #121c3326;border-radius:3px}
    #ppw-image{-webkit-user-drag:element;cursor:grab;animation:reveal .18s ease-out}
    #ppw-image.continuous{animation:none}
    #ppw-image.smooth{transition:transform .18s cubic-bezier(.2,.7,.2,1)}
    @keyframes reveal{from{opacity:.32;scale:.992;translate:var(--shift,0) 0}}
    #ppw-poster{position:absolute;object-fit:contain;opacity:.75;box-shadow:none;animation:enter .14s ease-out}
    #ppw-poster.ready{box-shadow:0 4px 17px #121c3326;opacity:1}
    .ppw-stage[data-panning=true],.ppw-stage[data-panning=true] #ppw-image{cursor:grabbing}
    .ppw-work-nav{position:absolute;background:var(--paper);width:36px;height:36px;border-radius:50%;box-shadow:0 2px 8px #16223618}
    .ppw-work-nav:hover{color:var(--blue);background:var(--paper)}
    .ppw-work-nav:disabled{opacity:.48}
    #ppw-work-prev{left:9px}
    #ppw-work-next{right:9px}
    #ppw-loading,[data-indeterminate=true] i{width:40%;background:var(--blue);animation:loading 1.1s infinite ease-in-out}
    #ppw-loading{position:absolute;top:0;left:0;height:3px;animation-delay:.1s;animation-fill-mode:backwards}
    @keyframes loading{from{translate:-100% 0}to{translate:250% 0}}
    .error,#ppw-batch-bar,#ppw-toast{position:absolute;bottom:16px;gap:10px;max-width:96%;justify-content:center;flex-wrap:wrap}
    .error{bottom:auto;z-index:1}
    #ppw-batch-bar{padding:8px 12px 8px 18px}
    #ppw-toast{z-index:6;padding:9px 16px;background:#172037ed;color:white;border-radius:11px;animation:enter .2s ease-out;pointer-events:none}
    footer{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:6px}
    #ppw-tags{min-width:0;width:fit-content;max-width:100%;color:var(--blue)}
    #ppw-tags summary{display:block;padding:6px 8px;background:var(--tint);font-size:12px}
    #ppw-tags .pop{bottom:42px;width:min(390px,80cqw);max-height:40vh;overflow:auto;line-height:2;overflow-wrap:anywhere;white-space:pre-wrap}
    #ppw-page-nav{grid-column:2;gap:4px;font-weight:600}
    #ppw-index{width:3.1em;text-align:center;background:var(--soft);height:28px;border-radius:7px;padding:1px}
    .zoom{grid-column:3;justify-self:end;gap:0}
    #ppw-zoom-reset{width:58px}
    .focus header,.focus aside,.focus #ppw-resizer{display:none}
    .focus .ppw-body{grid-template-columns:minmax(0,1fr)}
    .focus{--ink:#f3f7ff;--muted:#b2bed0;--tint:#18385a;--blue:#75baff;--line:#242a35;--soft:#272f3e;--paper:#141a24}
    .focus .ppw-stage{background:#0c1017}
    .focus main .head{min-height:48px}
    .focus footer{min-height:42px}
    .focus .ppw-stage img{max-height:100%;max-width:100%}
    @container (max-width:750px){.head .label{display:none}#ppw-download-current{padding:0 10px}}
    @container (max-width:540px){footer{display:flex;justify-content:space-between;padding:0 5px}#ppw-tags{max-width:24%}#ppw-page-nav{gap:0}#ppw-tags summary{padding:6px}.ppw-stage img{max-width:calc(100% - 70px)}.ppw-work-nav{width:28px;height:32px;padding:0}#ppw-work-prev{left:3px}#ppw-work-next{right:3px}}
    @container (max-width:415px){main .head{height:auto;flex-wrap:wrap;justify-content:center;padding:7px 6px;gap:2px}.identity{flex:0 0 100%;max-width:100%;margin:0;padding:0 5px}#ppw-current-title{font-size:14px}#ppw-tags{max-width:19%}#ppw-tags summary{font-size:0}#ppw-tags summary:before{content:"#";font-size:14px}footer{gap:1px}footer button{padding:0 3px}#ppw-index{width:2.35em}#ppw-zoom-reset{width:40px;font-size:12px}.ppw-stage img{max-width:100%}.ppw-work-nav{opacity:.88}}
    @media(max-width:990px){#ppw-summary,header strong{display:none}}
    @media(max-width:760px){header a{font-size:0;gap:0}header{padding:0 6px;gap:0;height:48px}header button{padding:0 7px}#ppw-load-originals .label,.search kbd{display:none}.search{padding:0 6px}}
    @media(max-width:640px){
      .ppw-body{grid-template-columns:76px minmax(0,1fr)}
      #ppw-resizer,#ppw-density,#ppw-count,nav span,.ppw-thumb-label{display:none}
      aside .head{height:auto;justify-content:center;flex-wrap:wrap;gap:0;padding:4px 0}
      select{max-width:72px;font-size:11px;padding:0}
      .ppw-shell aside .ppw-feed{--cols:1;padding:5px 7px}
      nav{padding:0;gap:0;flex-wrap:wrap}
      nav button{padding:0 5px}
      nav label{order:-1;flex:0 0 100%;justify-content:center}
      .search svg{display:none}.search label{padding:0 6px}
    }
  `;

  function createMarkup() {
    shell = document.createElement('section');
    shell.className = 'ppw-shell';
    shell.setAttribute('aria-label', 'PixivPlus Workbench');
    shell.innerHTML = `
      <header>
        <a id="ppw-home" href="https://www.pixiv.net/" target="_self" aria-label="PixivPlus – Back to Pixiv home" title="Back to Pixiv home"><svg class="logo" aria-hidden="true" viewBox="0 0 128 128"><path fill-rule="evenodd" d="M29 108V55a37 37 0 1 1 18 31.7V108zM66 33a22 22 0 0 0 22 22 22 22 0 0 0-22 22 22 22 0 0 0-22-22 22 22 0 0 0 22-22"/></svg>PixivPlus</a>
        <strong>Following feed</strong><span id="ppw-summary"></span>
        <div class="search"><label class="row" data-i="search"><input type="search" id="ppw-search" aria-label="Search loaded titles, artists or IDs"><kbd>/</kbd></label></div>
        <button id="ppw-load-originals" data-i="layers"><span class="label">Load originals</span></button>
        <button id="ppw-folder" data-i="folder" aria-label="Choose download folder"></button>
        <button id="ppw-downloads" data-i="downloads" aria-label="Downloads"></button>
        <button id="ppw-settings" data-i="settings" aria-label="Settings"></button>
        <details id="ppw-help"><summary aria-label="Shortcuts">?</summary>
          <div class="pop">
            <kbd>J / K</kbd><span>Change artwork</span><kbd>← / →</kbd><span>Change page</span>
            <kbd>Space</kbd><span>Focus mode</span><kbd>/</kbd><span>Search</span>
            <kbd>B</kbd><span>Bookmark</span><kbd>D</kbd><span>Download original</span>
            <kbd>Shift + D</kbd><span>Download all pages</span><kbd>Enter</kbd><span>Artwork page</span>
          </div>
        </details>
      </header>
      <div class="ppw-body">
        <aside aria-label="Artwork thumbnails">
          <div class="head row">
            <select id="ppw-filter" aria-label="Filter artworks"><option value="all">All</option><option value="unread">Unread</option></select>
            <span id="ppw-count"></span>
            <button id="ppw-density" data-i="grid" aria-label="Change thumbnail density"></button>
            <button id="ppw-batch-toggle" data-i="batch" aria-label="Select multiple artworks"></button>
          </div>
          <div class="ppw-feed" id="ppw-feed"><div id="ppw-empty">No matches</div></div>
          <nav aria-label="Feed pagination">
            <button id="ppw-feed-prev" data-i="prev" aria-label="Previous feed page"></button>
            <label><span>Page</span><input id="ppw-feed-page" aria-label="Feed page" inputmode="numeric" pattern="[0-9]*"></label>
            <button id="ppw-feed-next" data-i="next" aria-label="Next feed page"></button>
          </nav>
        </aside>
        <div id="ppw-resizer" role="separator" tabindex="0" aria-orientation="vertical" aria-valuemin="240" aria-valuemax="520" aria-label="Resize thumbnail browser"></div>
        <main>
          <div class="head row">
            <div class="identity"><div id="ppw-current-title"></div><div id="ppw-facts"></div></div>
            <button id="ppw-focus" data-i="focus" aria-label="Focus mode" aria-pressed="false"></button>
            <button id="ppw-open" data-i="external" aria-label="Artwork page"></button>
            <button id="ppw-bookmark" data-i="heart"><span class="label">Bookmark</span></button>
            <button id="ppw-download-all" data-i="pages" hidden><span class="label">Choose pages</span></button>
            <button class="primary" id="ppw-download-current" data-i="save"><span class="label">Download original</span></button>
          </div>
          <div class="ppw-stage" id="ppw-stage">
            <img id="ppw-poster" alt="" draggable="false" hidden>
            <img class="ppw-image" id="ppw-image" alt="" draggable="true" hidden>
            <div id="ppw-loading" role="progressbar" aria-label="Loading"></div>
            <button class="ppw-work-nav" id="ppw-work-prev" data-i="prev" aria-label="Previous artwork"></button>
            <button class="ppw-work-nav" id="ppw-work-next" data-i="next" aria-label="Next artwork"></button>
            <div class="row error" id="ppw-error" role="alert" hidden><span></span><button id="ppw-retry" data-i="retry" class="primary">Retry</button></div>
            <div class="row" id="ppw-batch-bar" hidden>
              <strong id="ppw-batch-count"></strong><button class="primary" id="ppw-batch-download" data-i="save">Download selected</button>
              <button id="ppw-batch-cancel">Cancel</button>
            </div>
            <div id="ppw-toast" role="status" hidden></div>
          </div>
          <footer>
            <details id="ppw-tags" hidden><summary></summary><div class="pop"></div></details>
            <div class="row" id="ppw-page-nav" hidden>
              <button id="ppw-page-prev" data-i="prev" aria-label="Previous page"></button>
              <input id="ppw-index" aria-label="Jump to page" inputmode="numeric" maxlength="5"><span id="ppw-page-label"></span>
              <button id="ppw-page-next" data-i="next" aria-label="Next page"></button>
            </div>
            <div class="row zoom">
              <button id="ppw-zoom-out" data-i="minus" disabled aria-label="Zoom out"></button>
              <button id="ppw-zoom-reset" aria-label="Reset zoom">100%</button>
              <button id="ppw-zoom-in" data-i="plus" aria-label="Zoom in"></button>
            </div>
          </footer>
        </main>
      </div>
    `;
    shadow.appendChild(shell);
    ui.style(shadow, css);
    ui.localize(shell);
    for (const button of shell.querySelectorAll('button,summary')) {
      const label = button.getAttribute('aria-label') || button.textContent;
      if (label) {
        button.title = label;
        button.setAttribute('aria-label', label);
      }
    }
    feed = $('feed');
    emptyState = $('empty');
    previewImage = $('image');
    poster = $('poster');
    loading = $('loading');
    error = $('error');
    title = $('current-title');
    facts = $('facts');
    tags = $('tags');
    pageLabel = $('page-label');
    feedPageInput = $('feed-page');
    feedPrevButton = $('feed-prev');
    feedNextButton = $('feed-next');
    downloadCurrentButton = $('download-current');
    downloadAllButton = $('download-all');
    bookmarkButton = $('bookmark');
    loadOriginalsButton = $('load-originals');
    batchBar = $('batch-bar');
    batchCount = $('batch-count');
    search = $('search');
    search.placeholder = ui.t('Search');
    search.title = search.getAttribute('aria-label');
    updatePreloadButton(0, 0, 'idle');
    previewImage.title = t('拖出图片可保存或分享。放大后按住 Shift 拖动可平移，双击还原。','Drag out to share. Shift-drag to pan when zoomed. Double-click to reset.');
    poster.onerror = () => { poster.hidden = true; };
  }

  function bindEvents() {
    $('settings').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'openSettings' }));
    $('focus').addEventListener('click', toggleFocus);
    $('folder').addEventListener('click', () => downloadAction('chooseDirectory'));
    $('retry').addEventListener('click', () => currentInfo ? showPage(currentPage) : selectWork(currentWorkId, false));
    const filterEdited = event => {
      if (!event.isComposing) { feed.scrollTop = 0; applyFilter(); }
    };
    search.addEventListener('input', filterEdited);
    search.addEventListener('compositionend', filterEdited);
    search.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape' && !search.value) search.blur();
      if (event.key === 'Enter') {
        const first = feed.querySelector('.ppw-thumb:not([hidden])');
        if (first) { first.click(); first.focus(); }
      }
    });
    feed.addEventListener('click', event => {
      const button = event.target.closest('.ppw-thumb');
      if (button) onThumbnailClick(event, button.dataset.workId);
    });
    shell.addEventListener('click', event => {
      for (const pop of [$('help'), tags]) if (pop.open && !pop.contains(event.target)) pop.open = false;
    });
    previewImage.addEventListener('dblclick', event => setZoom(zoom === 1 ? 2 : 1, event, true));
    $('downloads').addEventListener('click', () => downloadAction('openQueue'));
    loadOriginalsButton.addEventListener('click', () => preloadRun ? pauseOriginals() : preloadCurrentPageOriginals(true));
    $('work-prev').addEventListener('click', () => moveWork(-1));
    $('work-next').addEventListener('click', () => moveWork(1));
    feedPrevButton.addEventListener('click', () => navigateFeedPage(currentFeedPage() - 1));
    feedNextButton.addEventListener('click', () => navigateFeedPage(currentFeedPage() + 1));
    bindPageInput($('index'), () => currentPage+1, page => showPage(page-1));
    bindPageInput(feedPageInput, currentFeedPage, navigateFeedPage);
    $('page-prev').addEventListener('click', () => showPage(currentPage - 1));
    $('page-next').addEventListener('click', () => showPage(currentPage + 1));
    $('open').addEventListener('click', openCurrentWork);
    bookmarkButton.addEventListener('click', bookmarkCurrentWork);
    downloadCurrentButton.addEventListener('click', downloadCurrentPage);
    downloadAllButton.addEventListener('click', () => currentInfo && downloadAction('downloadWork', currentInfo.id, currentInfo));
    $('density').addEventListener('click', cycleDensity);
    $('batch-toggle').addEventListener('click', toggleBatchMode);
    $('batch-cancel').addEventListener('click', () => setBatchMode(false));
    $('batch-download').addEventListener('click', downloadBatch);
    $('filter').addEventListener('change', applyFilter);
    $('zoom-in').addEventListener('click', () => setZoom(zoom * 1.25, null, true));
    $('zoom-out').addEventListener('click', () => setZoom(zoom / 1.25, null, true));
    $('zoom-reset').addEventListener('click', () => setZoom(1, null, true));
    $('stage').addEventListener('wheel', onWheel, { passive: false });
    $('stage').addEventListener('pointerdown', onPointerDown);
    $('stage').addEventListener('pointermove', onPointerMove);
    $('stage').addEventListener('pointerup', onPointerUp);
    $('stage').addEventListener('pointercancel', onPointerUp);
    $('stage').addEventListener('lostpointercapture', onPointerUp);
    previewImage.addEventListener('dragstart', onImageDragStart);
    previewImage.addEventListener('dragend', onImageDragEnd);
    new ResizeObserver(([{ contentRect }]) => {
      imageWidth = contentRect.width;
      imageHeight = contentRect.height;
      if (zoom > 1 && imageWidth) applyTransform();
    }).observe(previewImage);
    // Keep every keyboard target and its square footprint. Only near-view
    // buttons need live images, labels and status nodes on a long page.
    thumbObserver = new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!target.isConnected) continue;
        if (isIntersecting) mountThumbnail(target, store.get(target.dataset.workId));
        else if (target.firstChild) target.replaceChildren();
      }
    }, { root: feed, rootMargin: '480px 0px' });
    feed.addEventListener('scroll', onFeedScroll, { passive: true });
    bindResizer();
    document.addEventListener('keydown', onKeyDown, true);
  }

  function showWorkbench() {
    if (!isWorkbenchRoute() || pageSuspended) return;
    if (!store.size) { scheduleScan(); return; }
    ensureUI();
    const returning = !workspaceVisible;
    workspaceVisible = true;
    window.PixivPlusUI?.setWorkbenchActive(true);
    shell.hidden = false;
    window.PixivPlusDownloadPanel?.setWorkbenchActive(true);
    if (currentWorkId && !currentInfo && selectionController?.signal.aborted) selectWork(currentWorkId, false);
    else if (returning && currentInfo) showPage(currentPage);
    syncFeedPagination();
    scheduleAutoOriginalPreload();
  }

  function currentFeedPage() {
    const value = Number(new URL(location.href).searchParams.get('p'));
    return Number.isSafeInteger(value) && value > 0 ? value : 1;
  }

  function syncFeedPagination() {
    if (!feedPageInput) return;
    const page = currentFeedPage();
    if (shadow.activeElement !== feedPageInput) feedPageInput.value = String(page);
    feedPrevButton.disabled = page <= 1;
    feedNextButton.disabled = store.size === 0;
  }

  function bindPageInput(input, current, navigate) {
    input.onfocus = () => input.select();
    input.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') input.value = String(current());
      if (event.key === 'Escape' || event.key === 'Enter') input.blur();
    };
    input.onchange = () => {
      const text = input.value.trim().normalize('NFKC');
      const page = /^\d+$/.test(text) ? Number(text) : 0;
      input.value = String(current());
      if (Number.isSafeInteger(page) && page > 0 && page !== current()) navigate(page);
    };
  }

  function navigateFeedPage(page) {
    const nextPage = Number.isSafeInteger(page) && page > 0 ? page : currentFeedPage();
    if (nextPage === currentFeedPage()) {
      feedPageInput.value = String(nextPage);
      return;
    }
    const url = new URL(location.href);
    if (nextPage === 1) url.searchParams.delete('p');
    else url.searchParams.set('p', String(nextPage));
    location.assign(url.href);
  }

  function deactivate() {
    if (!workspaceVisible) return;
    workspaceVisible = false;
    releaseDragExport();
    window.PixivPlusUI?.closeDialog?.();
    window.PixivPlusUI?.setWorkbenchActive(false);
    selectionController?.abort();
    cancelPreview();
    if (previewImage) {
      previewImage.onload = previewImage.onerror = null;
      previewImage.removeAttribute('src');
    }
    previewBlob = null;
    if (previewObjectUrl) { URL.revokeObjectURL(previewObjectUrl); previewObjectUrl = null; }
    stopBackgroundLoading();
    window.PixivPlusAPI.pruneCaches();
    if (shell) shell.hidden = true;
    window.PixivPlusDownloadPanel?.setWorkbenchActive(false);
  }

  const linkSelector = 'a[href*="/artworks/"]';
  const dirtyLinks = new Set();
  let fullScan = false;

  function collectLink(element) {
    const link = element.closest(linkSelector);
    if (link) { dirtyLinks.add(link); return; }
    // In some cards the image and title anchor are siblings.
    if (element.tagName === 'IMG' || element.tagName === 'PICTURE') {
      const sibling = element.closest('li,article,figure')?.querySelector(linkSelector);
      if (sibling) dirtyLinks.add(sibling);
    }
  }

  function observeChanges(mutations) {
    if (pageSuspended || fullScan) return;
    for (const change of mutations) {
      if (change.type === 'attributes') {
        const node = change.target;
        if (node.tagName === 'A' || node.tagName === 'IMG') collectLink(node);
        continue;
      }
      for (const node of change.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(linkSelector)) dirtyLinks.add(node);
        else {
          const links = node.querySelectorAll(linkSelector);
          if (links.length) for (const link of links) dirtyLinks.add(link);
          else if (node.tagName === 'IMG' || node.querySelector('img')) collectLink(node);
        }
      }
    }
    if (dirtyLinks.size) scheduleScan(false);
  }

  function scheduleScan(all = true) {
    if (all) fullScan = true;
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(() => {
      scanQueued = false;
      const all = fullScan;
      fullScan = false;
      scanDocument(all ? undefined : dirtyLinks);
      dirtyLinks.clear();
    });
  }

  function scanDocument(links = document.querySelectorAll(linkSelector)) {
    if (!isWorkbenchRoute() || pageSuspended) return;
    const discovered = new Map();
    for (const link of links) {
      if (!link.isConnected) continue;
      const id = model.extractWorkId(link.getAttribute('href')) || model.extractWorkId(link.href);
      if (!id || previousPageLinks.get(link) === id) continue;
      previousPageLinks.delete(link);
      const image = link.querySelector('img') || link.closest('li,article,figure')?.querySelector(':scope > img, :scope > picture > img');
      // Never walk the shared list or inspect every ancestor per artwork.
      // Bookmark controls are resolved once, only if the API needs a fallback.
      if (!image && discovered.has(id)) continue;
      const previous = sourceLinks.get(id)?.deref();
      if (previous !== link && (image || !previous?.isConnected)) sourceLinks.set(id, new WeakRef(link));
      const title = image?.alt || link.getAttribute('aria-label') || '';
      const src = image?.getAttribute('src') || '';
      const thumbUrl = (image?.srcset && image.currentSrc)
        || (src.startsWith('data:') && image?.dataset.src) || src || image?.dataset.src || '';
      const record = store.get(id);
      if (record && (!title || record.title === title || record.loaded)
        && (!thumbUrl || record.thumbUrl === thumbUrl || (record.loaded && record.thumbUrl))) continue;
      discovered.set(id, { id, title, thumbUrl });
    }
    if (!discovered.size) return;
    const { added, updated } = store.merge(discovered.values());
    if (store.size && !workspaceVisible) showWorkbench();
    const parent = added.length > 1 ? document.createDocumentFragment() : feed;
    for (const record of added) addThumbnail(record, parent);
    if (parent !== feed) feed.append(parent);
    for (const record of updated) updateThumbnail(record);
    if (search.value || $('filter').value === 'unread') applyFilter();
    else if (added.length) {
      if (!emptyState.hidden) emptyState.hidden = true;
      updateCounts();
    }
    if (!added.length) return;
    if (!currentWorkId) selectWork(store.at(0).id, false);
    else if ($('work-next').disabled) updateNavigation();
    if (originalMode) scheduleAutoOriginalPreload();
  }

  function addThumbnail(record, parent) {
    const button = document.createElement('button');
    button.className = 'ppw-thumb';
    button.dataset.workId = record.id;
    button.setAttribute('aria-label', record.title || record.id);
    if (!seenWorkIds.has(record.id)) unreadCount++;
    else if ($('filter').value === 'unread') button.hidden = true;
    if (batchMode) button.setAttribute('aria-pressed', 'false');
    parent.appendChild(button);
    thumbElements.set(record.id, button);
    if (thumbElements.size <= 18) mountThumbnail(button, record);
    else thumbObserver.observe(button);
  }

  function mountThumbnail(button, record) {
    if (button.firstChild || !record) return;
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    const check = document.createElement('span');
    check.className = 'ppw-check';
    check.textContent = '✓';
    check.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'ppw-thumb-label';
    button.append(image, label, check);
    if (!seenWorkIds.has(record.id)) button.append(createUnreadMarker());
    updateThumbnail(record);
  }

  function applyDetails(record, info) {
    const changed = info.title !== record.title || info.artist !== record.artist;
    updateThumbnail(store.update(record.id, {
      title: info.title, artist: info.artist, pageCount: info.pageCount,
      thumbUrl: info.urls.small || info.urls.regular || record.thumbUrl,
      isUgoira: info.isUgoira, loaded: true
    }));
    if (changed && search?.value) applyFilter();
  }

  function updateThumbnail(record) {
    const button = thumbElements.get(record.id);
    if (!button) return;
    button.setAttribute('aria-label', record.title || record.id);
    const image = button.firstChild;
    if (!image) return;
    if (record.thumbUrl && image.getAttribute('src') !== record.thumbUrl) image.src = record.thumbUrl;
    button.querySelector('.ppw-thumb-label').textContent = record.title || record.id;
    let badge = button.querySelector('.ppw-badge');
    const badgeText = record.isUgoira ? t('动图', 'Ugoira') : record.pageCount > 1 ? `${record.pageCount}P` : '';
    if (badgeText && !badge) {
      badge = document.createElement('span');
      badge.className = 'ppw-badge';
      button.appendChild(badge);
    }
    if (badge) {
      badge.textContent = badgeText;
      badge.hidden = !badgeText;
    }
    renderOriginalState(record.id);
  }

  function setOriginalState(id, patch) {
    const previous = originalStates.get(id);
    const next = { ...previous, ...patch };
    if (previous?.url !== next.url) {
      const old = originalIdsByUrl.get(previous?.url);
      old?.delete(id);
      if (old && !old.size) originalIdsByUrl.delete(previous.url);
      if (!originalIdsByUrl.has(next.url)) originalIdsByUrl.set(next.url, new Set());
      originalIdsByUrl.get(next.url).add(id);
    }
    if (previous?.state === 'cached') cachedCount--;
    if (next.state === 'cached') cachedCount++;
    originalStates.set(id, next);
    renderOriginalState(id);
  }

  function renderOriginalState(id) {
    const button = thumbElements.get(id), value = originalStates.get(id);
    if (!value?.state || !button?.firstChild) return;
    let bar = button.querySelector('.ppw-cache-progress');
    if (!bar) {
      bar = document.createElement('span'); bar.className = 'ppw-cache-progress';
      bar.setAttribute('aria-hidden', 'true'); bar.appendChild(document.createElement('i')); button.appendChild(bar);
    }
    bar.dataset.state = value.state;
    bar.dataset.indeterminate = String(value.state === 'loading' && value.progress == null);
    bar.style.setProperty('--progress', `${value.progress || 0}%`);
    button.dataset.originalState = value.state;
    const labels = renderOriginalState.labels ||= {
      queued: t('首张原图等待加载', 'First original queued'), loading: t('首张原图加载中', 'Loading first original'),
      cached: t('首张原图已缓存 · 可直接保存', 'First original cached · ready to save'), failed: t('首张原图加载失败 · 点击加载本页原图重试', 'First original failed · retry with Load page originals'),
      paused: t('首张原图加载已暂停', 'First original paused'), released: t('首张原图缓存已释放 · 使用时重新加载', 'First original cache released · load again when needed')
    };
    const status = (labels[value.state] || '') + (value.state === 'loading' && value.progress != null ? ` ${Math.floor(value.progress)}%` : '');
    const name = store.get(id)?.title || id;
    button.title = `${name} · ${status}`;
    button.setAttribute('aria-label', button.title);
  }

  function onThumbnailClick(event, id) {
    if (!batchMode) {
      selectWork(id);
      return;
    }
    let ids = [id];
    if (event.shiftKey && lastBatchWorkId) {
      const visible = visibleRecords();
      const index = visible.findIndex(record => record.id === id);
      const anchor = visible.findIndex(record => record.id === lastBatchWorkId);
      if (anchor >= 0 && index >= 0) {
        ids = visible.slice(Math.min(anchor, index), Math.max(anchor, index) + 1).map(record => record.id);
      }
    }
    const select = !batchSelection.has(id);
    for (const target of ids) {
      if (select) batchSelection.add(target);
      else batchSelection.delete(target);
    }
    lastBatchWorkId = id;
    renderBatchSelection(ids);
  }

  async function selectWork(id, scrollIntoView = true) {
    if (!store.get(id) || (currentWorkId === id && selectionController &&
      !selectionController.signal.aborted && error.hidden)) return;
    selectionController?.abort();
    cancelPreview();
    const previousPrefetch = nextPrefetchController;
    selectionController = new AbortController();
    const signal = selectionController.signal;
    previewImage.style.setProperty('--shift', store.indexOf(id) < store.indexOf(currentWorkId) ? '-9px' : '9px');
    const previous = thumbElements.get(currentWorkId);
    previous?.classList.remove('selected');
    previous?.removeAttribute('aria-current');
    currentWorkId = String(id);
    currentInfo = null;
    currentPage = 0;
    resetZoom();
    const selectedButton = thumbElements.get(currentWorkId);
    selectedButton?.classList.add('selected');
    selectedButton?.setAttribute('aria-current', 'true');
    if (scrollIntoView) selectedButton?.scrollIntoView({ block: 'nearest' });
    if ($('filter').value === 'unread') applyFilter();
    else updateNavigation();

    const record = store.get(currentWorkId);
    setViewerLoading(record);
    const version = ++requestVersion;
    try {
      const request = window.PixivPlusAPI.getWorkInfo(currentWorkId, {
        signal, priority: 'foreground', onPreview(url) {
          if (signal.aborted || requestVersion !== version) return;
          poster.src = url;
          poster.hidden = false;
          poster.classList.add('ready');
        }
      });
      // Register this consumer first if it is the prefetched neighbor.
      previousPrefetch?.abort();
      const info = await request;
      if (signal.aborted || version !== requestVersion || currentWorkId !== String(id)) return;
      currentInfo = info;
      applyDetails(record, info);
      renderInfo();
      showPage(0);
      prefetchNext();
    } catch (fetchError) {
      if (version !== requestVersion || signal.aborted) return;
      loading.hidden = true;
      error.firstElementChild.textContent = friendlyError(fetchError);
      error.hidden = false;
    }
  }

  function setViewerLoading(record) {
    loading.hidden = false;
    error.hidden = true;
    previewImage.hidden = true;
    previewImage.onload = null;
    previewImage.onerror = null;
    previewImage.dataset.originalUrl = '';
    previewBlob = null;
    previewImage.removeAttribute('src');
    if (previewObjectUrl) { URL.revokeObjectURL(previewObjectUrl); previewObjectUrl = null; }
    poster.classList.remove('ready');
    poster.removeAttribute('src');
    poster.hidden = !record.thumbUrl;
    if (record.thumbUrl) poster.src = record.thumbUrl;
    title.title = title.textContent = record.title || `${t('作品','Artwork')} ${record.id}`;
    facts.title = facts.textContent = t('正在载入作品…','Loading artwork…');
    tags.open = false;
    tags.hidden = true;
    downloadAllButton.hidden = true;
    downloadCurrentButton.disabled = bookmarkButton.disabled = true;
    bookmarkButton.classList.remove('active');
    bookmarkButton.setAttribute('aria-pressed', 'false');
    bookmarkButton.removeAttribute('aria-busy');
    labelButton(bookmarkButton, ui.t('Bookmark'));
    labelButton(downloadCurrentButton, ui.t('Download original'));
    $('page-nav').hidden = true;
  }

  function labelButton(button, label) {
    button.title = button.querySelector('.label').textContent = label;
    button.setAttribute('aria-label', label);
  }

  function renderInfo() {
    if (!currentInfo) return;
    bookmarkButton.disabled = bookmarkRequests.has(currentWorkId);
    title.title = title.textContent = currentInfo.title || currentWorkId;
    bookmarkButton.classList.toggle('active', Boolean(currentInfo.isBookmarked));
    bookmarkButton.setAttribute('aria-pressed', String(currentInfo.isBookmarked));
    bookmarkButton.setAttribute('aria-busy', String(bookmarkButton.disabled));
    labelButton(bookmarkButton, currentInfo.isBookmarked ? t('已收藏','Bookmarked') : ui.t('Bookmark'));
    labelButton(downloadAllButton, ui.t(allPages ? 'Download all pages' : 'Choose pages'));
    labelButton(downloadCurrentButton, currentInfo.isUgoira ? t('下载动图 ZIP','Download ZIP') : ui.t('Download original'));
    downloadAllButton.hidden = currentInfo.pageCount <= 1 || currentInfo.isUgoira;
    const list = currentInfo.tags;
    tags.hidden = !list.length;
    tags.firstElementChild.textContent = '#' + list.slice(0, 2).join('   #') + (list.length > 2 ? `   +${list.length - 2}` : '');
    tags.lastElementChild.textContent = '#' + list.join('    #');
  }

  function cancelPreview() {
    if (!previewController) return;
    previewController.abort();
    previewController = null;
    if (currentPage === 0 && !preloadRun && originalStates.get(currentWorkId)?.state === 'loading') {
      setOriginalState(currentWorkId, { state: 'paused', progress: 0 });
    }
  }

  function showPage(index, loadedBlob = null) {
    if (!currentInfo || index < 0 || index >= currentInfo.pageUrls.length) return;
    cancelPreview();
    const workId = currentWorkId;
    const page = currentInfo.pageUrls[index];
    const originalUrl = page.original;
    const regularUrl = page.regular || (index === 0 && (currentInfo.urls.regular || currentInfo.urls.small));
    const cached = loadedBlob || (originalMode && originalUrl && window.PixivPlusOriginalCache.peek(originalUrl));
    const upgrade = loadedBlob && index === currentPage && !previewImage.hidden;
    if (!upgrade) {
      // Bookmark and preference changes also render the toolbar. Only a
      // different image should clear confirmed dimensions and format.
      facts.title = facts.textContent = currentInfo.artist;
      if (index !== currentPage) previewImage.style.setProperty('--shift', index < currentPage ? '-9px' : '9px');
      resetZoom();
    }
    currentPage = index;
    if (index > 0) poster.hidden = true;
    previewBlob = cached || null;
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = cached ? URL.createObjectURL(cached) : null;
    loading.hidden = Boolean(upgrade);
    error.hidden = true;
    previewImage.hidden = !upgrade;
    previewImage.alt = `${currentInfo.title} - ${index + 1}`;
    downloadCurrentButton.disabled = !originalUrl && !currentInfo.isUgoira;
    const sources = [...new Set([previewObjectUrl, regularUrl, originalUrl].filter(Boolean))];
    let transferring = Boolean(originalUrl && originalMode && !cached);
    let waiting = false;
    const displayNext = () => {
      // A missing or failed regular preview must not trigger another GET for
      // the original while the shared cache is already downloading it.
      if (transferring && sources[0] === originalUrl) { waiting = true; return; }
      const url = sources.shift();
      if (!url) {
        loading.hidden = true;
        error.firstElementChild.textContent = t('无法加载这张预览图', 'Could not load this preview');
        error.hidden = false;
        previewImage.hidden = true;
        return;
      }
      previewImage.dataset.originalUrl = url === previewObjectUrl || url === originalUrl ? originalUrl : '';
      previewImage.src = url;
    };
    previewImage.onload = () => {
      if (!workspaceVisible || currentWorkId !== workId || currentPage !== index) return;
      loading.hidden = true;
      // The regular preview can already be on screen by the time /pages
      // resolves. Avoid fading that same image out and back in.
      previewImage.classList.toggle('continuous', !!upgrade ||
        (!poster.hidden && poster.classList.contains('ready') && poster.complete &&
          poster.naturalWidth > 0 && poster.src === previewImage.src));
      poster.hidden = true;
      poster.removeAttribute('src');
      previewImage.hidden = false;
      markWorkSeen(workId);
      const format = extensionFromUrl(originalUrl || previewImage.src);
      const animation = currentInfo.isUgoira ? ` · ${t('动图', 'Ugoira')}` : '';
      const pixels = previewImage.naturalWidth + '×' + previewImage.naturalHeight;
      const size = previewImage.dataset.originalUrl ? pixels : page.size || ui.t('Preview') + ' ' + pixels;
      facts.title = facts.textContent = `${currentInfo.artist} · ${size} · ${format}${animation}`;
    };
    previewImage.onerror = () => {
      if (previewObjectUrl) {
        URL.revokeObjectURL(previewObjectUrl);
        previewObjectUrl = null;
        previewBlob = null;
      }
      displayNext();
    };
    // Never substitute the first image for a missing later page.
    const multi = currentInfo.pageUrls.length > 1;
    $('page-nav').hidden = !multi;
    if (!upgrade || shadow.activeElement !== $('index')) $('index').value = String(index+1);
    pageLabel.textContent = multi ? '/ ' + currentInfo.pageUrls.length : '';
    $('page-prev').disabled = index === 0;
    $('page-next').disabled = index === currentInfo.pageUrls.length - 1;
    if (index === 0 && originalUrl) {
      const retained = window.PixivPlusOriginalCache.has(originalUrl);
      if (retained) setOriginalState(workId, { url: originalUrl, state: 'cached', progress: 100 });
      else if (!originalStates.has(workId)) setOriginalState(workId, { url: originalUrl });
    }
    if (transferring) {
      const controller = new AbortController();
      previewController = controller;
      const { signal } = controller;
      if (index === 0) setOriginalState(workId, { url: originalUrl, state: 'loading', progress: null });
      window.PixivPlusOriginalCache.get(originalUrl, { signal, onProgress: value => {
        if (index === 0) setOriginalState(workId, { state: 'loading', progress: value.total > 0 ? Math.min(99, value.received / value.total * 100) : null });
      } }).then(blob => {
        if (signal.aborted || currentWorkId !== workId || currentPage !== index) return;
        if (index === 0) {
          preloadedOriginalWorkIds.add(workId);
          failedOriginalWorkIds.delete(workId);
          setOriginalState(workId, { state: window.PixivPlusOriginalCache.has(originalUrl) ? 'cached' : 'released', progress: 100 });
        }
        showPage(index, blob);
      }).catch(() => {
        if (signal.aborted) return;
        if (index === 0) setOriginalState(workId, { state: 'failed', progress: 0 });
        transferring = false;
        if (waiting) displayNext();
      }).finally(() => { if (previewController === controller) previewController = null; });
    }
    displayNext();
  }

  function adjacentWork(delta) {
    for (let i = store.indexOf(currentWorkId) + delta; i >= 0 && i < store.size; i += delta) {
      const record = store.at(i);
      if (!thumbElements.get(record.id)?.hidden) return record;
    }
  }

  function updateNavigation() {
    $('work-prev').disabled = !adjacentWork(-1);
    $('work-next').disabled = !adjacentWork(1);
  }

  function moveWork(delta) {
    const next = adjacentWork(delta);
    if (next) selectWork(next.id);
  }

  function visibleRecords() {
    return store.all().filter(record => {
      const button = thumbElements.get(record.id);
      return button && !button.hidden;
    });
  }

  function openCurrentWork() {
    if (currentWorkId) window.open(`https://www.pixiv.net/artworks/${currentWorkId}`, '_blank', 'noopener');
  }

  function bookmarkControlIn(card) {
    if (!card) return null;
    const marker = card.querySelector([
      '[data-click-label="bookmark"]',
      'button[aria-label*="bookmark" i]',
      'button[aria-label*="ブックマーク"]',
      'button[aria-label*="收藏"]',
      'button[title*="bookmark" i]',
      'button[title*="ブックマーク"]',
      'button[title*="收藏"]'
    ].join(','));
    if (marker) return marker.closest('button') || marker.querySelector('button') || marker;
    return null;
  }

  function nativeBookmarkButton(workId) {
    const link = sourceLinks.get(String(workId))?.deref();
    if (!link?.isConnected || model.extractWorkId(link.href) !== String(workId)) return null;
    return bookmarkControlIn(findSourceCard(link, String(workId)));
  }

  async function bookmarkCurrentWork() {
    if (!currentWorkId || !currentInfo || bookmarkButton.disabled) return;
    const workId = currentWorkId;
    const info = currentInfo;
    if (bookmarkRequests.has(workId)) return;
    bookmarkRequests.add(workId);
    bookmarkButton.disabled = true;
    bookmarkButton.setAttribute('aria-busy', 'true');
    try {
      // Reconcile first: another tab or the native site may have changed it.
      const wanted = !info.isBookmarked;
      const fresh = await window.PixivPlusAPI.getWorkInfo(workId, { fresh: true, bookmarkOnly: true, priority: 'foreground' });
      // A second tab may already have performed the action shown by our UI.
      // Do not undo it just because our local icon was stale.
      if (fresh.isBookmarked === wanted) {
        info.isBookmarked = wanted;
        info.bookmarkId = fresh.bookmarkId;
      } else try {
        if (fresh.isBookmarked) {
          await window.PixivPlusAPI.unbookmarkWork(workId, fresh.bookmarkId);
          info.isBookmarked = false;
          info.bookmarkId = '';
        } else {
          const result = await window.PixivPlusAPI.bookmarkWork(workId);
          info.isBookmarked = true;
          info.bookmarkId = result.bookmarkId || '';
        }
      } catch (mutationError) {
        // Missing CSRF means no AJAX mutation was sent. Delegate only then,
        // and verify the server result instead of treating click() as success.
        const nativeButton = nativeBookmarkButton(workId);
        if (mutationError.message !== 'CSRF_TOKEN_MISSING' || !nativeButton || nativeButton.disabled) throw mutationError;
        nativeButton.click();
        let confirmed = false;
        for (let attempt = 0; attempt < 5; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 600));
          const result = await window.PixivPlusAPI.getWorkInfo(workId, { fresh: true, bookmarkOnly: true, priority: 'foreground' });
          if (result.isBookmarked === !fresh.isBookmarked) {
            info.isBookmarked = result.isBookmarked;
            info.bookmarkId = result.bookmarkId;
            confirmed = true; break;
          }
        }
        if (!confirmed) throw new Error('BOOKMARK_NOT_CONFIRMED');
      }
      if (currentWorkId === workId && currentInfo) {
        currentInfo.isBookmarked = info.isBookmarked;
        currentInfo.bookmarkId = info.bookmarkId;
        renderInfo();
        showToast(t('收藏状态已更新', 'Bookmark updated'));
      }
    } catch (bookmarkError) {
      console.warn('[PixivPlus] Bookmark update failed', bookmarkError);
      if (currentWorkId === workId) showToast(t('收藏状态更新失败', 'Could not update bookmark'));
    } finally {
      bookmarkRequests.delete(workId);
      bookmarkButton.disabled = !currentInfo || bookmarkRequests.has(currentWorkId);
      bookmarkButton.setAttribute('aria-busy', String(bookmarkRequests.has(currentWorkId)));
    }
  }

  async function downloadAction(method, ...args) {
    try {
      const api = await window.PixivPlusLoadDownloads();
      if (!workspaceVisible) return;
      if (method === 'openQueue') window.PixivPlusDownloadPanel.openQueue();
      else await api[method](...args);
    } catch {
      showToast(window.PixivPlusUI.t('Refresh Pixiv and try again'));
    }
  }

  function downloadCurrentPage() {
    if (!currentInfo) return;
    if (currentInfo.isUgoira) {
      downloadAction('downloadAllWork', currentInfo);
      return;
    }
    const page = currentInfo.pageUrls[currentPage];
    if (!page?.original) return;
    const filename = window.PixivPlusAPI.generateFilename(currentInfo, currentPage);
    downloadAction('downloadFile', page.original, filename, currentInfo.tags, {
      thumbUrl: page.regular || currentInfo.urls.small || currentInfo.urls.regular || '',
      title: currentInfo.title,
      artist: currentInfo.artist,
      workId: currentInfo.id,
      pageIndex: currentPage
    });
  }

  function toggleBatchMode() {
    setBatchMode(!batchMode);
  }

  function setBatchMode(value) {
    batchMode = Boolean(value);
    shell.classList.toggle('batch', batchMode);
    const toggle = $('batch-toggle');
    toggle.classList.toggle('active', batchMode);
    toggle.setAttribute('aria-pressed', String(batchMode));
    if (!batchMode) {
      batchSelection.clear();
      lastBatchWorkId = null;
    } else if (currentWorkId && !thumbElements.get(currentWorkId)?.hidden) {
      batchSelection.add(currentWorkId);
      lastBatchWorkId = currentWorkId;
    }
    renderBatchSelection();
  }

  function renderBatchSelection(ids = thumbElements.keys()) {
    for (const id of ids) {
      const button = thumbElements.get(id);
      if (!button) continue;
      const selected = batchSelection.has(id);
      button.classList.toggle('batch-selected', selected);
      if (batchMode) button.setAttribute('aria-pressed', String(selected));
      else button.removeAttribute('aria-pressed');
    }
    batchCount.textContent = t('已选择 {count} 项', '{count} selected').replace('{count}', String(batchSelection.size));
    batchBar.hidden = !batchMode;
    $('batch-download').disabled = batchSelection.size === 0;
  }

  async function downloadBatch() {
    const ids = [...batchSelection];
    if (!ids.length) return;
    setBatchMode(false);
    showToast(t('正在准备所选作品…', 'Preparing selected artworks…'));
    await downloadAction('downloadWorks', ids);
  }

  function applyFilter() {
    if (!shadow) return;
    const filter = $('filter').value;
    const query = search.value.trim().toLowerCase();
    let count = 0, selectionChanged = false;
    for (const record of store.all()) {
      const visible = (filter === 'all' || record.id === currentWorkId || !seenWorkIds.has(record.id))
        && (!query || record.id.includes(query) || record.title.toLowerCase().includes(query) || record.artist.toLowerCase().includes(query));
      const button = thumbElements.get(record.id);
      if (button && button.hidden === visible) button.hidden = !visible;
      if (visible) count++;
      if (!visible) {
        if (batchSelection.delete(record.id)) selectionChanged = true;
        if (lastBatchWorkId === record.id) lastBatchWorkId = null;
      }
    }
    if (selectionChanged) renderBatchSelection();
    emptyState.hidden = count > 0;
    updateNavigation();
    updateCounts(count);
  }

  function cycleDensity() {
    density = density === 'balanced' ? 'compact' : density === 'compact' ? 'filmstrip' : 'balanced';
    applyDensity();
    chrome.storage.local.set({ workbenchDensity: density });
  }

  function applyDensity() {
    if (!shell) return;
    shell.dataset.density = density;
    $('density').title = $('density').getAttribute('aria-label') + ' · ' + (density === 'compact' ? 3 : density === 'balanced' ? 2 : 1);
  }

  function bindResizer() {
    const resizer = $('resizer');
    let startX = 0;
    let startWidth = 0;
    resizer.setAttribute('aria-valuenow', String(leftWidth));
    resizer.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const width = event.key === 'Home' ? 240 : event.key === 'End' ? 520 : leftWidth + (event.key === 'ArrowLeft' ? -10 : 10);
      leftWidth = Math.round(clamp(width, 240, Math.min(520, window.innerWidth * .5)));
      shell.style.setProperty('--ppw-left-width', leftWidth + 'px');
      resizer.setAttribute('aria-valuenow', String(leftWidth));
      chrome.storage.local.set({ workbenchLeftWidth: leftWidth });
    });
    resizer.addEventListener('lostpointercapture', () => resizer.classList.remove('dragging'));
    resizer.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      startX = event.clientX;
      startWidth = leftWidth;
      resizer.classList.add('dragging');
      resizer.setPointerCapture(event.pointerId);
    });
    resizer.addEventListener('pointermove', event => {
      if (!resizer.hasPointerCapture(event.pointerId)) return;
      leftWidth = clamp(startWidth + event.clientX - startX, 240, Math.min(520, window.innerWidth * 0.5));
      shell.style.setProperty('--ppw-left-width', `${leftWidth}px`);
      resizer.setAttribute('aria-valuenow', String(Math.round(leftWidth)));
    });
    resizer.addEventListener('pointercancel', event => {
      if (!resizer.hasPointerCapture(event.pointerId)) return;
      leftWidth = startWidth;
      shell.style.setProperty('--ppw-left-width', leftWidth + 'px');
      resizer.setAttribute('aria-valuenow', String(leftWidth));
    });
    resizer.addEventListener('pointerup', event => {
      if (!resizer.hasPointerCapture(event.pointerId)) return;
      resizer.releasePointerCapture(event.pointerId);
      resizer.classList.remove('dragging');
      chrome.storage.local.set({ workbenchLeftWidth: Math.round(leftWidth) });
    });
  }

  function onFeedScroll() {
    if (feed.scrollHeight - feed.scrollTop - feed.clientHeight > 700 || nativeLoadRequested) return;
    nativeLoadRequested = true;
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' });
    setTimeout(() => {
      nativeLoadRequested = false;
    }, 900);
  }

  function onWheel(event) {
    if (!currentInfo || previewImage.hidden || event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    setZoom(zoom * Math.exp(clamp(-event.deltaY * (event.deltaMode ? .04 : .0016), -.26, .26)), event);
  }

  function onPointerDown(event) {
    if (imageDragActive || ![0, 1].includes(event.button)
      || event.target.closest?.('button,a,input,select,textarea')) return;
    if (zoom === 1) {
      if (event.pointerType === 'touch') {
        pointerStart = event.isPrimary && !previewImage.hidden
          ? { swipe:true, id:event.pointerId, x:event.clientX, y:event.clientY } : null;
      }
      return;
    }
    // Leave a plain mouse drag on the image to the browser, at every zoom.
    // Shift/middle-button, touch, and the empty stage still pan the canvas.
    if (event.target === previewImage && event.button === 0 && !event.shiftKey && event.pointerType !== 'touch') return;
    event.preventDefault();
    previewImage.classList.remove('smooth');
    pointerStart = { id: event.pointerId, x: event.clientX, y: event.clientY, panX, panY };
    event.currentTarget.dataset.panning = 'true';
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event) {
    if (!pointerStart || pointerStart.swipe || pointerStart.id !== event.pointerId) return;
    panX = pointerStart.panX + event.clientX - pointerStart.x;
    panY = pointerStart.panY + event.clientY - pointerStart.y;
    if (!transformQueued) {
      transformQueued = true;
      requestAnimationFrame(() => { transformQueued = false; applyTransform(); });
    }
  }

  function onPointerUp(event) {
    if (!pointerStart || pointerStart.id !== event.pointerId) return;
    const start = pointerStart;
    pointerStart = null;
    if (start.swipe) {
      const dx = start.x - event.clientX, dy = start.y - event.clientY;
      if (event.type !== 'pointerup' || Math.max(Math.abs(dx), Math.abs(dy)) < 44) return;
      if (Math.abs(dy) > Math.abs(dx)) moveWork(Math.sign(dy));
      else showPage(currentPage + Math.sign(dx));
      return;
    }
    event.currentTarget.dataset.panning = 'false';
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function onImageDragStart(event) {
    if (!currentInfo || previewImage.hidden || pointerStart || event.shiftKey || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    const originalUrl = currentInfo.pageUrls[currentPage]?.original;
    const imageUrl = originalUrl || previewImage.currentSrc || previewImage.src;
    if (!imageUrl) { event.preventDefault(); return; }
    let url;
    try { url = new URL(imageUrl, location.href); } catch { event.preventDefault(); return; }
    if (!['http:', 'https:'].includes(url.protocol)) { event.preventDefault(); return; }

    // dragstart must remain synchronous. Never fetch, open a folder picker,
    // or enqueue a download here; only attach already-available bytes.
    const blob = window.PixivPlusOriginalCache.peek(originalUrl)
      || (previewImage.dataset.originalUrl === originalUrl ? previewBlob : null);
    const filename = window.PixivPlusAPI.generateFilename(currentInfo, currentPage);
    const mime = (blob?.type.startsWith('image/') && blob.type) || ({ JPG: 'image/jpeg', JPEG: 'image/jpeg', PNG: 'image/png',
      GIF: 'image/gif', WEBP: 'image/webp', AVIF: 'image/avif' }[extensionFromUrl(url.href)] || 'application/octet-stream');
    releaseDragExport();
    imageDragActive = true;
    const transfer = event.dataTransfer;
    transfer.effectAllowed = 'copyLink';
    transfer.setData('text/uri-list', url.href);
    transfer.setData('text/plain', url.href);
    const escape = value => String(value).replace(/[&<>"']/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[character]));
    transfer.setData('text/html', `<img src="${escape(url.href)}" alt="${escape(previewImage.alt)}">`);
    if (blob) {
      // Web upload targets receive a real File with the existing naming rule.
      // Preserve the browser's native image payload if file items are unsupported.
      try { transfer.items?.add(new File([blob], filename, { type: mime })); } catch {}
      // Independent of the preview URL: changing artworks or finishing preload
      // must not revoke a file that the destination window is still consuming.
      dragObjectUrl = URL.createObjectURL(blob);
    }
    // Chromium desktop file-drop support; other targets use File/HTML/URL above.
    transfer.setData('DownloadURL', `${mime}:${filename}:${dragObjectUrl || url.href}`);
  }

  function onImageDragEnd() {
    imageDragActive = false;
    // Native destinations may consume the promised file after drop/dragend.
    // Release this bounded, single-export URL after a short grace period.
    if (dragObjectUrl) dragReleaseTimer = setTimeout(releaseDragExport, 60_000);
  }

  function releaseDragExport() {
    clearTimeout(dragReleaseTimer);
    dragReleaseTimer = null;
    if (dragObjectUrl) URL.revokeObjectURL(dragObjectUrl);
    dragObjectUrl = null;
    imageDragActive = false;
  }

  let focusTween;
  function setZoom(value, event, smooth = false) {
    const next = clamp(value, 1, 8);
    if (next === zoom) return;
    focusTween?.cancel();
    previewImage.classList.toggle('smooth', smooth);
    const rect = event && $('stage').getBoundingClientRect();
    const x = rect ? event.clientX - rect.x - rect.width / 2 : 0;
    const y = rect ? event.clientY - rect.y - rect.height / 2 : 0;
    panX = x + (panX - x) * next / zoom;
    panY = y + (panY - y) * next / zoom;
    zoom = next;
    applyTransform();
    if (shadow) {
      $('zoom-reset').textContent = Math.round(zoom * 100) + '%';
      $('zoom-out').disabled = zoom === 1;
      $('zoom-in').disabled = zoom === 8;
    }
  }

  function resetZoom() {
    focusTween?.cancel();
    if (pointerStart) $('stage').dataset.panning = 'false';
    pointerStart = null;
    setZoom(1);
  }

  function applyTransform() {
    const dx = imageWidth * (zoom - 1) / 2, dy = imageHeight * (zoom - 1) / 2;
    panX = clamp(panX, -dx, dx);
    panY = clamp(panY, -dy, dy);
    previewImage.style.transform = zoom === 1 ? '' : `translate(${panX}px,${panY}px) scale(${zoom})`;
  }

  function toggleFocus() {
    // Animate the change of image bounds, never the grid or the surrounding
    // document. The two layout reads occur only on an explicit mode change.
    const before = zoom === 1 && !previewImage.hidden &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches && previewImage.getBoundingClientRect();
    focusTween?.cancel();
    focusMode = !focusMode;
    shell.classList.toggle('focus', focusMode);
    const button = $('focus');
    button.setAttribute('aria-pressed', String(focusMode));
    ui.icon(button, focusMode ? 'exit' : 'focus');
    button.title = focusMode ? t('退出专注模式','Exit focus mode') : ui.t('Focus mode');
    button.setAttribute('aria-label', button.title);
    if (!focusMode) thumbElements.get(currentWorkId)?.scrollIntoView({block:'nearest'});
    $('help').open = false;
    if (before?.width) {
      const after = previewImage.getBoundingClientRect();
      if (after.width) {
        const dx = before.x - after.x + (before.width - after.width) / 2;
        const dy = before.y - after.y + (before.height - after.height) / 2;
        focusTween = previewImage.animate([
          { transform: `translate(${dx}px,${dy}px) scale(${before.width / after.width})` },
          { transform: 'none' }
        ], { duration: 220, easing: 'cubic-bezier(.2,.7,.2,1)' });
      }
    }
  }

  function onKeyDown(event) {
    const target = event.composedPath?.()[0] || event.target;
    if (target?.id === 'ppw-resizer' && event.key.startsWith('Arrow')) return;
    if (!workspaceVisible || !isWorkbenchRoute() || event.defaultPrevented
      || event.isComposing || event.metaKey || event.ctrlKey || event.altKey
      || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName) || target?.isContentEditable
      || ui?.isDialogOpen?.()) return;
    const key = event.key.toLowerCase();
    if (event.repeat && ['b', 'd', ' ', 'enter'].includes(key)) return;
    if (['BUTTON', 'A', 'SUMMARY'].includes(target?.tagName) && (event.code === 'Space' || event.key === 'Enter')) return;
    if (key === '/' && !focusMode) { event.preventDefault(); search.focus(); search.select(); }
    else if (key === '?' && !focusMode) { event.preventDefault(); $('help').open = !$('help').open; }
    else if (key === 'j') { event.preventDefault(); moveWork(1); }
    else if (key === 'k') { event.preventDefault(); moveWork(-1); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); showPage(currentPage - 1); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); showPage(currentPage + 1); }
    else if (key === 'd') {
      event.preventDefault();
      if (event.shiftKey && currentInfo) downloadAction('downloadAllWork', currentInfo);
      else downloadCurrentPage();
    } else if (key === 'b') {
      event.preventDefault();
      bookmarkCurrentWork();
    } else if (event.code === 'Space') {
      event.preventDefault();
      toggleFocus();
    } else if (event.key === 'Escape') {
      if (!batchMode && window.PixivPlusDownloadPanel?.closeQueue?.()) return;
      if ($('help').open || tags.open) $('help').open = tags.open = false;
      else if (batchMode) setBatchMode(false);
      else if (focusMode) toggleFocus();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      openCurrentWork();
    }
  }

  function getWorkInfoCached(id, signal) {
    // One bounded, expiring cache in the API layer. currentInfo separately
    // retains the visible artwork, even after its cache entry expires.
    return window.PixivPlusAPI.getWorkInfo(String(id), { signal });
  }

  function canLoadInBackground() {
    return !pageSuspended && workspaceVisible && isWorkbenchRoute()
      && (hiddenSince === null || Date.now() - hiddenSince < BACKGROUND_IDLE_MS);
  }

  function stopBackgroundLoading() {
    clearTimeout(autoPreloadTimer);
    autoPreloadTimer = null;
    preloadController?.abort();
    for (const [id, value] of originalStates) {
      if (value.state === 'queued' || value.state === 'loading') setOriginalState(id, { state: 'paused', progress: 0 });
    }
    nextPrefetchCancel?.();
    nextPrefetchCancel = null;
    nextPrefetchController?.abort();
    nextPrefetchController = null;
  }

  function onVisibilityChange() {
    clearTimeout(backgroundIdleTimer);
    if (document.hidden) {
      if (hiddenSince === null) hiddenSince = Date.now();
      backgroundIdleTimer = setTimeout(() => {
        cancelPreview();
        stopBackgroundLoading();
        window.PixivPlusAPI.pruneCaches();
      }, Math.max(0, BACKGROUND_IDLE_MS - (Date.now() - hiddenSince)));
    } else {
      hiddenSince = null;
      window.PixivPlusAPI.pruneCaches();
      window.PixivPlusOriginalCache.prune();
      if (workspaceVisible && currentInfo && originalMode && !previewController && previewImage?.hidden && !loading?.hidden) showPage(currentPage);
      scheduleAutoOriginalPreload();
      if (currentWorkId) prefetchNext();
    }
  }

  function scheduleAutoOriginalPreload() {
    if (!originalMode || !canLoadInBackground() || store.size === 0) return;
    if (preloadRun || autoPreloadTimer !== null) return;
    if (!store.all().some(record => !preloadedOriginalWorkIds.has(record.id) && !failedOriginalWorkIds.has(record.id))) return;
    autoPreloadTimer = setTimeout(() => {
      autoPreloadTimer = null;
      preloadCurrentPageOriginals(false);
    }, 500);
  }

  function preloadOriginalImage(url, signal, onProgress) {
    if (signal.aborted) return Promise.reject(new DOMException('Cancelled', 'AbortError'));
    if (!url) return Promise.reject(new Error('ORIGINAL_URL_MISSING'));
    return window.PixivPlusOriginalCache.get(url, { signal, onProgress });
  }

  function pauseOriginals(state = 'paused') {
    originalMode = false;
    const waiting = previewController && previewImage?.hidden;
    cancelPreview();
    if (waiting && workspaceVisible) showPage(currentPage);
    stopBackgroundLoading();
    updatePreloadButton(0, 0, state);
  }

  function updatePreloadButton(done, total, state = 'loading') {
    const button = loadOriginalsButton;
    if (!button) return;
    const running = state === 'loading', paused = state === 'paused';
    const ready = state === 'ready' && cachedCount > 0;
    button.classList.toggle('loading', running);
    button.classList.toggle('active', ready);
    const icon = running ? 'pause' : paused ? 'play' : ready ? 'check' : 'layers';
    if (button.dataset.i !== icon) ui.icon(button, icon);
    const label = running ? t('暂停预载 ', 'Pause ') + done + '/' + total
      : paused ? t('继续预载', 'Resume preload')
      : ready ? t('已缓存 ', 'Cached ') + cachedCount + '/' + store.size
      : ui.t('Load originals');
    button.querySelector('.label').textContent = label;
    button.title = running || paused ? label : t('预载每件作品的首张原图', 'Preload the first original of each work');
    button.setAttribute('aria-label', label);
  }

  function preloadCurrentPageOriginals(manual) {
    if (preloadRun) return preloadRun;
    if (manual) {
      clearTimeout(autoPreloadTimer);
      autoPreloadTimer = null;
      originalMode = true;
      failedOriginalWorkIds.clear();
      for (const id of preloadedOriginalWorkIds) {
        if (!window.PixivPlusOriginalCache.has(originalStates.get(id)?.url)) preloadedOriginalWorkIds.delete(id);
      }
    }
    if (!canLoadInBackground() || !originalMode) return Promise.resolve();
    const records = store.all().filter(record => (
      !preloadedOriginalWorkIds.has(record.id) && !failedOriginalWorkIds.has(record.id)
    ));
    if (!records.length) {
      updatePreloadButton(0, 0, failedOriginalWorkIds.size ? 'idle' : 'ready');
      return Promise.resolve();
    }

    const total = records.length;
    for (const record of records) {
      if (originalStates.get(record.id)?.state !== 'cached') setOriginalState(record.id, { state: 'queued', progress: 0 });
    }
    let cursor = 0;
    let finished = 0;
    let failed = 0;
    const controller = new AbortController();
    const startedOn = feedKey;
    preloadController = controller;
    const { signal } = controller;
    updatePreloadButton(0, total, 'loading');

    preloadRun = (async () => {
      const worker = async () => {
        while (cursor < records.length && !signal.aborted && canLoadInBackground()) {
          const record = records[cursor++];
          try {
            setOriginalState(record.id, { state: 'loading', progress: null });
            const info = await getWorkInfoCached(record.id, signal);
            if (signal.aborted || !canLoadInBackground()) return;
            const originalUrl = info.pageUrls?.[0]?.original || info.urls?.original || '';
            if (!originalUrl) throw new Error('ORIGINAL_URL_MISSING');
            setOriginalState(record.id, { url: originalUrl });
            const loaded = await preloadOriginalImage(originalUrl, signal, value => setOriginalState(record.id, {
              state: 'loading', progress: value.total > 0 ? Math.min(99, value.received / value.total * 100) : null
            }));
            if (signal.aborted || !canLoadInBackground()) return;
            preloadedOriginalWorkIds.add(record.id);
            setOriginalState(record.id, { state: window.PixivPlusOriginalCache.has(originalUrl) ? 'cached' : 'released', progress: 100 });
            if (currentWorkId === record.id && currentInfo && currentPage === 0 && !previewController &&
                previewImage.dataset.originalUrl !== originalUrl) showPage(0, loaded);
            applyDetails(record, info);
          } catch (preloadError) {
            if (signal.aborted || preloadError.name === 'AbortError') return;
            failed++;
            failedOriginalWorkIds.add(record.id);
            setOriginalState(record.id, { state: 'failed', progress: 0 });
            console.warn('[PixivPlus] Original preload failed', record.id, preloadError);
          } finally {
            if (!signal.aborted && canLoadInBackground()) {
              finished++;
              updatePreloadButton(finished, total, 'loading');
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, total) }, worker));
    })().finally(() => {
      preloadRun = null;
      preloadController = null;
      if (startedOn !== feedKey || !originalMode) {
        scheduleAutoOriginalPreload();
        return;
      }
      if (signal.aborted || !canLoadInBackground()) {
        for (const record of records) {
          if (['queued', 'loading'].includes(originalStates.get(record.id)?.state)) setOriginalState(record.id, { state: 'paused', progress: 0 });
        }
        updatePreloadButton(finished, total, 'paused');
        // A quick hide/show or route return may happen before abort settles.
        // Resume only if still requested; completed IDs remain untouched.
        scheduleAutoOriginalPreload();
        return;
      }
      updatePreloadButton(finished, total, failed === total ? 'idle' : 'ready');
      if (currentInfo && originalMode) {
        const url = currentInfo.pageUrls[currentPage]?.original;
        const cached = url && window.PixivPlusOriginalCache.peek(url);
        if (cached && previewImage.dataset.originalUrl !== url) showPage(currentPage, cached);
      }
      const message = failed
        ? t('有 {count} 张原图加载失败', '{count} originals could not be loaded').replace('{count}', String(failed))
        : t('原图预载完成', 'Original preload finished');
      showToast(message);
      if (originalMode) scheduleAutoOriginalPreload();
    });
    return preloadRun;
  }

  function prefetchNext() {
    nextPrefetchCancel?.();
    nextPrefetchController?.abort();
    nextPrefetchCancel = null;
    nextPrefetchController = null;
    if (!canLoadInBackground()) return;
    const next = adjacentWork(1);
    if (!next || next.loaded) return;
    const controller = new AbortController();
    nextPrefetchController = controller;
    const prefetch = () => {
      nextPrefetchCancel = null;
      if (!canLoadInBackground() || controller.signal.aborted) return;
      return getWorkInfoCached(next.id, controller.signal).then(info => {
        if (!canLoadInBackground() || controller.signal.aborted) return;
        applyDetails(next, info);
      }).catch(() => {}).finally(() => {
        if (nextPrefetchController === controller) nextPrefetchController = null;
      });
    };
    if ('requestIdleCallback' in window) {
      const task = window.requestIdleCallback(prefetch, { timeout: 1200 });
      nextPrefetchCancel = () => window.cancelIdleCallback(task);
    } else {
      const task = setTimeout(prefetch, 700);
      nextPrefetchCancel = () => clearTimeout(task);
    }
  }

  function updateCounts(filtered) {
    if (!shadow) return;
    const unread = unreadCount;
    if (filtered != null || (!search.value && $('filter').value === 'all')) $('count').textContent = String(filtered ?? store.size);
    $('summary').textContent = t('共 {count} 件 · {unread} 件未读', '{count} artworks · {unread} unread')
      .replace('{count}', String(store.size)).replace('{unread}', String(unread));
  }

  function createUnreadMarker() {
    const unread = document.createElement('span');
    unread.className = 'ppw-unread';
    unread.setAttribute('aria-hidden', 'true');
    return unread;
  }

  function replaceSeenWorkIds() {
    seenWorkIds.clear();
    for (const list of seenLists.values()) for (const id of list) {
      const normalized = String(id || '');
      if (normalized) seenWorkIds.add(normalized);
    }
    for (const id of pendingSeenIds) seenWorkIds.add(id);
  }

  function syncSeenChanges({ oldValue = [], newValue }) {
    // A normal write only appends IDs. Skip a full rebuild of markers on
    // every local save. A reset or a replacement still reconciles all rows.
    if (!Array.isArray(oldValue) || !Array.isArray(newValue) ||
        oldValue.length > newValue.length || !oldValue.every((id, i) => newValue[i] === id)) {
      return true;
    }
    let changed = false;
    for (let i = oldValue.length; i < newValue.length; i++) {
      const id = String(newValue[i]);
      if (!id || seenWorkIds.has(id)) continue;
      seenWorkIds.add(id);
      if (!store.get(id)) continue;
      unreadCount--;
      thumbElements.get(id)?.querySelector('.ppw-unread')?.remove();
      changed = true;
    }
    if (!changed) return;
    if ($('filter').value === 'unread') applyFilter();
    else updateCounts();
  }

  function markWorkSeen(id) {
    const normalized = String(id || '');
    if (!normalized || seenWorkIds.has(normalized)) return;
    seenWorkIds.add(normalized);
    unreadCount--;
    pendingSeenIds.add(normalized);
    thumbElements.get(normalized)?.querySelector('.ppw-unread')?.remove();
    updateCounts();
    chrome.runtime.sendMessage({ type: 'markWorkSeen', workId: normalized }, response => {
      pendingSeenIds.delete(normalized);
      if (chrome.runtime.lastError || !response?.ok) {
        replaceSeenWorkIds();
        syncSeenState();
        showToast(t('已读状态保存失败，请重试', 'Could not save read state; please retry'));
      }
    });
  }

  function syncSeenState() {
    if (!shadow) return;
    unreadCount = 0;
    for (const record of store.all()) {
      if (!seenWorkIds.has(record.id)) unreadCount++;
      const button = thumbElements.get(record.id);
      if (!button?.firstChild) continue;
      const marker = button.querySelector('.ppw-unread');
      if (seenWorkIds.has(record.id)) marker?.remove();
      else if (!marker) button.insertBefore(createUnreadMarker(), button.querySelector('.ppw-check'));
    }
    updateCounts();
    if ($('filter').value === 'unread') applyFilter();
  }

  function showToast(message) {
    const toast = $('toast');
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => { toast.hidden = true; }, 2200);
  }

  function extensionFromUrl(url) {
    return url?.match(/\.([a-z0-9]+)(?:\?|$)/i)?.[1]?.toUpperCase() || 'IMAGE';
  }

  function findSourceCard(link, workId) {
    let candidate = null;
    let node = link.parentElement;
    for (let depth = 0; node && depth < 8; depth++, node = node.parentElement) {
      const workIds = new Set(
        [...node.querySelectorAll('a[href*="/artworks/"]')]
          .map(anchor => model.extractWorkId(anchor.href || anchor.getAttribute('href')))
          .filter(Boolean)
      );
      if (workIds.size === 1 && workIds.has(workId)) {
        candidate = node;
        if (bookmarkControlIn(node)) break;
      } else {
        break;
      }
    }
    return candidate;
  }

  function friendlyError(fetchError) {
    if (fetchError?.message === 'NOT_FOUND') return t('该作品已不可用', 'This artwork is unavailable');
    if (fetchError?.message === 'FORBIDDEN') return t('请登录 Pixiv 后查看该作品', 'Log in to Pixiv to view this artwork');
    if (fetchError?.message === 'RATE_LIMITED') return t('请求过于频繁，请稍后重试', 'Too many requests. Try again later.');
    return t('无法加载该作品', 'Could not load this artwork');
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  window.PixivPlusWorkbench = {
    isActive: () => workspaceVisible && isWorkbenchRoute(),
    show: showWorkbench,
    rescan: scheduleScan
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
