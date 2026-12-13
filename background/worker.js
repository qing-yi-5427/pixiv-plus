// PixivPlus - Background Service Worker
// Streams images to the content script for saving via the File System Access API.
// Referer is injected by declarativeNetRequest rules

const estimates = new Map();
importScripts('../lib/settings.js');
let settingsWrites = Promise.resolve();
// Coalesce bursts independently per key. A read always follows the previous
// committed write for that key, including when several tabs finish together.
const pendingWrites = new Map();
function updateLocalState(key, delta) {
  let queue = pendingWrites.get(key);
  if (!queue) {
    queue = [];
    pendingWrites.set(key, queue);
    Promise.resolve().then(() => flushState(key, queue));
  }
  return new Promise((resolve, reject) => queue.push({ delta, resolve, reject }));
}

async function flushState(key, queue) {
  while (queue.length) {
    let batch;
    try {
      const saved = await new Promise((resolve, reject) => chrome.storage.local.get({ [key]: [] }, result => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve(Array.isArray(result?.[key]) ? result[key] : []);
      }));
      batch = queue.splice(0);
      let value;
      if (key !== 'pp_download_history') {
        const seen = new Set(saved.map(String));
        const initialSize = seen.size;
        for (const item of batch) seen.add(item.delta);
        if (seen.size !== initialSize) value = [...seen];
      } else {
        const latest = new Map();
        for (const { delta } of batch) {
          latest.delete(delta.id);
          latest.set(delta.id, delta);
        }
        value = [...latest.values()].reverse().concat(saved.filter(old => old && !latest.has(old.id))).slice(0, 100);
      }
      if (value) {
        await new Promise((resolve, reject) => chrome.storage.local.set({ [key]: value }, () => {
          const error = chrome.runtime.lastError;
          if (error) reject(new Error(error.message));
          else resolve();
        }));
      }
      for (const item of batch) item.resolve();
    } catch (error) {
      for (const item of batch || queue.splice(0)) item.reject(error);
    }
  }
  pendingWrites.delete(key);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'markWorkSeen') {
    if (!/^\d+$/.test(String(msg.workId))) { sendResponse({ error: 'Invalid artwork ID' }); return; }
    updateLocalState(PixivPlusSettings.seenKey(msg.workId), String(msg.workId))
      .then(() => sendResponse({ ok: true }), error => sendResponse({ error: error.message }));
    return true;
  }
  if (msg.type === 'addDownloadHistory') {
    const item = msg.item;
    if (!item || typeof item.id !== 'string' || typeof item.filename !== 'string'
      || !['complete', 'interrupted', 'cancelled'].includes(item.state)) {
      sendResponse({ error: 'Invalid history entry' }); return;
    }
    const entry = { id: item.id, filename: item.filename, state: item.state, timestamp: Date.now() };
    for (const key of ['thumbUrl', 'title', 'artist', 'workId', 'error']) entry[key] = String(item[key] || '').slice(0, 2048);
    entry.pageIndex = Number.isInteger(item.pageIndex) ? item.pageIndex : 0;
    updateLocalState('pp_download_history', entry)
      .then(() => sendResponse({ ok: true }), error => sendResponse({ error: error.message }));
    return true;
  }
  if (msg.type === 'getSettings') {
    chrome.storage.local.get(PixivPlusSettings.defaults, (settings) => {
      const error = chrome.runtime.lastError;
      sendResponse(error ? { error: error.message } : PixivPlusSettings.normalize(settings));
    });
    return true;
  }

  if (msg.type === 'saveSettings') {
    try {
      const toSave = PixivPlusSettings.validatePatch(msg);
      settingsWrites = settingsWrites.then(() => new Promise(resolve => {
        chrome.storage.local.set(toSave, () => {
          const error = chrome.runtime.lastError;
          try { sendResponse(error ? { error: error.message } : { ok: true }); }
          finally { resolve(); }
        });
      })).catch(error => sendResponse({ error: error.message }));
    } catch (error) { sendResponse({ error: `Invalid setting: ${error.message}` }); }
    return true;
  }

  if (msg.type === 'openSettings') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
  }

  if (msg.type === 'cancelEstimate') {
    estimates.get(msg.requestId)?.abort();
    sendResponse({ ok: true });
    return;
  }
  if (msg.type === 'estimateSizes') {
    const controller = new AbortController();
    if (msg.requestId) estimates.set(msg.requestId, controller);
    estimateSizes(msg.urls || [], controller.signal).then(sizes => sendResponse({ sizes })).catch(err => {
      sendResponse({ error: err.message, sizes: [] });
    }).finally(() => { if (msg.requestId) estimates.delete(msg.requestId); });
    return true;
  }

});

async function estimateSizes(urls, signal) {
  if (!Array.isArray(urls) || urls.length > 1000) throw new Error('Invalid media URL list');
  const result = new Array(urls.length).fill(0);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(4, urls.length) }, async () => {
    while (!signal.aborted && nextIndex < urls.length) {
      const index = nextIndex++;
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      const timeout = setTimeout(abort, 10000);
      try {
        assertAllowedMediaUrl(urls[index]);
        const resp = await fetch(urls[index], { method: 'HEAD', signal: controller.signal, redirect: 'error' });
        const size = Number(resp.headers.get('content-length'));
        if (resp.ok && Number.isSafeInteger(size) && size > 0) result[index] = size;
      } catch {} finally { clearTimeout(timeout); signal.removeEventListener('abort', abort); }
    }
  });
  await Promise.all(workers);
  return result;
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'pixivplus-image-stream') return;

  // A transfer and its acknowledgement belong to one port, never another tab.
  const controller = new AbortController();
  let requestId, acknowledge;
  port.onDisconnect.addListener(() => {
    controller.abort();
    acknowledge?.();
  });
  port.onMessage.addListener(msg => {
    if (msg.type === 'ack' && requestId && requestId === msg.requestId) {
      acknowledge?.(msg.received);
      return;
    }
    if (msg.type !== 'start' || requestId || !msg.requestId) return;
    requestId = msg.requestId;
    const drain = msg.flowControl ? received => new Promise(resolve => {
      if (controller.signal.aborted) return resolve();
      acknowledge = count => {
        if (count !== received && !controller.signal.aborted) return;
        acknowledge = null;
        resolve();
      };
    }) : null;
    streamImage(msg.url, port, controller.signal, drain).catch(error => {
      if (!controller.signal.aborted) {
        safePost(port, { type: 'error', requestId, error: error.message });
        controller.abort();
      }
    });
  });
});

async function streamImage(url, port, signal, drain) {
  assertAllowedMediaUrl(url);
  const resp = await fetch(url, { signal, redirect: 'error' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

  if (resp.status === 206) throw new Error('Incomplete original image');
  const contentType = (resp.headers.get('content-type') || guessContentType(url)).split(';')[0].trim().toLowerCase();
  const archive = guessContentType(url) === 'application/zip';
  const isMedia = archive ? /^application\/(?:zip|x-zip-compressed)$/.test(contentType) : /^image\/(?!svg)/.test(contentType);
  if (!isMedia && contentType !== 'application/octet-stream') {
    throw new Error('Unexpected original image content type');
  }
  const encoding = resp.headers.get('content-encoding');
  const length = Number(resp.headers.get('content-length'));
  // Fetch exposes decoded bytes, while compressed Content-Length is the wire size.
  const contentLength = (!encoding || encoding.toLowerCase() === 'identity') && Number.isSafeInteger(length) && length > 0 ? length : 0;
  if (!resp.body) throw new Error('Empty original image');
  const reader = resp.body.getReader();
  const prefix = new Uint8Array(64);
  let inspected = false;
  let received = 0, outstanding = 0;
  let lastTime = Date.now();
  let lastBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // Bound JSON messages and in-flight bytes, even if the response stream
      // emits an unusually large buffer or the tab is slow to decode it.
      for (let offset = 0; offset < value.length; offset += 256 * 1024) {
        if (signal.aborted) return;
        const bytes = value.subarray(offset, offset + 256 * 1024);
        if (!inspected) {
          // A CDN error document can arrive with status 200 and a media MIME
          // type. Look across chunk boundaries, including a leading UTF-8 BOM.
          prefix.set(bytes.subarray(0, prefix.length - received), received);
          const length = Math.min(prefix.length, received + bytes.length);
          if (archive && length >= 4) {
            if (prefix[0] !== 80 || prefix[1] !== 75 || prefix[2] !== 3 || prefix[3] !== 4) {
              throw new Error('Unexpected original image content type');
            }
            inspected = true;
          } else if (!archive && length >= 3) {
            const start = prefix[0] === 239 && prefix[1] === 187 && prefix[2] === 191 ? 3 : 0;
            const header = String.fromCharCode(...prefix.subarray(start, length)).trimStart();
            if ('<[{'.includes(header[0])) throw new Error('Unexpected original image content type');
            inspected = header.length > 0 || length === prefix.length;
          }
        }
        received += bytes.length;
        if (contentLength && received > contentLength) throw new Error('Incomplete original image');
        outstanding += bytes.length;
        const ack = Boolean(drain && outstanding >= 4 * 1024 * 1024);
        port.postMessage({ type: 'chunk', data: bytesToBase64(bytes), ack });
        if (ack) {
          await drain(received);
          outstanding = 0;
          if (signal.aborted) return;
        }
      }

      const now = Date.now();
      if (now - lastTime > 300) {
        const elapsed = (now - lastTime) / 1000;
        const speed = elapsed > 0 ? (received - lastBytes) / elapsed : 0;
        safePost(port, {
          type: 'progress',
          received,
          total: contentLength,
          speed: formatSpeed(speed)
        });
        lastTime = now;
        lastBytes = received;
      }
    }

    if (!inspected || (contentLength && received !== contentLength)) throw new Error('Incomplete original image');

    safePost(port, {
      type: 'done',
      received,
      total: contentLength,
      contentType
    });
  } finally { reader.releaseLock(); }
}

function assertAllowedMediaUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Invalid media URL');
  }
  if (url.protocol !== 'https:' || url.host !== 'i.pximg.net' || url.username || url.password) {
    throw new Error('Blocked non-Pixiv media URL');
  }
}

function safePost(port, message) {
  try {
    port.postMessage(message);
  } catch {
    // The content script disconnected; onDisconnect aborts the fetch.
  }
}

function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  const blockSize = 0x8000;
  for (let i = 0; i < bytes.length; i += blockSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + blockSize));
  }
  return btoa(binary);
}

function guessContentType(url) {
  const ext = new URL(url).pathname.split('.').pop().toLowerCase();
  if (ext === 'zip') return 'application/zip';
  if (['png', 'gif', 'webp', 'avif'].includes(ext)) return 'image/' + ext;
  return 'image/jpeg';
}

function formatSpeed(bytesPerSec) {
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}
