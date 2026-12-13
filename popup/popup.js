/* Validate patches, wait for persistence, and sync other settings views. */
(() => {
  'use strict';
  const S = globalThis.PixivPlusSettings;
  const zh = chrome.i18n.getUILanguage().startsWith('zh');
  const t = (cn, en) => zh ? cn : en;
  const fullPage = new URLSearchParams(location.search).get('view') === 'page';
  document.documentElement.lang = zh ? 'zh-CN' : 'en';
  document.title = t('PixivPlus · 设置', 'PixivPlus · Settings');
  document.body.classList.toggle('full-page', fullPage);
  const app = document.getElementById('settings-app');
  const controls = new Map(), panels = new Map(), tabs = [], pending = new Map();
  const observedChanges = new Map();
  const acknowledgedWrites = new Map();
  let settings, sequence = 0, folderRevision = 0, folderTabId;
  let status, content, folderName, folderHint, resetFolder, filenameInput, filenameError, singleSample, multiSample;

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value);
    }
    node.append(...children.filter(child => child !== null));
    return node;
  }
  function button(text, action, kind = '') {
    return el('button', { type: 'button', class: `button ${kind}`, onclick: action }, text);
  }
  function hint(text) { return el('p', { class: 'hint' }, text); }
  function setStatus(text, state = 'saved') {
    if (state !== 'error' && filenameInput?.getAttribute('aria-invalid') === 'true') return;
    status.textContent = text;
    status.dataset.state = state;
  }
  function request(message) {
    return new Promise((resolve, reject) => chrome.runtime.sendMessage(message, response => {
      const error = chrome.runtime.lastError;
      if (error || response?.error || !response) reject(new Error(error?.message || response?.error || 'No response'));
      else resolve(response);
    }));
  }
  function save(patch) {
    try { patch = S.validatePatch(patch); } catch { return; }
    const revision = ++sequence;
    const observed = new Map(Object.keys(patch).map(key => [key, observedChanges.get(key)]));
    for (const key of Object.keys(patch)) pending.set(key, revision);
    setStatus(t('正在保存…', 'Saving…'), 'pending');
    // Send immediately so closing the popup cannot discard a queued write.
    // The worker serializes writes and keeps each message alive until persisted.
    return (async () => {
      try {
        await request({ type: 'saveSettings', ...patch });
        for (const [key, value] of Object.entries(patch)) {
          if ((acknowledgedWrites.get(key) || 0) > revision) continue;
          acknowledgedWrites.set(key, revision);
          if (observedChanges.get(key) === observed.get(key)) settings[key] = value;
        }
        if (revision === sequence) setStatus(t('已保存', 'Saved'));
      } catch {
        if (revision === sequence) setStatus(t('保存失败，请重试刚才的修改', 'Could not save. Please retry your change.'), 'error');
        // Keep the latest draft across blur. A delayed failure of an older
        // write must never replace a newer edit or its validation error.
        if (pending.get('filenameTemplate') === revision && filenameInput.value.trim() === patch.filenameTemplate) {
          filenameInput.setAttribute('aria-invalid', 'true');
          filenameError.hidden = false;
          filenameError.textContent = t('保存失败，按 Enter 重试。', 'Save failed. Press Enter to retry.');
        }
      } finally {
        for (const key of Object.keys(patch)) {
          if (pending.get(key) !== revision) continue;
          pending.delete(key);
          if (key === 'filenameTemplate') syncFilename();
          else renderControl(key, settings[key]);
        }
        dependencies();
      }
    })();
  }
  function register(key, inputs, read) {
    controls.set(key, { inputs, read });
    inputs.forEach(input => input.addEventListener('change', () => {
      dependencies();
      save({ [key]: read() });
    }));
  }
  function renderControl(key, value) {
    const field = controls.get(key);
    if (!field) return;
    for (const input of field.inputs) {
      if (input.type === 'checkbox') input.checked = value;
      else if (input.type === 'radio') input.checked = input.value === value;
      else input.value = value;
      if (input.type === 'range') input.dispatchEvent(new Event('input'));
    }
  }
  function row(key, title, description, control, stacked = false) {
    return el('div', { class: `row${stacked ? ' stack' : ''}` }, el('div', { class: 'row-copy' },
      el('label', { class: 'row-title', id: `${key}-title`, for: key }, title),
      el('p', { class: 'hint', id: `${key}-hint` }, description)), control);
  }
  function toggle(key, title, description) {
    const input = el('input', { id: key, type: 'checkbox', class: 'switch', role: 'switch', 'aria-describedby': `${key}-hint` });
    register(key, [input], () => input.checked);
    return row(key, title, description, input);
  }
  function select(key, title, description, options) {
    const input = el('select', { id: key, 'aria-describedby': `${key}-hint` }, ...options.map(([value, label]) => el('option', { value }, label)));
    register(key, [input], () => key === 'downloadConcurrency' ? Number(input.value) : input.value);
    return row(key, title, description, input);
  }
  function range(key, title, description, min, max, step, unit) {
    const input = el('input', { id: key, type: 'range', min, max, step, 'aria-describedby': `${key}-hint` });
    const output = el('output', { for: key, class: 'value' });
    input.addEventListener('input', () => {
      output.textContent = input.value + ' ' + unit;
      content.style.setProperty('--rail', Number(input.value) / 10 + '%');
    });
    register(key, [input], () => Number(input.value));
    return row(key, title, description, el('div', { class: 'control range-control' }, input, output), true);
  }
  function dependencies() {
    const warning = document.getElementById('overwrite-warning');
    if (warning) warning.hidden = controls.get('duplicatePolicy').read() !== 'overwrite';
  }
  function onSettingsChanged(changes, area) {
    if (area !== 'local') return;
    if (changes.downloadDirectoryResetAt || changes.downloadDirectoryChangedAt) refreshDirectory();
    for (const key of Object.keys(changes)) {
      if (!controls.has(key)) continue;
      const value = S.normalize({ [key]: changes[key].newValue })[key];
      settings[key] = value;
      observedChanges.set(key, (observedChanges.get(key) || 0) + 1);
      // Keep drafts stable, but retain the newest persisted baseline even
      // while this view is waiting for a save acknowledgement.
      if (pending.has(key)) continue;
      if (key === 'filenameTemplate') { syncFilename(); continue; }
      renderControl(key, value);
    }
    if (changes.duplicatePolicy) dependencies();
  }
  function syncFilename() {
    if (pending.has('filenameTemplate') || document.activeElement === filenameInput ||
        filenameInput.getAttribute('aria-invalid') === 'true' || filenameInput.value === settings.filenameTemplate) return;
    filenameInput.value = settings.filenameTemplate;
    updateSamples();
  }
  function switchPanel(key) {
    for (const [name, section] of panels) section.hidden = name !== key;
    for (const tab of tabs) {
      const selected = tab.dataset.panel === key;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    content.scrollTop = 0;
    if (key === 'downloads') refreshDirectory();
    history.replaceState(null, '', `${location.pathname}${location.search}#${key}`);
  }
  const isFeed = tab => /\/bookmark_new_illust\.php$/i.test(new URL(tab.url).pathname);
  async function pixivTabs() {
    const candidates = await chrome.tabs.query({ url: 'https://www.pixiv.net/*' });
    const rank = tab => tab.discarded ? 0 : tab.active ? 3 : isFeed(tab) ? 2 : 1;
    return candidates.filter(tab => tab.url && tab.id != null).sort((a, b) => rank(b) - rank(a));
  }
  async function openWorkbench() {
    try {
      const tab = (await pixivTabs()).find(isFeed);
      if (tab) {
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        await chrome.tabs.sendMessage(tab.id, { type: 'showWorkbench' }).catch(() => {});
      } else await chrome.tabs.create({ url: 'https://www.pixiv.net/bookmark_new_illust.php' });
      if (!fullPage) window.close();
    } catch { setStatus(t('无法打开 Pixiv，请稍后重试', 'Could not open Pixiv. Try again.'), 'error'); }
  }
  async function directoryMessage(type) {
    const tabs = await pixivTabs();
    // Only reads are safe to retry when a tab closes during delivery.
    if (type === 'resetDir') {
      const target = tabs.find(tab => tab.id === folderTabId) || tabs.find(tab => !tab.discarded);
      if (target) return chrome.tabs.sendMessage(target.id, { type });
    } else for (const tab of tabs) {
      if (tab.discarded) continue;
      const result = await chrome.tabs.sendMessage(tab.id, { type }).catch(() => null);
      if (result && !result.error) return { ...result, tabId: tab.id };
    }
    throw new Error('unavailable');
  }
  async function refreshDirectory() {
    if (panels.get('downloads')?.hidden) return;
    const revision = ++folderRevision;
    resetFolder.disabled = true;
    try {
      const response = await directoryMessage('getDirInfo');
      if (revision !== folderRevision) return;
      folderTabId = response.tabId;
      folderName.textContent = response.name || t('尚未选择下载目录', 'No download folder selected');
      folderHint.textContent = response.name && response.permission !== 'granted'
        ? t('下次下载需要重新授权。', 'Grant access on your next download.')
        : t('在工作台右上角点击文件夹图标选择目录。', 'Choose a folder from the workbench toolbar.');
      resetFolder.disabled = !response.name;
    } catch {
      if (revision !== folderRevision) return;
      folderName.textContent = t('需要连接 Pixiv 页面', 'Connect a Pixiv page');
      folderHint.textContent = t('打开或刷新 Pixiv 页面后重试。','Open or reload Pixiv and retry.');
    }
  }
  function updateSamples() {
    const error = S.templateError(filenameInput.value);
    const errors = {
      empty: t('请输入文件名模板。', 'Enter a filename template.'),
      length: t('模板最多 160 个字符。', 'Use at most 160 characters.'),
      token: t('请检查变量和花括号。','Check tokens and braces.'),
      characters: t('不能包含路径分隔符或文件名非法字符。', 'Remove path separators or unsupported filename characters.')
    };
    filenameError.textContent = errors[error] || '';
    filenameError.hidden = !error;
    singleSample.parentElement.hidden = Boolean(error);
    filenameInput.setAttribute('aria-invalid', String(Boolean(error)));
    if (error) { setStatus(t('模板未保存，请修正提示的问题', 'Template not saved. Correct the highlighted issue.'), 'error'); return false; }
    const work = { artist: t('青山', 'Aoyama'), title: t('夏日来信', 'Summer letter'), id: '12345678', pageUrls: [{ original: 'https://i.pximg.net/sample.jpg' }, { original: 'https://i.pximg.net/sample.jpg' }] };
    singleSample.textContent = S.generateFilename({ ...work, pageCount: 1 }, 0, filenameInput.value.trim());
    multiSample.textContent = S.generateFilename({ ...work, pageCount: 2 }, 1, filenameInput.value.trim());
    return true;
  }
  async function init() {
    settings = S.normalize(await request({ type: 'getSettings' }));
    app.append(el('header', {},
      el('img', { src: '../icons/icon48.png', alt: '' }), el('strong', {}, 'PixivPlus'),
      fullPage ? null : button(t('展开', 'Expand'), () => chrome.runtime.openOptionsPage()),
      button(t('打开工作台 ↗', 'Open workbench ↗'), openWorkbench, 'primary')));
    const nav = el('nav', { class: 'tabs', role: 'tablist', 'aria-label': t('设置', 'Settings') });
    content = el('div', { class: 'content' });
    function addPanel(key, label, ...children) {
      const tab = el('button', { class:'tab', id:`tab-${key}`, role:'tab', 'aria-controls':`panel-${key}`,
        'data-panel':key, onclick: () => switchPanel(key) }, label);
      tabs.push(tab);
      nav.append(tab);
      const panel = el('section', { id:`panel-${key}`, role:'tabpanel', 'aria-labelledby':tab.id }, ...children);
      panels.set(key, panel);
      content.append(panel);
    }
    nav.onkeydown = event => {
      const index = tabs.indexOf(event.target);
      const next = { ArrowLeft:index - 1, ArrowRight:index + 1, Home:0, End:-1 }[event.key];
      if (typeof next !== 'number') return;
      event.preventDefault();
      const tab = tabs.at(next % tabs.length);
      tab.click();
      tab.focus();
    };
    const inputs = [];
    const density = el('div', { class:'choice-grid', role:'radiogroup', 'aria-labelledby':'workbenchDensity-title' });
    for (const [value,label] of [['filmstrip',t('一列','1 column')], ['balanced',t('两列','2 columns')], ['compact',t('三列','3 columns')]]) {
      const input = el('input', { type:'radio', name:'workbenchDensity', value });
      inputs.push(input);
      const layout = el('div', { class:'layout', 'aria-hidden':'true' }, el('div', {}, ...Array.from({length:inputs.length * 4}, () => el('i'))));
      layout.style.setProperty('--cols', inputs.length);
      density.append(el('label', { class:'choice' }, input, layout, label));
    }
    register('workbenchDensity', inputs, () => inputs.find(input => input.checked).value);
    addPanel('browse', t('浏览','Browsing'),
      row('workbenchDensity', t('缩略图布局','Thumbnail layout'), '', density, true),
      range('workbenchLeftWidth', t('作品流宽度','Feed width'), t('也可以在工作台拖动分隔线。','Or drag the divider in the workbench.'), 240, 520, 1, 'px'),
      toggle('workbenchPreloadOriginals', t('自动预载原图','Preload originals'),
        t('每件作品预载首张原图，会增加流量。每个标签页最多缓存 128 MB，闲置 10 分钟后释放。','Loads the first original of each work. Uses extra data and caches up to 128 MB per tab for 10 idle minutes.')),
      el('div', { class:'shortcut-list' }, ...[['J / K',t('切换作品','Artwork')],['← / →',t('翻页','Page')],['Space',t('专注','Focus')],['/',t('搜索','Search')]].map(([key,label]) => el('span', {}, el('kbd', {}, key), ' ' + label))));
    folderName = el('div', { class:'folder-name' }, t('读取目录…', 'Checking folder…'));
    folderHint = hint('');
    resetFolder = button(t('忘记目录', 'Forget folder'), async () => {
      resetFolder.disabled = true;
      try {
        const response = await directoryMessage('resetDir');
        if (!response.ok) throw new Error();
        setStatus(t('已忘记目录，文件已保留', 'Folder forgotten. Files kept.'));
        await refreshDirectory();
      } catch {
        setStatus(t('请刷新 Pixiv 后重试','Refresh Pixiv and retry.'),'error');
        resetFolder.disabled = false;
      }
    });
    resetFolder.disabled = true;
    addPanel('downloads', t('下载','Downloads'),
      el('div', { class:'row stack' }, folderName, folderHint,
        el('div', { class:'folder-actions' }, button(t('前往 Pixiv ↗', 'Go to Pixiv ↗'), openWorkbench), button(t('刷新', 'Refresh'), refreshDirectory), resetFolder)),
      select('downloadConcurrency', t('同时下载','Concurrent files'), t('网络不稳定时建议调低。','Reduce on slow networks.'), [1,2,3,4,5,6].map(n => [n, String(n)])),
      select('duplicatePolicy', t('文件重名时','Existing files'), '', [['skip',t('跳过','Skip')], ['rename',t('自动重命名','Auto rename')], ['overwrite',t('覆盖','Overwrite')]]),
      el('p', { class:'notice', id:'overwrite-warning', hidden:'' }, t('覆盖会替换同名文件，原文件将丢失。','Overwrite replaces existing files with the same name.')),
      select('multiDownloadDefault', t('多页作品','Multi-page works'), '', [['ask',t('先选择页码','Choose pages')], ['all',t('下载全部','Download all')]]),
      el('p', { class:'notice' }, t('建议使用专用目录。忘记目录会保留文件和 Pixiv 站点权限，已排队任务仍写入原目录。','Use a dedicated folder. Forgetting it keeps files and Pixiv permissions. Queued files still go to the original folder.')));

    filenameInput = el('input', { class:'text-input', type:'text', id:'filenameTemplate', maxlength:160, spellcheck:false, autocomplete:'off', 'aria-describedby':'filenameTemplate-hint filename-error' });
    controls.set('filenameTemplate', { inputs:[filenameInput] });
    filenameError = el('p', { class:'error', id:'filename-error', role:'alert', hidden:'' });
    singleSample = el('div', { class:'sample-name' });
    multiSample = el('div', { class:'sample-name' });
    // Some IMEs send only composing input events, others send a final input
    // after compositionend. Persist the committed string exactly once.
    let lastEdit;
    const editTemplate = event => {
      if (event.isComposing) return;
      if (!updateSamples()) return;
      const value = filenameInput.value.trim();
      if (pending.has('filenameTemplate')) {
        if (value === lastEdit) return;
      } else if (value === settings.filenameTemplate) {
        setStatus(t('已保存', 'Saved'));
        return;
      }
      lastEdit = value;
      save({ filenameTemplate:value });
    };
    filenameInput.addEventListener('input', editTemplate);
    filenameInput.addEventListener('compositionend', editTemplate);
    filenameInput.onkeydown = event => { if (event.key === 'Enter') editTemplate(event); };
    filenameInput.onblur = syncFilename;
    const tokens = el('div', { class:'tokens' });
    for (const [token,label] of [['artist',t('作者','Artist')],['title',t('标题','Title')],['id',t('作品 ID','Artwork ID')],['page',t('页码','Page suffix')]]) {
      const value = '{' + token + '}';
      const insert = button(value, () => {
        filenameInput.setRangeText(value, filenameInput.selectionStart, filenameInput.selectionEnd, 'end');
        filenameInput.focus();
        filenameInput.dispatchEvent(new Event('input'));
      }, 'token');
      insert.title = label;
      insert.setAttribute('aria-label', label + ' ' + value);
      tokens.append(insert);
    }
    tokens.append(button(t('恢复默认', 'Reset'), () => {
      filenameInput.value = S.defaults.filenameTemplate;
      filenameInput.dispatchEvent(new Event('input'));
    }, 'quiet'));
    addPanel('files', t('文件命名', 'Filenames'),
      row('filenameTemplate', t('命名模板', 'Filename template'), t('点击插入变量。自动补齐多图页码和扩展名。', 'Insert tokens below. Page suffixes and extensions are automatic.'),
        el('div', {}, filenameInput, filenameError, tokens,
          el('div', {class:'samples', 'aria-live':'polite'}, el('span',{},t('单图','Single')), singleSample, el('span',{},t('第 2 页','Page 2')), multiSample)), true),
      toggle('embedTags', t('写入 Pixiv 标签', 'Embed Pixiv tags'), t('写入 PNG 和 JPEG 的元数据，保留原始画质。', 'Adds metadata to PNG and JPEG files without re-encoding.')));
    status = el('span', {class:'status',role:'status'}, t('更改自动保存', 'Changes save automatically'));
    app.append(nav, content, el('footer', {}, status, el('span', {}, 'v' + chrome.runtime.getManifest().version)));
    for (const [key,value] of Object.entries(settings)) renderControl(key,value);
    dependencies();
    updateSamples();
    switchPanel(panels.has(location.hash.slice(1)) ? location.hash.slice(1) : 'browse');
    app.setAttribute('aria-busy', 'false');
    window.addEventListener('focus', refreshDirectory);
    chrome.storage.onChanged.addListener(onSettingsChanged);
  }

  init().catch(() => {
    app.replaceChildren(el('div', { class: 'load-error', role: 'alert' }, el('h1', {}, t('设置暂时无法加载', 'Settings could not load')),
      hint(t('请确认扩展已启用，然后重试。', 'Check that the extension is enabled, then try again.')),
      button(t('重新加载', 'Try again'), () => location.reload())));
    app.setAttribute('aria-busy', 'false');
  });
})();
