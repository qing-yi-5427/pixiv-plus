// Loaded once, together with the queue and page picker.
(() => {
  'use strict';
  const ui = window.PixivPlusUI;
  // Only pay for download and file-system messages on first use.
  if (ui.zh) ui.addTranslations({
    'Preparing':'正在准备', 'No active downloads':'暂无下载任务',
    'Show more':'显示更多', 'Paused':'已暂停',
    'Download History': '下载历史',
    'No download history': '暂无下载历史', 'History': '历史',
    'Queued': '排队中', 'Connecting...': '连接中…', 'Saving...': '保存中…',
    'Skipped': '已跳过', 'Done': '已完成', 'Failed': '失败', 'Cancelled': '已取消', 'Cached': '使用缓存',
    'Remove': '移除', 'Clear': '清理列表',
    'Close': '关闭', 'Cancel all': '全部取消',
    'Pause queued downloads': '暂停排队任务', 'Resume queued downloads': '继续排队任务',
    'not selected': '未选择',
    'Select All': '全选', 'First Page': '仅第一页', 'Invert': '反选', 'Deselect All': '取消全选',
    'Download Selected': '下载所选页面', 'Selected': '已选择', 'pages': '页',
    'Expand download queue': '展开下载队列', 'Collapse download queue': '收起下载队列',
    'Choose a download folder before downloading': '请先选择下载目录',
    'Could not save download history': '下载历史保存失败',
    'File exists; nothing was overwritten': '文件已存在，未覆盖任何文件',
    'Download failed': '下载失败', 'Download connection closed': '下载连接已断开',
    'Could not allocate a unique filename': '无法分配不重复的文件名',
    'Invalid original image chunk': '原图数据损坏', 'Incomplete original image': '原图数据不完整',
    'Empty original image': '原图内容为空', 'Unexpected original image content type': '返回的内容不是原图',
    'ORIGINAL_PRELOAD_TIMEOUT': '原图加载超时',
    'Folder selection unavailable': '当前浏览器不支持选择下载目录',
    'Download folder changed; please retry': '下载目录已经改变，请重试',
    'Too many tags for JPEG metadata': '标签太长，无法写入 JPEG，请关闭标签写入后重试',
    'UGOIRA_META_UNAVAILABLE': '无法获取动图帧信息',
    'RATE_LIMITED': '请求过于频繁，请稍后重试', 'NOT_FOUND': '该作品已不可用',
    'FORBIDDEN': '请登录 Pixiv 后重试', 'NO_IMAGE_URL': '作品没有可用的图片',
    'INVALID_RESPONSE': '作品信息不完整，请稍后重试',
    'Ugoira ZIP unavailable': '动图源文件不可用', 'Partial save': '部分文件已保存',
  }, {
    'Unavailable originals: ': '不可用的原图数：', 'Download folder: ': '下载目录：',
    'Could not select folder: ': '无法选择目录：', 'File exists or is already queued: ': '文件已存在或已排队：',
    'File already exists: ': '文件已存在：', 'Previously saved file changed; retry stopped: ': '已保存文件发生变化，已停止重试：',
    'Partial save: ': '部分文件已保存：', 'Folder: ': '目录：',
    'HTTP ': '请求失败 HTTP '
  });

  const css = `
    .overlay{position:absolute;inset:0;background:#0b152c80;display:grid;place-items:center;pointer-events:auto}
    .dialog{background:var(--paper);width:min(740px,96vw);max-height:94vh;display:flex;flex-direction:column;padding:clamp(12px,2vw,22px);border-radius:18px;box-shadow:var(--shadow);animation:enter .18s ease-out}
    .wall{display:grid;grid-template-columns:repeat(auto-fill,minmax(clamp(104px,22vw,150px),1fr));gap:15px;overflow:auto;overscroll-behavior:contain;padding:5px}
  `;
  let activeDialog = null;
  function openDialog(container, close) {
    activeDialog?.();
    const previous = document.activeElement?.shadowRoot?.activeElement || document.activeElement;
    const changed = new Map();
    const candidates = [...document.body.children, ...document.documentElement.children, ...container.getRootNode().children];
    for (const node of candidates) {
      if (changed.has(node)) continue;
      if (['HEAD', 'BODY', 'STYLE', 'SCRIPT'].includes(node.tagName) || node === container || node.contains(container)) continue;
      if (node.shadowRoot === container.getRootNode()) continue;
      changed.set(node, node.inert); node.inert = true;
    }
    // Tab needs only the two ends, even on works with hundreds of pages.
    const edge = last => {
      const nodes = container.querySelectorAll('button:enabled, input:enabled, select:enabled, a[href], [tabindex]');
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[last ? nodes.length - 1 - i : i];
        if (node.tabIndex >= 0 && node.getClientRects().length) return node;
      }
    };
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      container.removeEventListener('keydown', keydown);
      for (const [node, value] of changed) node.inert = value;
      activeDialog = null; close(); previous?.focus();
    };
    const keydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(); }
      if (event.key === 'Tab') {
        const current = event.composedPath()[0];
        if (current === edge(!event.shiftKey) || current.tabIndex < 0 || current.disabled) {
          event.preventDefault();
          edge(event.shiftKey)?.focus();
        }
      }
    };
    container.setAttribute('role', 'dialog'); container.setAttribute('aria-modal', 'true');
    container.addEventListener('keydown', keydown);
    activeDialog = finish;
    edge(false)?.focus();
    return finish;
  }
  Object.assign(ui, {
    dialogStyle: (root, styles) => ui.style(root, css + styles),
    openDialog,
    closeDialog: () => activeDialog?.(),
    isDialogOpen: () => Boolean(activeDialog)
  });
})();
