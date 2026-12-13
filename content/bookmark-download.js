// PixivPlus - Download Module
// Handles image downloading: background fetches, content script writes to file system

(() => {
  'use strict';

  let dirHandle = null;
  let dirHandleLoad = null;
  let directoryRevision = 0;
  let picker = null;
  const pendingDownloads = new Map(); // FIFO order and constant-time cancellation by job ID
  const activeDownloads = new Map(); // job id -> job
  const reservations = new Map(); // job id -> directory and reserved names
  const ownersByName = new Map();
  const sequences = new WeakMap(); // directory -> live rename sequences
  let allocationQueue = Promise.resolve();
  let downloadEpoch = 0;
  const producers = new Set();
  const failedDownloads = new Map(); // job id -> job
  const retryingDownloads = new Set();
  let maxConcurrentDownloads = 3;
  let duplicatePolicy = 'skip';
  let multiDownloadDefault = 'ask';
  let queuePaused = false;
  let runningDownloads = 0;

  const contract = globalThis.PixivPlusSettings;
  const changed = new Set();
  const downloadKeys = ['downloadConcurrency', 'duplicatePolicy', 'multiDownloadDefault'];
  function applySetting(key, value) {
    const normalized = contract.normalize({ [key]: value })[key];
    if (key === 'downloadConcurrency') {
      maxConcurrentDownloads = normalized;
      pumpDownloadQueue();
    } else if (key === 'duplicatePolicy') duplicatePolicy = normalized;
    else multiDownloadDefault = normalized;
  }
  // A cold first click must honor the saved duplicate policy and page mode.
  const ready = new Promise(resolve => chrome.storage.local.get(downloadKeys, settings => {
    if (!chrome.runtime.lastError) {
      for (const key of downloadKeys) if (!changed.has(key)) applySetting(key, settings?.[key]);
    }
    resolve();
  }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area && area !== 'local') return;
    if (changes.downloadDirectoryResetAt || changes.downloadDirectoryChangedAt) {
      invalidateDirectory();
      if (changes.downloadDirectoryChangedAt) refreshDirectory();
    }
    for (const key of downloadKeys) {
      if (changes[key]) { changed.add(key); applySetting(key, changes[key].newValue); }
    }
  });

  async function saveDirHandle(handle) { await window.PixivPlusDirectory.access(handle); }
  async function loadDirHandle() { return window.PixivPlusDirectory.access(); }

  function invalidateDirectory() {
    directoryRevision++;
    dirHandle = null;
    dirHandleLoad = null;
    window.PixivPlusDownloadPanel?.setFolderName('not selected');
  }

  function refreshDirectory() {
    const revision = ++directoryRevision;
    dirHandleLoad = loadDirHandle().catch(() => null).then(handle => {
      if (revision !== directoryRevision) return null;
      dirHandle = handle;
      window.PixivPlusDownloadPanel?.setFolderName(handle?.name || 'not selected');
      return handle;
    });
    return dirHandleLoad;
  }

  // Start reading the saved handle as soon as the download module loads.
  refreshDirectory();

  async function getDirHandle(userGesture) {
    if (picker) return picker;
    const loading = dirHandleLoad || refreshDirectory();
    await loading;
    if (dirHandleLoad !== loading) throw new Error('Download folder changed; please retry');
    const handle = dirHandle;
    if (handle) {
      const mode = { mode: 'readwrite' };
      const permission = await handle.queryPermission(mode);
      if (dirHandle !== handle) throw new Error('Download folder changed; please retry');
      if (permission === 'granted') return handle;
      if (userGesture && permission === 'prompt') {
        const granted = await handle.requestPermission(mode);
        if (dirHandle !== handle) throw new Error('Download folder changed; please retry');
        return granted === 'granted' ? handle : null;
      }
    }
    return userGesture ? chooseDirectory(false) : null;
  }

  function chooseDirectory(announce = true) {
    if (picker) return picker;
    picker = (async () => {
      try {
        if (!window.showDirectoryPicker) throw new Error('Folder selection unavailable');
        const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
        await saveDirHandle(handle);
        // Only publish a new destination after the transaction commits.
        directoryRevision++;
        dirHandle = handle;
        dirHandleLoad = Promise.resolve(handle);
        await window.PixivPlusDirectory.notify('downloadDirectoryChangedAt');
        window.PixivPlusDownloadPanel?.setFolderName(handle.name);
        if (announce) window.PixivPlusDownloadPanel?.showToast('Download folder: ' + handle.name, 'success');
        return handle;
      } catch (error) {
        if (error.name !== 'AbortError') {
          window.PixivPlusDownloadPanel?.showToast('Could not select folder: ' + error.message, 'error');
        }
        return null;
      }
    })().finally(() => { picker = null; });
    return picker;
  }

  // --- Tag injection into image metadata ---

  // Read only the header. Blob slices share the immutable image data even when
  // several downloads are being tagged at once. Never trust a MIME type alone.
  async function injectTags(blob, tags) {
    if (!tags?.length || blob.size < 4) return blob;
    const head = window.PixivPlusOriginalCache?.header?.(blob) || new Uint8Array(await blob.slice(0, 33).arrayBuffer());
    const png = head.length === 33 && [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82]
      .every((value, i) => head[i] === value);
    const jpeg = head[0] === 255 && head[1] === 216 && head[2] === 255;
    if (!jpeg && !png) return blob;
    const xmp = buildXMP(tags);
    if (!xmp) return blob;
    let offset = 33;
    let segment;
    if (png) {
      const data = new TextEncoder().encode('XML:com.adobe.xmp\0\0\0\0\0' + xmp);
      segment = new Uint8Array(12 + data.length);
      const view = new DataView(segment.buffer);
      view.setUint32(0, data.length);
      view.setUint32(4, 0x69545874); // iTXt
      segment.set(data, 8);
      view.setUint32(8 + data.length, crc32(segment.subarray(4, -4)));
    } else {
      // Keep a leading JFIF or Exif segment first for older decoders.
      offset = 2;
      if (head[3] === 0xe0 || head[3] === 0xe1) {
        const size = (head[4] << 8) | head[5];
        if (size < 2 || size + 6 > blob.size) return blob;
        offset = 4 + size;
      }
      const data = new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0' + xmp);
      if (data.length + 2 > 0xffff) throw new Error('Too many tags for JPEG metadata');
      segment = new Uint8Array(4 + data.length);
      segment.set([255, 225, (data.length + 2) >> 8, (data.length + 2) & 255]);
      segment.set(data, 4);
    }
    return new Blob([blob.slice(0, offset), segment, blob.slice(offset)], { type: png ? 'image/png' : 'image/jpeg' });
  }

  let crcTable;
  function crc32(data) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        crcTable[i] = c;
      }
    }
    let crc = 0xffffffff;
    for (const byte of data) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function buildXMP(tags) {
    const items = tags.map(tag => String(tag).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, ''))
      .filter(Boolean).map(tag => `<rdf:li>${tag.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</rdf:li>`).join('');
    if (!items) return '';
    return '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"' +
      ' xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description rdf:about=""><dc:subject><rdf:Bag>' +
      items + '</rdf:Bag></dc:subject></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
  }

  // --- Download logic ---

  function checkCancelled(signal, epoch = downloadEpoch) {
    if (signal?.aborted || epoch !== downloadEpoch) throw new DOMException('Cancelled', 'AbortError');
  }

  async function produce(task) {
    const controller = new AbortController();
    const epoch = downloadEpoch;
    producers.add(controller);
    const panel = window.PixivPlusDownloadPanel;
    panel?.preparing?.(1);
    try { return await task(controller.signal, epoch); }
    catch (error) {
      if (error.name !== 'AbortError') window.PixivPlusDownloadPanel?.showToast(error.message, 'error');
      return false;
    } finally {
      producers.delete(controller);
      panel?.preparing?.(-1);
    }
  }

  async function fileExists(handle, name) {
    try { await handle.getFileHandle(name); return true; }
    catch (error) { if (error.name === 'NotFoundError') return false; if (error.name === 'TypeMismatchError') return true; throw error; }
  }

  function releaseNames(id, saved = false) {
    const entry = reservations.get(id);
    if (!entry) return;
    for (const name of entry.names) {
      const owners = ownersByName.get(name);
      owners.delete(id);
      if (!owners.size) ownersByName.delete(name);
    }
    reservations.delete(id);
    if (entry.sequence) {
      const {sequence, number} = entry;
      if (!saved) sequence.next = Math.min(number, sequence.next);
      if (!--sequence.users) sequences.get(entry.handle).delete(entry.filename);
    }
  }

  async function namesReserved(handle, names, owner) {
    for (const name of names) {
      const owners = ownersByName.get(name);
      if (!owners) continue;
      for (const id of owners) {
        const other = reservations.get(id)?.handle;
        if (other && id !== owner && (other === handle || await handle.isSameEntry(other))) return true;
      }
    }
    return false;
  }

  function reserveNames(handle, filename, companion, policy, id, signal, epoch, resume = false) {
    const result = allocationQueue.then(async () => {
      const dot = filename.lastIndexOf('.');
      const base = dot > 0 ? filename.slice(0, dot) : filename;
      const extension = dot > 0 ? filename.slice(dot) : '';
      // Remember a suffix only while this folder has matching live jobs.
      // A commit still checks its own reserved name against the filesystem
      // under the cross-tab lock. Never skip the check based on a hint.
      const previous = reservations.get(id);
      let sequence;
      if (policy === 'rename' && !resume) {
        if (!sequences.has(handle)) sequences.set(handle, new Map());
        sequence = sequences.get(handle).get(filename) || { users:0, next:1 };
      }
      const start = previous?.number || sequence?.next || 1;
      for (let number = start; number <= 10000; number++) {
        checkCancelled(signal, epoch);
        const stem = number === 1 ? base : base + ' (' + number + ')';
        const main = stem + extension;
        const sidecar = companion ? { ...companion, filename: stem + '.frames.json' } : null;
        const names = [main, ...(sidecar ? [sidecar.filename] : [])];
        const busy = await namesReserved(handle, names, id);
        const exists = !busy && policy !== 'overwrite' && !resume &&
          (await Promise.all(names.map(name => fileExists(handle, name)))).some(Boolean);
        checkCancelled(signal, epoch);
        if (busy || exists) {
          if (!sequence) return null;
          if (previous?.number === number) number = Math.max(number, sequence.next - 1);
          continue;
        }
        if (previous?.number === number) return { filename: main, companion: sidecar };
        releaseNames(id, true);
        if (sequence) {
          sequences.get(handle).set(filename, sequence);
          sequence.users++;
          if (sequence.next >= start) sequence.next = number + 1;
        }
        reservations.set(id, { handle, names, filename, number, sequence });
        for (const name of names) {
          if (!ownersByName.has(name)) ownersByName.set(name, new Set());
          ownersByName.get(name).add(id);
        }
        return { filename: main, companion: sidecar };
      }
      throw new Error('Could not allocate a unique filename');
    });
    allocationQueue = result.catch(() => {});
    return result;
  }

  async function downloadFile(url, filename, tags, meta, options = {}) {
    const epoch = options.epoch ?? downloadEpoch;
    const panel = window.PixivPlusDownloadPanel;
    const id = options.id || crypto.randomUUID();
    const controller = new AbortController();
    const policy = options.duplicatePolicy || duplicatePolicy;
    try {
      checkCancelled(options.signal, epoch);
      const handle = Object.hasOwn(options, 'dirHandle') ? options.dirHandle : await getDirHandle(options.promptForDir !== false);
      checkCancelled(options.signal, epoch);
      if (!handle) { panel?.showToast('Choose a download folder before downloading', 'warning'); return false; }
      const allocated = await reserveNames(handle, filename, options.companion, policy, id, options.signal, epoch, Boolean(options.resumeFiles?.length));
      checkCancelled(options.signal, epoch);
      if (!allocated) { panel?.showToast('File exists or is already queued: ' + filename, 'warning'); return false; }
      const job = {
        id, url, requestedFilename: filename, ...allocated, tags, meta: meta || {},
        dirHandle: handle, duplicatePolicy: policy, controller, epoch,
        completedFiles: options.resumeFiles || []
      };
      panel.updateDownload({
        id, filename: job.filename, state: 'queued', bytesReceived: 0, totalBytes: 0,
        speed: 'Queued', url, ...job.meta
      });
      pendingDownloads.set(job.id, job);
      pumpDownloadQueue();
      return true;
    } catch (error) {
      releaseNames(id);
      if (error.name !== 'AbortError') panel?.showToast(error.message, 'error');
      return false;
    }
  }

  function pumpDownloadQueue() {
    if (queuePaused) return;
    while (runningDownloads < maxConcurrentDownloads && pendingDownloads.size) {
      const job = pendingDownloads.values().next().value;
      pendingDownloads.delete(job.id);
      runningDownloads++;
      activeDownloads.set(job.id, job);
      runDownload(job).finally(() => {
        activeDownloads.delete(job.id);
        releaseNames(job.id, job.saved);
        runningDownloads--;
        pumpDownloadQueue();
      });
    }
  }

  async function runDownload(job) {
    const { url, tags, meta, dirHandle: handle, controller } = job;
    const panel = window.PixivPlusDownloadPanel;
    const update = fields => panel.updateDownload({ id: job.id, filename: job.filename, ...fields });
    update({ state: 'in_progress', bytesReceived: 0, totalBytes: 0, speed: 'Connecting...', url, ...meta });
    try {
      let output = null;
      // A partial Ugoira retry only needs the timing file. Verify the existing
      // archive in writeFiles, even if the original has expired from memory.
      if (!job.completedFiles.some(file => file.name === job.filename)) {
        const blob = await fetchImageStream(url, controller.signal, progress => {
          update({ state: 'in_progress', bytesReceived: progress.received, totalBytes: progress.total, speed: progress.speed, url });
        });
        checkCancelled(controller.signal, job.epoch);
        output = blob;
        if (tags?.length) {
          const embedTags = await new Promise((resolve, reject) => chrome.storage.local.get({ embedTags: true }, settings => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve(settings.embedTags === true);
          }));
          checkCancelled(controller.signal, job.epoch);
          if (embedTags) output = await injectTags(blob, tags);
        }
      }
      checkCancelled(controller.signal, job.epoch);
      const commit = async () => {
        const allocated = await reserveNames(handle, job.completedFiles.length ? job.filename : job.requestedFilename,
          job.companion, job.duplicatePolicy, job.id, controller.signal, job.epoch, job.completedFiles.length > 0);
        if (!allocated) {
          if (job.duplicatePolicy !== 'skip' || job.completedFiles.length) throw new Error('File exists; nothing was overwritten');
          // Another tab saved this file while our transfer was in progress.
          panel.showToast('File exists or is already queued: ' + job.filename, 'warning');
          return false;
        }
        Object.assign(job, allocated);
        const files = [{ name: job.filename, blob: output }];
        if (job.companion) files.push({ name: job.companion.filename, blob: new Blob([job.companion.text], { type: 'application/json' }) });
        update({ state: 'in_progress', speed: 'Saving...' });
        await writeFiles(handle, files, job);
        return true;
      };
      const written = typeof navigator !== 'undefined' && navigator.locks
        ? await navigator.locks.request('pixivplus-file-commit', { signal: controller.signal }, commit)
        : await commit();
      job.saved = written;
      update({ state: written ? 'complete' : 'skipped' });
      failedDownloads.delete(job.id);
    } catch (error) {
      // Once close() starts, commit is not cancellable. Partial failures retain
      // fingerprints, allowing retry without overwriting changed files.
      if (!job.committing && (controller.signal.aborted || job.epoch !== downloadEpoch)) {
        update({ state: 'cancelled' });
      } else {
        failedDownloads.set(job.id, { ...job, controller: null, committing: false });
        const partial = job.completedFiles.length ? 'Partial save: ' + job.completedFiles.map(file => file.name).join(', ') + ' — ' : '';
        update({ state: 'interrupted', error: partial + error.message });
      }
    }
  }

  function fetchImageStream(url, signal, onProgress) {
    checkCancelled(signal);
    return window.PixivPlusOriginalCache.get(url, { signal, onProgress });
  }

  function downloadWork(workId, knownInfo, forceAll = false) {
    return produce(async (signal, epoch) => {
      const info = knownInfo || await window.PixivPlusAPI.getWorkInfo(workId, { signal, priority: 'foreground' });
      checkCancelled(signal, epoch);
      if (!forceAll && !info.isUgoira && info.pageCount > 1 && multiDownloadDefault === 'ask') {
        showMultiImageSelector(info);
        return true;
      }
      const handle = await getDirHandle(true);
      if (!handle) return false;
      checkCancelled(signal, epoch);
      return queueArtwork(info, handle, signal, epoch);
    });
  }

  function queueArtwork(info, handle, signal, epoch) {
    if (info.isUgoira) return downloadUgoiraWork(info, handle, signal, epoch);
    return queuePages(info, info.pageUrls.keys(), handle, signal, epoch);
  }

  async function queuePages(info, indices, handle, signal, epoch = downloadEpoch) {
    let missing = 0;
    for (const index of indices) {
      checkCancelled(signal, epoch);
      const url = info.pageUrls[index]?.original;
      if (!url) { missing++; continue; }
      await downloadFile(url, window.PixivPlusAPI.generateFilename(info, index), info.tags, {
        thumbUrl: info.pageUrls[index]?.regular || info.urls.small || info.urls.regular || '',
        title: info.title, artist: info.artist, workId: info.id, pageIndex: index
      }, { dirHandle: handle, signal, epoch });
    }
    if (missing) window.PixivPlusDownloadPanel.showToast('Unavailable originals: ' + missing, 'warning');
  }

  function downloadAllWork(info) {
    if (info) return downloadWork(info.id, info, true);
  }

  async function downloadWorks(workIds) {
    const ids = [...new Set((workIds || []).map(String).filter(id => /^\d+$/.test(id)))];
    if (!ids.length) return;
    return produce(async (signal, epoch) => {
      const handle = await getDirHandle(true);
      if (!handle) return false;
      for (const id of ids) {
        checkCancelled(signal, epoch);
        try {
          const info = await window.PixivPlusAPI.getWorkInfo(id, { signal });
          checkCancelled(signal, epoch);
          await queueArtwork(info, handle, signal, epoch);
        } catch (error) {
          checkCancelled(signal, epoch);
          window.PixivPlusDownloadPanel.showToast(error.message, 'error');
        }
      }
    });
  }

  async function downloadUgoiraWork(info, handle, signal, epoch) {
    const ugoira = await window.PixivPlusAPI.getUgoiraMeta(info.id, { signal });
    checkCancelled(signal, epoch);
    if (!ugoira.zipUrl) throw new Error('Ugoira ZIP unavailable');
    const base = window.PixivPlusAPI.generateFilename(info, 0).replace(/\.[^.]+$/, '');
    return downloadFile(ugoira.zipUrl, base + '.zip', [], {
      thumbUrl: info.urls.small || info.urls.regular || '', title: info.title,
      artist: info.artist, workId: info.id, pageIndex: 0
    }, { dirHandle: handle, signal, epoch,
      companion: { filename: base + '.frames.json', text: JSON.stringify({ illustId: info.id, frames: ugoira.frames }, null, 2) }
    });
  }

  async function writeFiles(handle, files, job) {
    const staged = [];
    try {
      for (const file of files) {
        checkCancelled(job.controller.signal, job.epoch);
        const completed = job.completedFiles.find(item => item.name === file.name);
        if (completed) {
          const actual = await (await handle.getFileHandle(file.name)).getFile();
          if (actual.size !== completed.size || actual.lastModified !== completed.lastModified) {
            throw new Error('Previously saved file changed; retry stopped: ' + file.name);
          }
          continue;
        }
        const exists = await fileExists(handle, file.name);
        if (exists && job.duplicatePolicy !== 'overwrite') throw new Error('File already exists: ' + file.name);
        checkCancelled(job.controller.signal, job.epoch);
        const fileHandle = await handle.getFileHandle(file.name, { create: true });
        const entry = { name: file.name, fileHandle, stream: null, created: !exists, closed: false };
        staged.push(entry);
        checkCancelled(job.controller.signal, job.epoch);
        entry.stream = await fileHandle.createWritable();
        entry.abort = () => { if (!job.committing) entry.stream.abort().catch(() => {}); };
        job.controller.signal.addEventListener('abort', entry.abort, { once: true });
        checkCancelled(job.controller.signal, job.epoch);
        await entry.stream.write(file.blob);
        checkCancelled(job.controller.signal, job.epoch);
      }
      checkCancelled(job.controller.signal, job.epoch);
      // All staging is cancellable. close() is the filesystem commit point;
      // do not promise cancellation after this point or abort half of a pair.
      job.committing = true;
      window.PixivPlusDownloadPanel.updateDownload({ id: job.id, filename: job.filename, state: 'in_progress', speed: 'Saving...', committing: true });
      for (const entry of staged) {
        await entry.stream.close();
        entry.closed = true;
        // Only a pair can require a partial retry. A successful single-file
        // close is final even when reading the file's attributes would fail.
        if (files.length === 1) continue;
        const saved = await entry.fileHandle.getFile();
        job.completedFiles.push({ name: entry.name, size: saved.size, lastModified: saved.lastModified });
      }
    } finally {
      for (const entry of staged) {
        if (entry.abort) job.controller.signal.removeEventListener('abort', entry.abort);
        if (entry.closed) continue;
        await entry.stream?.abort().catch(() => {});
        // Only remove an empty placeholder this job created, never an existing file.
        if (entry.created) {
          const file = await entry.fileHandle.getFile().catch(() => null);
          if (file?.size === 0) await handle.removeEntry(entry.name).catch(() => {});
        }
      }
    }
  }

  // --- Multi-image selector ---

  let selectorHost = null;
  let selectorClose = null;

  function showMultiImageSelector(info) {
    selectorClose?.();
    if (!selectorHost) createSelectorPanel();
    const shadow = selectorHost.shadowRoot;
    const grid = shadow.getElementById('pp-selector-grid');
    const title = shadow.getElementById('pp-selector-title');
    const container = shadow.getElementById('pp-selector-container');

    title.textContent = `${info.artist} - ${info.title} (${info.pageCount} ${window.PixivPlusUI.t('pages')})`;
    grid.innerHTML = '';
    const checkboxes = [];
    const sizes = info.pageUrls.map(page => window.PixivPlusOriginalCache?.sizeOf(page.original) || 0);
    const unknown = info.pageUrls.map((_, index) => index).filter(i => !sizes[i] && info.pageUrls[i].original);
    const submit = shadow.getElementById('pp-btn-download-selected');
    const requestId = crypto.randomUUID();
    let closed = false, estimating = false, submitting = false;
    let lastSelected = -1;

    const updateSummary = () => {
      const selected = checkboxes.filter(c => c.checked).map(c => Number.parseInt(c.dataset.index, 10));
      const bytes = selected.reduce((sum, index) => sum + (sizes[index] || 0), 0);
      const sizeLabel = bytes > 0 ? ` · ${selected.every(i => sizes[i]) ? '~' : '≥'}${formatBytes(bytes)}` : '';
      shadow.getElementById('pp-selector-summary').textContent = (window.PixivPlusUI?.t('Selected') || 'Selected') + ` ${selected.length}/${checkboxes.length}${sizeLabel}`;
      submit.disabled = submitting || selected.length === 0;
    };

    for (let i = 0; i < info.pageUrls.length; i++) {
      const pageUrl = info.pageUrls[i];
      const item = document.createElement('div');
      item.className = 'pp-selector-item';
      const img = document.createElement('img');
      img.className = 'pp-selector-thumb';
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      if (pageUrl.regular || pageUrl.original) img.src = pageUrl.regular || pageUrl.original;
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.className = 'pp-selector-check';
      check.disabled = !pageUrl.original;
      check.checked = !check.disabled;
      check.dataset.index = i;
      check.setAttribute('aria-label', `P${i + 1}`);
      checkboxes.push(check);
      const label = document.createElement('span');
      label.className = 'pp-selector-page-num';
      const ext = (pageUrl.original || '').match(/\.([a-z0-9]+)(?:[?#]|$)/i)?.[1]?.toUpperCase() || '—';
      label.textContent = `P${i + 1} · ${ext}`;
      const detail = document.createElement('span');
      detail.className = 'pp-selector-detail';
      if (!pageUrl.original) detail.textContent = window.PixivPlusUI.t('Unavailable');
      else if (pageUrl.size) detail.textContent = pageUrl.size;
      else img.addEventListener('load', () => {
        const preview = pageUrl.regular ? window.PixivPlusUI.t('Preview') + ' ' : '';
        detail.textContent = preview + img.naturalWidth + '×' + img.naturalHeight;
      });
      item.appendChild(img);
      item.appendChild(check);
      item.appendChild(label);
      item.appendChild(detail);
      item.addEventListener('click', (e) => {
        if (check.disabled || submitting) return;
        if (e.shiftKey && lastSelected >= 0) {
          const from = Math.min(lastSelected, i);
          const to = Math.max(lastSelected, i);
          // Native checkbox activation has already toggled checked before
          // this bubbling handler; clicking the tile has not.
          const value = e.target === check ? check.checked : !check.checked;
          for (let index = from; index <= to; index++) {
            if (!checkboxes[index].disabled) checkboxes[index].checked = value;
          }
        } else if (e.target !== check) {
          check.checked = !check.checked;
        }
        lastSelected = i;
        updateSummary();
      });
      check.addEventListener('change', () => { lastSelected = i; updateSummary(); });
      grid.appendChild(item);
    }

    const select = predicate => {
      checkboxes.forEach((box, i) => { box.checked = !box.disabled && predicate(box, i); });
      lastSelected = -1;
      updateSummary();
    };
    shadow.getElementById('pp-btn-select-all').onclick = () => select(() => true);
    shadow.getElementById('pp-btn-select-first').onclick = () => select((_, i) => i === 0);
    shadow.getElementById('pp-btn-invert').onclick = () => select(box => !box.checked);
    shadow.getElementById('pp-btn-deselect-all').onclick = () => select(() => false);
    submit.onclick = () => produce(async (signal, epoch) => {
      if (closed || submitting) return;
      const selected = checkboxes.filter(box => box.checked).map(box => Number(box.dataset.index));
      if (selected.length === 0) return;
      submitting = submit.disabled = true;
      try {
        const handle = await getDirHandle(true);
        if (!handle || closed) return;
        checkCancelled(signal, epoch);
        selectorClose?.();
        await queuePages(info, selected, handle, signal, epoch);
      } finally {
        submitting = false;
        if (!closed) updateSummary();
      }
    });
    shadow.getElementById('pp-btn-cancel').onclick = () => selectorClose?.();
    updateSummary();
    if (unknown.length) {
      estimating = true;
      chrome.runtime.sendMessage({ type: 'estimateSizes', requestId, urls: unknown.map(i => info.pageUrls[i].original) }, response => {
        estimating = false;
        if (chrome.runtime.lastError || closed) return;
        response?.sizes?.forEach((size, index) => { sizes[unknown[index]] = size; });
        updateSummary();
      });
    }
    container.hidden = false;
    container.setAttribute('aria-labelledby', 'pp-selector-title');
    selectorClose = window.PixivPlusUI.openDialog(container, () => {
      closed = true;
      container.hidden = true;
      selectorClose = null;
      grid.replaceChildren();
      for (const button of shadow.querySelectorAll('button')) button.onclick = null;
      if (estimating) chrome.runtime.sendMessage({ type: 'cancelEstimate', requestId });
    });
  }

  function formatBytes(bytes) {
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function createSelectorPanel() {
    selectorHost = document.createElement('div');
    selectorHost.id = 'pp-selector-host';
    selectorHost.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;z-index:2147483646;pointer-events:none;';
    const shadow = selectorHost.attachShadow({ mode: 'open' });
    const css = `
      #pp-selector-title{font-weight:650;font-size:17px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .pp-selector-actions,.pp-selector-footer{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
      .pp-selector-actions{margin:10px 0;color:var(--blue)}
      .pp-selector-actions button{color:inherit}
      .pp-selector-footer{padding-top:12px}
      #pp-selector-summary{margin-right:auto;color:var(--muted)}
      .pp-selector-item{border-radius:10px;overflow:hidden;position:relative;cursor:pointer;background:var(--soft);transition:scale .14s ease-out;user-select:none}
      .pp-selector-item:has(:checked){outline:2px solid var(--blue);outline-offset:2px;background:var(--tint)}
      .pp-selector-item:has(:disabled){opacity:.45;cursor:default}
      .pp-selector-item:active{scale:.98}
      .pp-selector-thumb{display:block;width:100%;aspect-ratio:1;object-fit:cover}
      .pp-selector-check{position:absolute;top:5px;left:5px;accent-color:#086bdc;width:20px;height:20px;cursor:pointer}
      .pp-selector-page-num,.pp-selector-detail{display:block;padding:0 8px}
      .pp-selector-page-num{font-weight:600;margin-top:6px}
      .pp-selector-detail{color:var(--muted);font-size:12px;margin-bottom:6px}
      @media(max-width:530px){#pp-selector-summary{width:100%;padding-bottom:6px}.pp-selector-actions button{padding:0 5px;font-size:12px}.pp-selector-footer{justify-content:flex-end}}
    `;


    const container = document.createElement('div');
    container.id = 'pp-selector-container';
    container.className = 'overlay';
    container.hidden = true;
    container.innerHTML = `
      <div class="dialog">
        <div id="pp-selector-title"></div>
        <div class="pp-selector-actions">
          <button id="pp-btn-select-all">Select All</button>
          <button id="pp-btn-select-first">First Page</button>
          <button id="pp-btn-invert">Invert</button>
          <button id="pp-btn-deselect-all">Deselect All</button>
        </div>
        <div class="wall" id="pp-selector-grid"></div>
        <div class="pp-selector-footer">
          <span id="pp-selector-summary" role="status"></span>
          <button id="pp-btn-cancel">Cancel</button>
          <button id="pp-btn-download-selected" class="primary" data-i="save">Download Selected</button>
        </div>
      </div>
    `;
    shadow.appendChild(container);

    // Click backdrop to close
    container.addEventListener('click', (e) => {
      if (e.target === container) selectorClose?.();
    });

    window.PixivPlusUI.dialogStyle(shadow, css);
    window.PixivPlusUI.localize(shadow);
    document.body.appendChild(selectorHost);
  }

  function cancelDownload(id) {
    const job = pendingDownloads.get(id) || activeDownloads.get(id);
    if (!job || job.committing) return;
    job.controller.abort();
    if (pendingDownloads.delete(id)) {
      releaseNames(job.id);
      window.PixivPlusDownloadPanel.updateDownload({ id: job.id, filename: job.filename, state: 'cancelled' });
    }
  }

  function cancelAllDownloads() {
    downloadEpoch++;
    for (const controller of producers) controller.abort();
    for (const id of pendingDownloads.keys()) cancelDownload(id);
    for (const job of activeDownloads.values()) if (!job.committing) job.controller.abort();
    selectorClose?.();
  }

  function toggleQueuePaused(force) {
    queuePaused = typeof force === 'boolean' ? force : !queuePaused;
    if (!queuePaused) pumpDownloadQueue();
    return queuePaused;
  }

  async function retryDownload(id) {
    const job = failedDownloads.get(id);
    if (!job || retryingDownloads.has(id) || activeDownloads.has(id)
      || pendingDownloads.has(id)) return false;
    retryingDownloads.add(id);
    failedDownloads.delete(id);
    try {
      const filename = job.completedFiles.length ? job.filename : job.requestedFilename;
      const accepted = await downloadFile(job.url, filename, job.tags, job.meta, {
        id, dirHandle: job.dirHandle, duplicatePolicy: job.duplicatePolicy,
        companion: job.companion, resumeFiles: job.completedFiles
      });
      if (!accepted && !failedDownloads.has(id)) failedDownloads.set(id, job);
      return accepted;
    } finally { retryingDownloads.delete(id); }
  }

  window.PixivPlusDownload = {
    ready,
    downloadFile,
    downloadWork,
    cancelDownload,
    cancelAllDownloads,
    toggleQueuePaused,
    retryDownload,
    downloadAllWork,
    downloadWorks,
    chooseDirectory,
    invalidateDirectory,
    forgetDownload(id) { failedDownloads.delete(id); }
  };
})();
