// Defer storage handles, file writers and queue UI until a download action.
// Dynamic imports stay in the extension's isolated world and are shared by
// simultaneous clicks, including when this tab came from a different route.
(() => {
  'use strict';
  let pending;
  window.PixivPlusLoadDownloads = () => pending ||= (async () => {
    if (!window.PixivPlusDownload) {
      const files = chrome.runtime.getManifest().web_accessible_resources[1].resources;
      for (const file of files) await import(chrome.runtime.getURL(file));
    }
    await window.PixivPlusDownload.ready;
    window.PixivPlusDownloadPanel.init();
    return window.PixivPlusDownload;
  })().catch(error => {
    pending = null;
    throw error;
  });
})();
