// Site-origin handle access is also needed by the settings page on non-feed tabs.
// Opening a Pixiv page alone must not create a database or prompt for access.
(() => {
  'use strict';
  function open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('pixivplus', 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('handles')) request.result.createObjectStore('handles');
      };
      let blocked = false;
      request.onblocked = () => { blocked = true; reject(new Error('Directory storage is busy')); };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        if (blocked) request.result.close();
        else resolve(request.result);
      };
    });
  }

  async function access(handle) {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const read = handle === undefined;
        const tx = db.transaction('handles', read ? 'readonly' : 'readwrite');
        const store = tx.objectStore('handles');
        tx.onabort = tx.onerror = () => reject(tx.error || new Error('Directory storage aborted'));
        if (read) {
          const request = store.get('downloadDir');
          request.onsuccess = () => resolve(request.result || null);
          request.onerror = () => reject(request.error);
        } else {
          if (handle === null) store.delete('downloadDir');
          else store.put(handle, 'downloadDir');
          tx.oncomplete = () => resolve();
        }
      });
    } finally { db.close(); }
  }

  function notify(key) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.set({ [key]: crypto.randomUUID() }, () => {
        const message = chrome.runtime.lastError?.message;
        if (message) reject(new Error(message));
        else resolve();
      });
    });
  }

  async function info(type) {
    if (type === 'resetDir') {
      await access(null);
      window.PixivPlusDownload?.invalidateDirectory();
      await notify('downloadDirectoryResetAt');
      return { ok: true };
    }
    const handle = await access();
    const permission = handle ? await handle.queryPermission({ mode: 'readwrite' }) : null;
    return { name: handle?.name || null, permission };
  }

  window.PixivPlusDirectory = { access, notify, info };
})();
