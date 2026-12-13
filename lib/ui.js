// Workbench strings, shared controls and native-page focus isolation.
(() => {
  'use strict';
  const zh = chrome.i18n.getUILanguage().startsWith('zh');
  const words = {
    'Back to Pixiv home':'返回 Pixiv 首页', 'PixivPlus – Back to Pixiv home':'PixivPlus · 返回 Pixiv 首页',
    'Jump to page':'跳到作品页码',
    'Following feed':'关注动态', 'Load originals':'预载原图', 'Settings':'设置',
    'Bookmark':'收藏', 'Download original':'下载原图', 'Download all pages':'下载全部页面',
    'Search':'搜索', 'Focus mode':'专注模式', 'Change artwork':'切换作品', 'Change page':'作品翻页',
    'All':'全部作品', 'Unread':'未读作品', 'Artwork page':'作品页', 'Page':'页码', 'Feed page':'作品流页码',
    'Previous feed page':'上一页作品流', 'Next feed page':'下一页作品流', 'Download selected':'下载已选',
    'Refresh Pixiv and try again':'请刷新 Pixiv 页面后重试', 'Search loaded titles, artists or IDs':'搜索已载入的标题、作者或 ID',
    'No matches':'没有匹配的作品', 'Shortcuts':'快捷键',
    'Choose pages':'选择页码', 'Preview':'预览', 'Unavailable':'原图不可用',
    'Downloads': '下载', 'Cancel': '取消', 'Retry': '重试',
    'Choose download folder': '选择下载目录',
    'Loading': '加载中', 'Previous artwork': '上一件作品', 'Next artwork': '下一件作品',
    'Previous page': '上一页', 'Next page': '下一页', 'Zoom out': '缩小',
    'Zoom in': '放大', 'Reset zoom': '重置缩放',
    'Filter artworks': '筛选作品',
    'Artwork thumbnails': '作品缩略图', 'Feed pagination': '作品流分页',
    'Resize thumbnail browser': '调整缩略图区域宽度', 'Change thumbnail density': '切换缩略图密度',
    'Select multiple artworks': '选择多件作品', 'PixivPlus Workbench': 'PixivPlus 工作台'
  };
  let prefixes;
  function addTranslations(labels, fragments) {
    Object.assign(words, labels);
    prefixes = Object.entries(fragments);
  }
  function t(value) {
    const text = String(value);
    if (!zh) return text;
    if (Object.hasOwn(words, text)) return words[text];
    if (!prefixes || /^[0-9]/.test(text)) return text;
    for (const [prefix, translated] of prefixes) {
      if (text.startsWith(prefix)) return translated + (text.slice(prefix.length) === 'not selected' ? words['not selected'] : text.slice(prefix.length));
    }
    return text;
  }
  function localize(root) {
    if (!zh || !root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (['STYLE', 'SCRIPT'].includes(node.parentElement?.tagName)) continue;
      const value = node.textContent;
      const trimmed = value.trim();
      const translated = t(trimmed);
      if (trimmed && trimmed !== translated) node.textContent = value.replace(trimmed, translated);
    }
    for (const element of root.querySelectorAll('[title], [aria-label]')) {
      for (const attribute of ['title', 'aria-label']) {
        if (element.hasAttribute(attribute)) element.setAttribute(attribute, t(element.getAttribute(attribute)));
      }
    }
  }

  // All styles live inside extension-owned shadow roots.
  const skin = `
    :host{color-scheme:light dark;--paper:#fff;--soft:#f1f4f8;--stage:#e9edf3;--ink:#162236;--muted:#5b687e;--line:#dfe5ee;--blue:#086bdc;--tint:#e7f2ff;--red:#db3556;--green:#00835c;--shadow:0 10px 40px #16223624}
    @media(prefers-color-scheme:dark){
      :host{--paper:#191e28;--soft:#262e3c;--stage:#0d1119;--ink:#edf3ff;--muted:#acb8cc;--line:#313a4b;--blue:#75baff;--tint:#213f62;--red:#ff7191;--green:#56d6ad;--shadow:0 10px 40px #0006}
    }
    *{box-sizing:border-box}
    [hidden]{display:none!important}
    :host,button,select,input{font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--ink)}
    button,select{cursor:pointer;border:0;border-radius:9px;background:none;padding:0 9px;height:34px;display:inline-flex;align-items:center;justify-content:center;gap:6px;white-space:nowrap;font-weight:520;transition:background .14s,color .14s,scale .12s}
    button:hover,select:hover{background:var(--soft)}
    button:active:not(:disabled){scale:.96}
    button:disabled{opacity:.43;cursor:default}
    .primary{background:#086bdc;color:white}
    .primary:hover{background:#075fc3}
    .active{color:var(--blue);background:var(--tint)}
    :focus-visible{outline:2px solid var(--blue);outline-offset:2px}
    svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;flex:none}
    [data-i=prev] svg{transform:rotate(180deg)}
    @keyframes enter{from{opacity:0;translate:0 6px}}
    @media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important;scroll-behavior:auto!important}}
  `;
  const paths = {
    folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18',
    settings:'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0m6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
    focus:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
    exit:'M9 4v5H4m11-5v5h5M4 15h5v5m6 0v-5h5',
    layers:'M12 3 2 8l10 5 10-5-10-5zM2 12l10 5 10-5M2 16l10 5 10-5',
    save:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
    downloads:'M3 6h9M3 12h7M3 18h7M17 7v12m-4-4 4 4 4-4',
    external:'M14 4h6v6m0-6-9 9m-1-9H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5',
    heart:'M12 20 4 12a5.3 5.3 0 0 1 8-7 5.3 5.3 0 0 1 8 7z',
    grid:'M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z',
    batch:'M9 4H4v16h16V9M9 10l3 3 9-10',
    search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6',
    next:'m9 5 7 7-7 7', plus:'M5 12h14M12 5v14', minus:'M5 12h14',
    check:'m4 12 5 5L20 6', close:'M6 6l12 12M6 18 18 6',
    pause:'M8 5v14m8-14v14', play:'M6 4v16l13-8z', retry:'M4 4v6h6M4 10a8 8 0 1 1 1 7',
    pages:'M7 3h13v14H7zM3 7v14h13M13.5 6v8m-3-3 3 3 3-3'
  };
  function icon(node, name) {
    let path = node.querySelector('svg path');
    if (!path) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('viewBox','0 0 24 24');
      svg.setAttribute('aria-hidden','true');
      path = document.createElementNS(svg.namespaceURI,'path');
      svg.append(path);
      node.prepend(svg);
    }
    node.dataset.i = name;
    path.setAttribute('d', paths[name === 'prev' ? 'next' : name]);
  }
  function style(root, css) {
    const sheet = document.createElement('style');
    sheet.textContent = skin + css;
    root.prepend(sheet);
    for (const node of root.querySelectorAll('[data-i]')) icon(node,node.dataset.i);
  }


  const nativeInert = new Map();
  let observer;
  const isExtensionRoot = node => ['pp-panel-host', 'pp-selector-host', 'pixivplus-workbench-host'].includes(node.id);
  function setWorkbenchActive(active) {
    if (!document.body) return;
    if (!active) {
      observer?.disconnect(); observer = null;
      for (const [node, value] of nativeInert) node.inert = value;
      nativeInert.clear(); return;
    }
    const isolate = (changes = []) => {
      // A SPA may move a top-level portal into another subtree. Restore its
      // original state there and release the reference if it was removed.
      for (const change of changes) for (const node of change.removedNodes) {
        if (node.parentNode === document.body || !nativeInert.has(node)) continue;
        node.inert = nativeInert.get(node);
        nativeInert.delete(node);
      }
      for (const node of document.body.children) {
        if (isExtensionRoot(node) || nativeInert.has(node)) continue;
        nativeInert.set(node, node.inert); node.inert = true;
      }
    };
    isolate();
    if (!observer) { observer = new MutationObserver(isolate); observer.observe(document.body, { childList: true }); }
  }

  window.PixivPlusUI = { zh, t, addTranslations, localize, style, icon, setWorkbenchActive };
})();
