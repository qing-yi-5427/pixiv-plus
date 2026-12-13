// PixivPlus - Pixiv API Wrapper
// Fetches work info via /ajax/illust/{id}, handles caching and rate limiting

(() => {
  'use strict';

  const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
  const WORK_CACHE_LIMIT = 200;
  const MIN_REQUEST_INTERVAL = 500; // 500ms between API calls
  const RETRY_DELAY = 60 * 1000; // 60s on 429

  const cache = new Map();
  let nextRequestTime = 0;
  let requestGate = Promise.resolve();
  const requestQueue = [];
  let activeRequests = 0;

  function pruneCaches() {
    const now = Date.now();
    for (const [key, entry] of cache) {
      if (now - entry.timestamp >= CACHE_TTL) cache.delete(key);
    }
    while (cache.size > WORK_CACHE_LIMIT) cache.delete(cache.keys().next().value);
  }

  function readCache(key) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp >= CACHE_TTL) {
      cache.delete(key);
      return null;
    }
    // Map order tracks recency; reads do not extend metadata freshness.
    cache.delete(key);
    cache.set(key, entry);
    return entry.data;
  }

  function writeCache(key, data) {
    cache.delete(key);
    cache.set(key, { data, timestamp: Date.now() });
    if (cache.size > WORK_CACHE_LIMIT) pruneCaches();
  }

  // Also reclaim stale entries on idle, long-lived tabs, not just on cache reads.
  setInterval(pruneCaches, 60 * 1000);

  function checkAbort(signal) {
    if (signal?.aborted) throw signal.reason || new DOMException('Cancelled', 'AbortError');
  }

  function waitForRequest(ms, signal) {
    checkAbort(signal);
    return new Promise((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        reject(signal.reason || new DOMException('Cancelled', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  function enqueueRequest(task, { signal, priority } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      const entry = { task, resolve, reject, signal, priority, abort: null };
      entry.abort = () => {
        const index = requestQueue.indexOf(entry);
        if (index >= 0) { requestQueue.splice(index, 1); reject(signal.reason); }
        signal.removeEventListener('abort', entry.abort);
      };
      signal?.addEventListener('abort', entry.abort, { once: true });
      requestQueue.push(entry);
      Promise.resolve().then(pumpRequests);
    });
  }

  function pumpRequests() {
    // Keep background work serial. One extra foreground request can make
    // progress even while an earlier response body is stalled.
    while (requestQueue.length && activeRequests < 2) {
      const first = requestQueue.findIndex(item => item.priority === 'foreground');
      if (activeRequests && first < 0) return;
      const entry = first > 0 ? requestQueue.splice(first, 1)[0] : requestQueue.shift();
      entry.signal?.removeEventListener('abort', entry.abort);
      activeRequests++;
      Promise.resolve().then(() => {
        checkAbort(entry.signal);
        return entry.task();
      }).then(entry.resolve, entry.reject).finally(() => {
        activeRequests--;
        pumpRequests();
      });
    }
  }

  async function timedFetch(url, options = {}) {
    const controller = new AbortController();
    const abort = () => controller.abort(options.signal.reason);
    checkAbort(options.signal);
    options.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), 30000);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      // Read the body while the timeout/cancellation signal is still active.
      let json;
      try { json = await response.json(); }
      catch (error) { checkAbort(controller.signal); if (response.ok) throw error; json = {}; }
      checkAbort(controller.signal);
      return { status: response.status, ok: response.ok, json };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
    }
  }

  function waitForSlot(signal) {
    // Serialize starts, including second-page requests and retries. A 429
    // during a pending wait extends the cooldown for both lanes.
    const slot = requestGate.then(async () => {
      checkAbort(signal);
      let deadline;
      do {
        deadline = nextRequestTime;
        const wait = deadline - Date.now();
        if (wait > 0) await waitForRequest(wait, signal);
        checkAbort(signal);
      } while (nextRequestTime > deadline);
      nextRequestTime = Date.now() + MIN_REQUEST_INTERVAL;
    });
    requestGate = slot.catch(() => {});
    return slot;
  }

  async function fetchWithRateLimit(url, signal) {
    for (let attempt = 0; ; attempt++) {
      await waitForSlot(signal);
      checkAbort(signal);
      const resp = await timedFetch(url, { credentials: 'include', signal });
      if (resp.status === 429) {
        nextRequestTime = Date.now() + RETRY_DELAY;
        if (attempt) throw new Error('RATE_LIMITED');
        continue;
      }
      if (resp.status === 404) throw new Error('NOT_FOUND');
      if (resp.status === 403 || resp.status === 401) throw new Error('FORBIDDEN');
      if (!resp.ok) throw new Error(`HTTP_${resp.status}`);
      return resp.json;
    }
  }

  const inFlight = new Map();

  // Each view, preload or batch can leave independently. Only the last consumer
  // cancels a shared metadata request, including its place in the rate limiter.
  async function getWorkInfo(workId, { signal, priority, onPreview, fresh = false, bookmarkOnly = false } = {}) {
    workId = String(workId);
    checkAbort(signal);
    if (bookmarkOnly) return enqueueRequest(async () => {
      const data = await fetchDetails(workId, signal);
      const fields = { isBookmarked: data.isBookmarked, bookmarkId: data.bookmarkId };
      const cached = cache.get(workId);
      if (cached) Object.assign(cached.data, fields);
      return fields;
    }, { signal, priority });
    if (fresh) cache.delete(workId);
    const cached = readCache(workId);
    if (cached) return cached;

    let request = inFlight.get(workId);
    if (!request || fresh) {
      const controller = new AbortController();
      request = { controller, consumers: 0, previews: new Set() };
      inFlight.set(workId, request);
      request.promise = enqueueRequest(() => fetchDetails(workId, controller.signal, true), {
        signal: controller.signal, priority
      }).finally(() => {
        if (inFlight.get(workId) === request) inFlight.delete(workId);
      });
    } else if (priority === 'foreground') {
      const entry = requestQueue.find(item => item.signal === request.controller.signal);
      if (entry) {
        entry.priority = priority;
        Promise.resolve().then(pumpRequests);
      }
    }
    request.consumers++;
    return new Promise((resolve, reject) => {
      const abort = () => {
        request.previews.delete(onPreview);
        if (--request.consumers === 0) {
          if (inFlight.get(workId) === request) inFlight.delete(workId);
          request.controller.abort();
        }
        reject(signal.reason || new DOMException('Cancelled', 'AbortError'));
      };
      signal?.addEventListener('abort', abort, { once: true });
      request.promise.then(resolve, reject).finally(() => signal?.removeEventListener('abort', abort));
      if (onPreview) {
        if (request.preview) { try { onPreview(request.preview); } catch {} }
        else request.previews.add(onPreview);
      }
    });
  }

  function dimensions(page) {
    const w = Number(page?.width), h = Number(page?.height);
    return Number.isSafeInteger(w) && w > 0 && Number.isSafeInteger(h) && h > 0 ? w + '×' + h : '';
  }

  async function fetchDetails(workId, signal, includePages = false) {
    const json = await fetchWithRateLimit('/ajax/illust/' + workId, signal);
    checkAbort(signal);
    const body = json?.body;
    if (json?.error || !body || typeof body !== 'object' || Array.isArray(body)) throw new Error('INVALID_RESPONSE');
    const bookmark = {
      isBookmarked: Boolean(body.bookmarkData),
      bookmarkId: body.bookmarkData?.id ? String(body.bookmarkData.id) : ''
    };
    if (!includePages) return bookmark;
    const data = {
      id: String(body.id || workId), title: String(body.title || 'Untitled'),
      artist: String(body.userName || 'Unknown'), userId: String(body.userId || ''),
      pageCount: Math.max(1, Number.parseInt(body.pageCount, 10) || 1),
      isUgoira: Number(body.illustType) === 2, ...bookmark,
      tags: Array.isArray(body.tags?.tags) ? body.tags.tags.map(t => t?.tag).filter(tag => typeof tag === 'string' && tag) : [],
      urls: {
        original: body.metaSinglePage?.originalImageUrl || body.urls?.original || '',
        regular: body.urls?.regular || '', small: body.urls?.small || ''
      }
    };
    if (data.pageCount > 1 || !data.urls.original) {
      // A multi-page listing occupies a second rate-limited request. The
      // first regular image can be displayed while authoritative URLs arrive.
      const request = inFlight.get(workId);
      if (data.urls.regular && request?.controller.signal === signal) {
        request.preview = data.urls.regular;
        for (const show of request.previews) { try { show(request.preview); } catch {} }
        request.previews.clear();
      }
      const pages = await fetchWithRateLimit('/ajax/illust/' + workId + '/pages', signal);
      checkAbort(signal);
      if (pages?.error || !Array.isArray(pages?.body)) throw new Error('INVALID_RESPONSE');
      // Keep empty slots: removing page 2 silently renames page 3 to _p1.
      data.pageUrls = pages.body.map(page => ({
        original: page?.urls?.original || '', regular: page?.urls?.regular || '', size: dimensions(page)
      }));
      data.pageCount = data.pageUrls.length;
    } else {
      data.pageUrls = [{ original: data.urls.original, regular: data.urls.regular, size: dimensions(body) }];
    }
    if (!data.pageUrls.some(page => page.original || page.regular)) throw new Error('NO_IMAGE_URL');
    if (inFlight.get(workId)?.controller.signal === signal) writeCache(workId, data);
    return data;
  }

  const settings = globalThis.PixivPlusSettings;
  let filenameTemplate = settings.defaults.filenameTemplate;
  let templateChanged = false;
  chrome.storage.local.get({ filenameTemplate }, saved => {
    if (!templateChanged) filenameTemplate = settings.normalize(saved).filenameTemplate;
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.filenameTemplate) {
      templateChanged = true;
      filenameTemplate = settings.normalize({ filenameTemplate: changes.filenameTemplate.newValue }).filenameTemplate;
    }
  });

  function generateFilename(work, pageIndex, template = filenameTemplate) {
    return settings.generateFilename(work, pageIndex, template);
  }

  async function getUgoiraMeta(workId, { signal } = {}) {
    return enqueueRequest(async () => {
      const json = await fetchWithRateLimit(`/ajax/illust/${workId}/ugoira_meta`, signal);
      checkAbort(signal);
      if (json?.error || !Array.isArray(json?.body?.frames) || !json.body.frames.length ||
          json.body.frames.some(frame => !frame?.file || !Number.isFinite(frame.delay) || frame.delay < 0)) {
        throw new Error('UGOIRA_META_UNAVAILABLE');
      }
      return {
        zipUrl: json.body.originalSrc || json.body.src || '',
        mimeType: json.body.mime_type || 'application/zip',
        frames: json.body.frames
      };
    }, { signal });
  }

  function tokenFromJson(raw) {
    if (!raw) return '';
    try {
      const data = JSON.parse(raw);
      const queue = [data];
      for (let index = 0; index < queue.length && index < 1000; index++) {
        const value = queue[index];
        if (!value || typeof value !== 'object') continue;
        if (typeof value.token === 'string' && value.token.length > 8) return value.token;
        for (const child of Object.values(value)) {
          if (child && typeof child === 'object') queue.push(child);
        }
      }
    } catch {}
    return '';
  }

  function getCsrfToken() {
    const globalData = document.querySelector('#meta-global-data, meta[name="global-data"]');
    const globalToken = tokenFromJson(globalData?.getAttribute('content'));
    if (globalToken) return globalToken;

    const csrfMeta = document.querySelector('meta[name="csrf-token"]');
    if (csrfMeta?.content) return csrfMeta.content;

    for (const script of document.querySelectorAll(
      '#__NEXT_DATA__, #meta-preload-data, script[type="application/json"]'
    )) {
      const token = tokenFromJson(script.getAttribute?.('content') || script.textContent);
      if (token) return token;
    }

    const match = document.cookie.match(/(?:^|;\s*)token=([^;]*)/);
    try { return match ? decodeURIComponent(match[1]) : ''; } catch { return ''; }
  }

  async function postPixivMutation(url, payload, errorCode) {
    const token = getCsrfToken();
    if (!token) throw new Error('CSRF_TOKEN_MISSING');
    const resp = await timedFetch(url, {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json; charset=utf-8',
        'x-csrf-token': token,
        'x-requested-with': 'XMLHttpRequest'
      },
      body: JSON.stringify(payload),
      credentials: 'include'
    });
    const { json } = resp;
    if (!resp.ok) throw new Error(`${errorCode}_HTTP_${resp.status}`);
    if (!json || json.error !== false) throw new Error(`${errorCode}_${json?.message || 'REJECTED'}`);
    return json;
  }

  async function bookmarkWork(workId) {
    const json = await postPixivMutation('/ajax/illusts/bookmarks/add', {
      illust_id: String(workId),
      restrict: 0,
      comment: '',
      tags: []
    }, 'BOOKMARK_FAILED');
    const bookmarkId = json.body?.last_bookmark_id || json.body?.bookmark_id || '';
    const cached = cache.get(String(workId));
    if (cached) {
      cached.data.isBookmarked = true;
      cached.data.bookmarkId = bookmarkId ? String(bookmarkId) : cached.data.bookmarkId;
    }
    return { bookmarkId: bookmarkId ? String(bookmarkId) : '' };
  }

  async function unbookmarkWork(workId, bookmarkId) {
    if (!bookmarkId) throw new Error('BOOKMARK_ID_REQUIRED');
    await postPixivMutation('/ajax/illusts/bookmarks/delete', {
      bookmark_id: String(bookmarkId)
    }, 'UNBOOKMARK_FAILED');
    const cached = cache.get(String(workId));
    if (cached) {
      cached.data.isBookmarked = false;
      cached.data.bookmarkId = '';
    }
  }

  window.PixivPlusAPI = {
    pruneCaches,
    getWorkInfo,
    getUgoiraMeta,
    generateFilename,
    bookmarkWork,
    unbookmarkWork
  };
})();
