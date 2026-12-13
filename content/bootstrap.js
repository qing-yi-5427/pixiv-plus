// Non-feed pages only need directory messages and same-document navigation.
// Direct feed visits use the manifest's ordered content scripts.
(() => {
  'use strict';
  const load = file => import(chrome.runtime.getURL(file));
  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.type !== 'getDirInfo' && message?.type !== 'resetDir') return;
    load('lib/directory.js').then(() => window.PixivPlusDirectory.info(message.type))
      .then(reply, () => reply({ error: 'Directory information unavailable' }));
    return true;
  });
  if (window.PixivPlusWorkbench) return;
  const isFeed = () => /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?bookmark_new_illust\.php$/i.test(location.pathname);
  let loading = false;
  async function enter() {
    if (loading || !isFeed() || !chrome.runtime?.id) return;
    loading = true;
    try {
      // Keep SPA and direct visits in the same isolated world, in the same order.
      for (const file of chrome.runtime.getManifest().web_accessible_resources[0].resources) {
        await load(file);
      }
      window.navigation?.removeEventListener('currententrychange', enter);
      window.removeEventListener('pageshow', enter);
      clearInterval(timer);
    } catch (error) {
      loading = false;
      console.warn('[PixivPlus] Could not load the workbench', error);
    }
  }
  const timer = window.navigation ? null : setInterval(enter, 800);
  window.navigation?.addEventListener('currententrychange', enter);
  window.addEventListener('pageshow', enter);
  enter();
})();
