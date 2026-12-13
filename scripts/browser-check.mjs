// Browser integration with an isolated profile, synthetic Pixiv responses and an
// origin-private test directory. No account, external requests or user folders.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { unzipSync, zipSync } from 'fflate';

const root = resolve(import.meta.dirname, '..');
const temp = mkdtempSync(join(tmpdir(), 'pixivplus-browser-'));
const locale = process.env.PIXIVPLUS_LANG || 'en-US';
const extension = join(temp, 'extension');
const feedUrl = 'https://www.pixiv.net/bookmark_new_illust.php';
const profile = join(temp, 'profile');
const png = readFileSync(join(root, 'icons/icon48.png'));
const animation = zipSync({
  '000000.png':png, '000001.png':png, 'padding.bin':new Uint8Array(5 * 1024 * 1024 + 17)
}, {level:0});
const errors = [];
const upgrade = process.argv[2] === '--upgrade';
const target = process.argv[upgrade ? 3 : 2];
let context;

function prepare(legacy) {
  if (!legacy && !target) {
    for (const file of ['manifest.json', 'rules.json', '_locales', 'background', 'content', 'icons', 'lib', 'popup']) {
      cpSync(join(root, file), join(extension, file), { recursive: true });
    }
    return;
  }
  const path = legacy || target;
  const bytes = readFileSync(path);
  const checksum = readFileSync(path+'.sha256','utf8').split(/\s+/)[0];
  assert.equal(createHash('sha256').update(bytes).digest('hex'), checksum, 'Archive checksum mismatch');
  const archive = unzipSync(bytes);
  if (legacy) return extract(archive);
  const decode = file => JSON.parse(Buffer.from(archive[file]));
  const manifest = decode('manifest.json');
  const source = JSON.parse(readFileSync(join(root, 'manifest.json')));
  const packed = ['lib/settings.js','content/app.js','content/bootstrap.js'];
  source.background.service_worker = 'background/worker-'+source.version+'.js';
  source.content_scripts[0].js = packed;
  source.web_accessible_resources[0].resources = packed.slice(0, -1);
  source.web_accessible_resources[1].resources = ['lib/directory.js','content/download.js'];
  assert.deepEqual(manifest, source, 'Unexpected change to the packaged manifest');
  assert.deepEqual(Object.keys(archive).sort(), [
    'manifest.json','rules.json',source.background.service_worker,'lib/directory.js','content/download.js', ...packed,
    '_locales/en/messages.json','_locales/zh_CN/messages.json','popup/popup.html',
    'popup/popup.js','popup/popup.css',...Object.values(source.icons)
  ].sort());
  for (const file of ['rules.json','_locales/en/messages.json','_locales/zh_CN/messages.json']) {
    assert.deepEqual(decode(file), JSON.parse(readFileSync(join(root,file))));
  }
  extract(archive);
}

function extract(archive) {
  for (const [file, data] of Object.entries(archive)) {
    if (/^(?:[\w-]+\/)+$/.test(file) && !data.length) continue;
    assert.match(file, /^(?:[\w-]+\/)*[\w-]+(?:\.\d+)*\.(?:js|html|json|png|css)$/);
    const path = join(extension, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  }
}

const bookmarks = new Set();
const mutations = [];
const pageUrls = (id, i = 0) => ({
  original: `https://i.pximg.net/${id}_p${i}.${id === '12' ? 'JPG' : 'PNG'}?token=sample`,
  regular: `https://www.pixiv.net/preview.png?id=${id}&p=${i}`
});
const frames = [{ file: '000000.png', delay: 80 }, { file: '000001.png', delay: 120 }];
async function pixiv(route) {
  const url = new URL(route.request().url());
  const respond = body => route.fulfill({ json: { error: false, body } });
  if (url.pathname === '/preview.png') return route.fulfill({ contentType: 'image/png', body: png });
  if (url.pathname.startsWith('/ajax/illusts/bookmarks/')) {
    const payload = route.request().postDataJSON();
    mutations.push(payload);
    if (payload.illust_id) bookmarks.add(payload.illust_id);
    else bookmarks.delete(payload.bookmark_id.slice(2));
    return respond({ last_bookmark_id: 'b-' + payload.illust_id });
  }
  const detail = url.pathname.match(/^\/ajax\/illust\/(\d+)(\/pages|\/ugoira_meta)?$/);
  if (detail) {
    const [, id, action] = detail;
    if (id === '5') return route.fulfill({ status: 404, json: { error: true } });
    if (action === '/pages') return respond([0, 1, 2].map(i => ({ urls: pageUrls(id, i), width:i ? 3000 : undefined, height:4000 })));
    if (action === '/ugoira_meta') return respond({ originalSrc: 'https://i.pximg.net/work.zip', frames });
    return respond({
      id, title: 'Work ' + id, userName: 'Artist', userId: '7', pageCount: id === '1' ? 3 : 1,
      illustType: id === '3' ? 2 : 0, tags: { tags: ['one, two', 'A&B', '春'].map(tag => ({ tag })) },
      bookmarkData: bookmarks.has(id) ? { id: 'b-' + id } : null, urls: pageUrls(id)
    });
  }
  const cards = url.searchParams.has('empty') ? '' : Array.from({ length: 12 }, (_, i) =>
    `<li><a href="/artworks/${i + 1}"><img src="/preview.png" alt="Title ${i + 1}" width="128"></a></li>`).join('');
  return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
    `<!doctype html><html><head><meta name="csrf-token" content="fixture-token"></head><body>
    <main id="native"><a href="#native">Sign in</a><ul>${cards}</ul><span id="tick"></span></main></body></html>` });
}

async function setup(legacy) {
  prepare(legacy);
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'msedge' }),
    env: {...process.env, LANG: locale.replace('-','_')+'.UTF-8', LC_ALL: locale.replace('-','_')+'.UTF-8', LANGUAGE:locale.split('-')[0]},
    headless: true, locale, viewport: { width: 1320, height: 844 },
    args: ['--lang='+locale, '--accept-lang='+locale+','+locale.split('-')[0], '--disable-extensions-except=' + extension, '--load-extension=' + extension,
      '--no-proxy-server', '--host-resolver-rules=MAP www.pixiv.net ~NOTFOUND, MAP i.pximg.net ~NOTFOUND',
      '--disable-background-networking', '--no-first-run']
  });
  context.setDefaultTimeout(8000);
  await context.route('https://www.pixiv.net/**', pixiv);
  context.on('weberror', event => errors.push(event.error().message));
  const page = context.pages()[0];
  const script = JSON.parse(readFileSync(join(extension, 'manifest.json'))).background.service_worker;
  const matches = worker => worker.url().endsWith('/'+script);
  const worker = context.serviceWorkers().find(matches) || await context.waitForEvent('serviceworker', matches);
  if (!legacy) {
    assert.equal(await worker.evaluate(()=>typeof self.PixivPlusSettings?.seenKey),'function',
      'The new manifest must not reuse the previous worker');
  }
  // Keep Chrome messaging, stream reads, byte validation, caches, and writes
  // intact. Only replace the response source in this temporary worker.
  await worker.evaluate(async ([base64, archive]) => {
    const original = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    const zipBytes = Uint8Array.from(atob(archive), char => char.charCodeAt(0));
    const canvas = new OffscreenCanvas(37,19);
    const brush = canvas.getContext('2d');
    brush.fillStyle = '#2962ff';
    brush.fillRect(0,0,19,19);
    const jpeg = new Uint8Array(await (await canvas.convertToBlob({type:'image/jpeg'})).arrayBuffer());
    self.jpeg = Array.from(jpeg);
    self.requests = [];
    self.fetch = async (url, { method = 'GET' } = {}) => {
      if (new URL(url).host !== 'i.pximg.net') throw new Error('Unexpected request');
      self.requests.push(method + ' ' + url);
      const zip = url.endsWith('.zip');
      const photo = url.includes('.JPG?');
      const bytes = zip ? zipBytes : photo ? jpeg : original;
      const truncate = self.truncateNext && method === 'GET';
      if (truncate) self.truncateNext = false;
      return new Response(method === 'HEAD' ? null : bytes, {
        headers: { 'Content-Type': zip ? 'application/zip' : photo ? 'image/jpeg' : 'image/png', 'Content-Length': bytes.length + (truncate ? 1 : 0) }
      });
    };
  }, [png.toString('base64'), Buffer.from(animation).toString('base64')]);
  return { page, worker, base: worker.url().split('/background/')[0] };
}

async function files(page) {
  return page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('PixivPlus QA', {create:true});
    const result = {};
    for await (const [name, handle] of folder.entries()) {
      const file = await handle.getFile();
      result[name] = file.size;
    }
    return result;
  });
}
async function waitSaved(page, name) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    // Look up the requested target only. Temporary entries can disappear
    // between directory iteration and getFile() during another tab's commit.
    const ready = await page.evaluate(async filename => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('PixivPlus QA');
      try { return (await (await dir.getFileHandle(filename)).getFile()).size > 0; }
      catch (error) { if (error.name !== 'NotFoundError') throw error; return false; }
    }, name);
    if (ready) return;
    const error = await page.locator('.pp-download-status.error,.pp-toast.error').first().textContent({timeout:100}).catch(() => '');
    if (error) throw new Error('Save failed: ' + error);
  }
  assert.fail('Missing ' + name + ' in ' + JSON.stringify(await files(page)));
}
async function seedFolder(page) {
  await page.evaluate(async () => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle('PixivPlus QA', {create:true});
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('pixivplus', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('handles');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('handles', 'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      tx.objectStore('handles').put(directory, 'downloadDir');
    });
    db.close();
  });
}
const imageReady = (page, title) => page.waitForFunction(text => {
  const image = document.getElementById('pixivplus-workbench-host')?.shadowRoot.getElementById('ppw-image');
  return image && !image.hidden && image.complete && image.naturalWidth && image.alt === text;
}, title);
const thumb = (page, id) => page.locator(`.ppw-thumb[data-work-id="${id}"]`);
async function navigation(page, worker) {
  await page.goto(feedUrl + '?empty');
  await page.locator('#native a').click();
  assert.equal(await page.locator('#native').evaluate(node => node.inert), false);
  await worker.evaluate(() => chrome.storage.local.set({workbenchLeftWidth:360}));
  await page.goto('https://www.pixiv.net/artworks/123');
  assert.equal(await page.locator('#pp-panel-host').count(), 0);
  await seedFolder(page);
  await page.evaluate(() => history.pushState({}, '', '/en/bookmark_new_illust.php'));
  await imageReady(page, 'Work 1 - 1');
  assert.equal(await page.locator('#ppw-image').evaluate(el=>getComputedStyle(el).animationName),'none',
    'Visible regular previews should not fade away when page metadata finishes loading');
  assert.equal(await page.locator('.ppw-thumb').count(), 12);
  assert.equal(await page.locator('#pp-panel-host').count(), 0, 'Browsing should not initialize the download queue');
  assert.equal(await page.locator('#native').evaluate(node => node.inert), true);
  await page.evaluate(() => history.pushState({}, '', '/artworks/123'));
  await page.locator('.ppw-shell').waitFor({state: 'hidden'});
  assert.equal(await page.locator('#native').evaluate(node => node.inert), false);
  // Return to the same URL with a different list, then change pages before
  // the native framework has replaced the previous page's anchors.
  await page.evaluate(() => {
    document.querySelector('#native ul').replaceChildren();
    history.pushState({}, '', '/en/bookmark_new_illust.php');
  });
  await page.locator('#native a').click();
  const addLink = id => page.evaluate(id => {
    const link = document.createElement('a');
    link.href = '/artworks/' + id;
    link.textContent = 'Artwork ' + id;
    document.querySelector('#native ul').replaceChildren(link);
  }, id);
  await addLink('21');
  await imageReady(page, 'Work 21 - 1');
  assert.equal(await page.locator('.ppw-thumb').count(), 1);
  await page.evaluate(() => history.pushState({}, '', '?p=2'));
  await page.locator('#native a[href="#native"]').click();
  await addLink('22');
  await imageReady(page, 'Work 22 - 1');
  assert.equal(await page.locator('.ppw-thumb').count(), 1);
  const feedPage = page.locator('#ppw-feed-page');
  assert.equal(await feedPage.inputValue(), '2');
  for (const [value,key] of [['3','Escape'],['1e2','Enter']]) {
    await feedPage.fill(value);
    await feedPage.press(key);
    assert.equal(await feedPage.inputValue(),'2');
    assert.equal(new URL(page.url()).searchParams.get('p'),'2');
  }
  await page.evaluate(() => {
    const item = document.createElement('li');
    const img = document.createElement('img');
    const link = document.createElement('a');
    link.href = '/en/artworks/23';
    link.textContent = 'Separate anchor';
    item.append(img,link);
    document.querySelector('#native ul').append(item);
  });
  await thumb(page,'23').waitFor();
  await page.locator('#native li img').evaluate(img => {
    img.alt = 'Sibling thumbnail';
    img.src = '/preview.png?id=23';
  });
  await page.locator('[data-work-id="23"][aria-label="Sibling thumbnail"] img[src]').waitFor();
  await page.evaluate(() => {
    const native = document.getElementById('native');
    const popup = document.body.appendChild(document.createElement('div'));
    popup.id = 'portal';
    requestAnimationFrame(() => native.append(popup));
  });
  await page.waitForFunction(() => document.querySelector('#native #portal')?.inert === false);
  // Exercise the actual source-card lookup. No CSRF token is available on
  // this page. A separate artwork has a tempting but unrelated control.
  await page.evaluate(() => {
    document.querySelector('meta[name="csrf-token"]').remove();
    for (const id of ['23','22']) {
      const link = document.querySelector('#native a[href$="/artworks/' + id + '"]');
      const card = document.createElement('li');
      link.replaceWith(card);
      const button = document.createElement('button');
      button.setAttribute('aria-label', 'Bookmark');
      button.addEventListener('click', () => fetch('/ajax/illusts/bookmarks/add', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({illust_id:id})
      }));
      card.append(link,button);
    }
  });
  await page.locator('#ppw-bookmark').click();
  await page.locator('#ppw-bookmark.active').waitFor();
  assert.deepEqual([...bookmarks],['22']);
  assert.equal(mutations.length,1);
  bookmarks.clear();
  mutations.length = 0;
  await page.goto(feedUrl);
  await imageReady(page, 'Work 1 - 1');
  await page.evaluate(() => {
    const link = document.createElement('a');
    document.querySelector('#native ul').append(link);
    link.href = '/artworks/13';
    link.setAttribute('aria-label', 'Fresh');
  });
  await thumb(page, '13').waitFor();
  await page.evaluate(() => {
    const link = document.querySelector('[href="/artworks/13"]');
    link.append(document.createElement('img'));
    link.firstChild.alt = 'Fresh image';
    link.firstChild.src = '/preview.png?id=13';
  });
  await page.locator('[data-work-id="13"][aria-label="Fresh image"] img[src]').waitFor();
  await worker.evaluate(async () => {
    const {workbenchSeenWorkIds:ids = []} = await chrome.storage.local.get('workbenchSeenWorkIds');
    await chrome.storage.local.set({workbenchSeenWorkIds: [...ids,'13']});
  });
  await thumb(page,'13').locator('.ppw-unread').waitFor({state:'detached'});
  await worker.evaluate(async () => {
    const {workbenchSeenWorkIds:ids = []} = await chrome.storage.local.get('workbenchSeenWorkIds');
    await chrome.storage.local.set({workbenchSeenWorkIds: ids.filter(id => id !== '13')});
  });
  await thumb(page,'13').locator('.ppw-unread').waitFor({state:'attached'});
  await page.keyboard.press('ArrowRight');
  await imageReady(page, 'Work 1 - 2');
  await page.keyboard.press('j');
  await imageReady(page, 'Work 2 - 1');
  await page.keyboard.press('k');
  await imageReady(page, 'Work 1 - 1');
  await page.keyboard.press('Space');
  await page.locator('.ppw-shell.focus').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.ppw-shell.focus').waitFor({state:'hidden'});
  await thumb(page, '5').click();
  await page.locator('#ppw-error').waitFor();
  assert.equal(await page.locator('#ppw-download-current').isDisabled(), true);
  assert.ok(!(await worker.evaluate(async () => (await chrome.storage.local.get('pp_seen_0')).pp_seen_0)).includes('5'));
  await thumb(page, '1').click();
  await imageReady(page, 'Work 1 - 1');
  const facts = await page.locator('#ppw-facts').textContent();
  assert.match(facts,/48×48/);
  await page.locator('#ppw-bookmark').click();
  await page.locator('#ppw-bookmark.active').waitFor();
  assert.equal(bookmarks.has('1'), true);
  assert.equal(await page.locator('#ppw-facts').textContent(), facts);
  bookmarks.delete('1'); // another view already removed it
  await page.locator('#ppw-bookmark').click();
  await page.locator('#ppw-bookmark.active').waitFor({ state: 'hidden' });
  assert.equal(mutations.length, 1);
  console.log('Passed empty feed, direct/SPA navigation, lazy card updates, read state, shortcuts, failed artwork and stale bookmark.');
}

async function interactions(page, worker) {
  await page.emulateMedia({ reducedMotion:'no-preference' });
  const image = page.locator('#ppw-image');
  const jump = page.locator('#ppw-index');
  assert.equal(await page.locator('#ppw-work-prev').isDisabled(), true);
  assert.equal(await page.locator('#ppw-resizer').getAttribute('aria-valuenow'),'360');
  await jump.fill('３');
  await jump.evaluate(node=>node.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true})));
  assert.equal(await jump.evaluate(node=>node.matches(':focus')),true);
  await jump.press('Enter');
  await imageReady(page,'Work 1 - 3');
  assert.equal(await jump.inputValue(),'3');
  assert.match(await page.locator('#ppw-facts').textContent(),/3000×4000/);
  await jump.fill('98');
  await jump.press('Enter');
  assert.equal(await jump.inputValue(),'3');
  await jump.fill('1');
  await jump.press('Enter');
  await imageReady(page,'Work 1 - 1');
  const search = page.locator('#ppw-search');
  await page.keyboard.press('/');
  assert.equal(await search.evaluate(node=>node.matches(':focus')), true);
  await search.fill('zzzzz');
  await page.locator('#ppw-empty').waitFor();
  assert.equal(await page.locator('.ppw-thumb:visible').count(), 0);
  await search.fill('artist');
  assert.ok(await page.locator('.ppw-thumb:visible').count() >= 1);
  await search.fill('Fresh image');
  assert.equal(await page.locator('.ppw-thumb:visible').count(), 1);
  await page.locator('#ppw-batch-toggle').click();
  assert.equal(await page.locator('.ppw-thumb.batch-selected').count(),0);
  assert.equal(await page.locator('#ppw-batch-download').isDisabled(),true);
  await page.keyboard.press('Escape');
  await search.focus();
  await search.press('Escape');
  assert.equal(await search.inputValue(), '');
  await search.press('Escape');
  assert.equal(await search.evaluate(node=>node.matches(':focus')), false);
  const filter = page.locator('#ppw-filter');
  assert.equal(await filter.locator('option').first().textContent(),locale.startsWith('zh')?'全部作品':'All');
  await filter.selectOption('unread');
  assert.equal(await thumb(page,'2').isVisible(),false);
  await page.locator('#ppw-work-next').click();
  await imageReady(page,'Work 3 - 1');
  assert.equal(Number(await page.locator('#ppw-count').textContent()),await page.locator('.ppw-thumb:visible').count());
  await filter.selectOption('all');
  await thumb(page, '1').click();
  await imageReady(page, 'Work 1 - 1');
  await page.keyboard.press('?');
  await page.locator('#ppw-help .pop').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#ppw-tags summary').click();
  await page.locator('#ppw-tags .pop').waitFor();
  assert.match(await page.locator('#ppw-tags .pop').textContent(), /#one, two.*#A&B.*#春/);
  await page.keyboard.press('Escape');
  assert.equal(await image.evaluate(node=>getComputedStyle(node).animationName),'reveal');
  await image.dblclick();
  const zoom = page.locator('#ppw-zoom-reset');
  assert.equal(await zoom.textContent(),'200%');
  assert.ok(await image.evaluate(node=>parseFloat(getComputedStyle(node).transitionDuration)>0));
  const box = await image.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(20,25,{steps:5});
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const pan = await image.evaluate(async node=>{
    await new Promise(requestAnimationFrame);
    const matrix = new DOMMatrix(getComputedStyle(node).transform);
    return {x:matrix.e,y:matrix.f,width:node.offsetWidth,height:node.offsetHeight};
  });
  assert.ok(pan.x<0 && pan.y<0 && pan.x>=-pan.width/2 && pan.y>=-pan.height/2,'Pan remains within the scaled image');
  await zoom.click();
  assert.equal(await zoom.textContent(),'100%');
  await image.evaluate(async node=>{
    // Anchor to a point on the settled image, independently of frame rate.
    await Promise.all(node.getAnimations().map(animation=>animation.finished));
    const r=node.getBoundingClientRect();
    node.dispatchEvent(new WheelEvent('wheel',{deltaY:-120,clientX:r.left+r.width*.75,clientY:r.top+r.height*.75,bubbles:true,cancelable:true}));
  });
  const [anchored,transition] = await image.evaluate(node=>[new DOMMatrix(getComputedStyle(node).transform).e,getComputedStyle(node).transitionDuration]);
  assert.ok(anchored<0,'Wheel zoom is anchored to the cursor');
  assert.equal(transition,'0s','Continuous gestures must not wait for easing');
  await zoom.click();
  await page.emulateMedia({reducedMotion:'reduce',colorScheme:'dark'});
  assert.deepEqual(await image.evaluate(node=>[getComputedStyle(node).animationName,getComputedStyle(node).transitionDuration]),['none','0s']);
  const swipe = (dx,dy,cancel=false) => image.evaluate((node,[x,y,cancel])=>{
    for (const [type,clientX,clientY] of [['pointerdown',150,150],[cancel?'pointercancel':'pointerup',150+x,150+y]]) {
      node.dispatchEvent(new PointerEvent(type,{pointerType:'touch',isPrimary:true,clientX,clientY,bubbles:true,pointerId:9}));
    }
  },[dx,dy,cancel]);
  await swipe(-66,0,true);
  assert.equal(await image.getAttribute('alt'),'Work 1 - 1');
  await swipe(-66,0);
  await imageReady(page,'Work 1 - 2');
  await swipe(62,0);
  await imageReady(page,'Work 1 - 1');
  await swipe(4,-82);
  await imageReady(page,'Work 2 - 1');
  await swipe(4,74);
  await imageReady(page,'Work 1 - 1');
  await worker.evaluate(()=>chrome.storage.local.set({multiDownloadDefault:'all'}));
  const all = page.locator('#ppw-download-all');
  await all.filter({hasText:/Download all pages|下载全部页面/}).waitFor();
  await worker.evaluate(()=>chrome.storage.local.set({multiDownloadDefault:'ask'}));
  await all.filter({hasText:/Choose pages|选择页码/}).waitFor();
  await page.emulateMedia({reducedMotion:'no-preference',colorScheme:'light'});
  console.log('Passed search, tags, shortcuts, zoom anchoring, pan limits, reduced motion, touch gestures and page modes.');
}

async function largeFeed(page,worker) {
  await page.goto(feedUrl);
  await imageReady(page,'Work 1 - 1');
  await page.evaluate(()=>{
    const cards = document.createDocumentFragment();
    for (let id=13; id<=320; id++) {
      const anchor = document.createElement('a');
      anchor.href='/artworks/'+id;
      const image = document.createElement('img');
      image.src='/preview.png';
      image.alt='Landscape '+id;
      anchor.append(image);
      cards.append(anchor);
    }
    document.querySelector('ul').append(cards);
  });
  const last = thumb(page,'320');
  await last.waitFor({state:'attached'});
  assert.equal(await last.locator('img').count(),0);
  assert.ok(await page.locator('.ppw-thumb img').count()<=42);
  await last.scrollIntoViewIfNeeded();
  await last.locator('img').waitFor();
  await last.click();
  await imageReady(page,'Work 320 - 1');
  assert.equal(await page.locator('#ppw-work-next').isDisabled(), true);
  const key = await worker.evaluate(()=>PixivPlusSettings.seenKey('320'));
  assert.ok((await worker.evaluate(async key => (await chrome.storage.local.get(key))[key],key))?.includes('320'));
  await thumb(page,'1').scrollIntoViewIfNeeded();
  await last.locator('img').waitFor({state:'detached'});
  await page.keyboard.press('k');
  await imageReady(page,'Work 319 - 1');
  await last.locator('img').waitFor();
  assert.equal(await last.locator('.ppw-unread').count(),0);
  // The user may click a slow item twice, then move on before it loads.
  const slow = 'https://www.pixiv.net/ajax/illust/310';
  const gate = Promise.withResolvers();
  let slowRequests = 0;
  const delayed = async route => {
    slowRequests++;
    await gate.promise;
    await pixiv(route).catch(()=>{}); // The first selection may already be cancelled.
  };
  await page.route(slow,delayed);
  try {
    const waiting = page.waitForRequest(slow);
    await thumb(page,'310').click();
    await waiting;
    await thumb(page,'310').click();
    await thumb(page,'307').click();
    await imageReady(page,'Work 307 - 1');
  } finally {
    gate.resolve();
    await page.unroute(slow,delayed);
  }
  assert.equal(slowRequests,1);
  const target = 'https://www.pixiv.net/ajax/illust/300';
  await page.route(target, route=>route.fulfill({status:503,json:{error:true}}),{times:1});
  await thumb(page,'300').click();
  await page.locator('#ppw-retry').click();
  await imageReady(page,'Work 300 - 1');
  assert.equal(await thumb(page,'310').locator('.ppw-unread').count(),1);
  await page.locator('#ppw-batch-toggle').click();
  await thumb(page,'1').click({modifiers:['Shift']});
  assert.equal(await page.locator('.ppw-thumb.batch-selected').count(),300);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.ppw-thumb.batch-selected').count(),0);
  console.log('Passed recycling, read state, offscreen and rapid navigation, retry and range selection on 320 artworks.');
}


async function downloads(page, worker) {
  await page.locator('#ppw-download-all').click();
  await page.locator('#pp-selector-container').waitFor();
  assert.equal((await page.locator('#pp-btn-download-selected').textContent()).trim(),locale.startsWith('zh')?'下载所选页面':'Download Selected');
  await page.locator('.pp-selector-detail').first().filter({hasText:/预览 48×48|Preview 48×48/}).waitFor();
  assert.equal(await page.locator('.pp-selector-detail').nth(1).textContent(),'3000×4000');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await page.locator('#pp-btn-download-selected').evaluate(el => el.matches(':focus')));
  await page.keyboard.press('Tab');
  assert.ok(await page.locator('#pp-btn-select-all').evaluate(el => el.matches(':focus')));
  await page.locator('#pp-btn-deselect-all').click();
  assert.equal(await page.locator('#pp-btn-download-selected').isDisabled(), true);
  await page.locator('.pp-selector-check').nth(1).click();
  await page.locator('#pp-btn-download-selected').click();
  await waitSaved(page, 'Artist-Work 1-1_p1.png');
  assert.deepEqual(Object.keys(await files(page)), ['Artist-Work 1-1_p1.png']);
  const saved = await page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('PixivPlus QA', {create:true});
    const file = await (await folder.getFileHandle('Artist-Work 1-1_p1.png')).getFile();
    const bitmap = await createImageBitmap(file);
    return [bitmap.width, bitmap.height, (await file.text()).includes('<rdf:li>one, two</rdf:li><rdf:li>A&amp;B</rdf:li>')];
  });
  assert.deepEqual(saved, [48,48,true]);
  await page.locator('#ppw-page-next').click();
  await imageReady(page, 'Work 1 - 2');
  await worker.evaluate(() => chrome.storage.local.set({ duplicatePolicy: 'rename' }));
  await page.locator('#ppw-download-current').click();
  await waitSaved(page, 'Artist-Work 1-1_p1 (2).png');
  assert.equal(await worker.evaluate(() => self.requests.filter(url => url.startsWith('GET ') && url.includes('1_p1.')).length), 1);
  await thumb(page, '3').click();
  await imageReady(page, 'Work 3 - 1');
  await page.locator('#ppw-download-current').click();
  await waitSaved(page, 'Artist-Work 3-3.frames.json');
  const pair = await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('PixivPlus QA', {create:true});
    const file = async name => (await dir.getFileHandle('Artist-Work 3-3.' + name)).getFile();
    const zip = await file('zip');
    const digest = await crypto.subtle.digest('SHA-256',await zip.arrayBuffer());
    return [zip.size, Array.from(new Uint8Array(digest)), JSON.parse(await (await file('frames.json')).text())];
  });
  assert.deepEqual(pair, [animation.length, Array.from(createHash('sha256').update(animation).digest()), { illustId:'3', frames }]);
  await page.locator('#ppw-downloads').click();
  await page.locator('#pp-show-more').click();
  await page.locator('#pp-history-close').waitFor();
  await page.locator('.pp-history-card').nth(2).waitFor();
  assert.equal(await page.locator('.pp-history-card').count(), 3);
  const link = page.locator('.pp-history-card').first();
  assert.equal(await link.getAttribute('href'),'https://www.pixiv.net/artworks/3');
  const retained = await link.elementHandle();
  await worker.evaluate(() => chrome.storage.local.get('pp_download_history').then(({pp_download_history}) =>
    chrome.storage.local.set({pp_download_history:[{id:'next',filename:'new.png',state:'complete',workId:'user text'},...pp_download_history]})));
  await page.locator('.pp-history-card').nth(3).waitFor();
  assert.equal(await link.getAttribute('href'),null);
  assert.equal(await retained.evaluate(node=>node.isConnected),true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#pp-show-more').evaluate(el => el.matches(':focus')), true);
  assert.equal(await page.locator('.pp-history-card').count(), 0);
  console.log('Passed page selection, OPFS writes, PNG decode and tags, rename, cache reuse, 5 MiB stream, sidecar and history focus.');
}

async function layout(page) {
  for (const width of [320, 375, 480, 760, 900, 930, 1100, 1440]) {
    await page.setViewportSize({width, height: 720});
    const covered = await page.evaluate(async () => {
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const root = document.getElementById('pixivplus-workbench-host').shadowRoot;
      const missing = [];
      const image = root.getElementById('ppw-image').getBoundingClientRect();
      if (!image.height || !image.width) missing.push('image');
      for (const node of root.querySelectorAll('header a,button:not(.ppw-thumb),input,select')) {
        const rect = node.getBoundingClientRect();
        if (!rect.width) continue;
        const x = rect.left + rect.width/2, y = rect.top + rect.height/2;
        if (!node.contains(root.elementFromPoint(x,y))) missing.push(node.id || node.className);
      }
      const boxes = Array.from(root.querySelectorAll('.ppw-thumb:not([hidden])'), node => node.getBoundingClientRect());
      for (const [index, box] of boxes.entries()) {
        if (box.width < 32 || Math.abs(box.height-box.width) > 1) missing.push('Non-square row ' + index);
        const next = boxes[index+1];
        if (next && next.left < box.right && next.top < box.bottom) missing.push('Overlapping thumbnails ' + index);
      }
      return missing;
    });
    assert.deepEqual(covered, [], 'Obscured at ' + width + 'px: ' + covered.join(', '));
  }
  await page.locator('#ppw-focus').click();
  await page.locator('.ppw-shell.focus').waitFor();
  await page.locator('#ppw-focus').click();
  await page.locator('.ppw-shell.focus').waitFor({state:'hidden'});
  console.log('Passed image visibility and control hit testing at 8 widths from 320 to 1440 px.');
}

async function settings(page, base, worker) {
  const opened = context.waitForEvent('page');
  await worker.evaluate(() => chrome.runtime.openOptionsPage());
  const options = await opened;
  await options.locator('body.full-page #tab-files').click();
  assert.equal(options.url(), base + '/popup/popup.html?view=page#files');
  const field = options.locator('#filenameTemplate');
  await field.fill('{invalid}');
  await options.locator('#filename-error').waitFor();
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('filenameTemplate')).filenameTemplate), undefined);
  await field.evaluate(node=>{
    node.dispatchEvent(new CompositionEvent('compositionstart'));
    node.value = '青山-{id}';
    node.dispatchEvent(new InputEvent('input', {isComposing:true}));
  });
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('filenameTemplate')).filenameTemplate), undefined);
  await field.evaluate(node=>node.dispatchEvent(new CompositionEvent('compositionend')));
  await options.locator('.status[data-state="saved"]').waitFor();
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('filenameTemplate')).filenameTemplate), '青山-{id}');
  await options.evaluate(()=>{
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (message,reply) => {
      if (message.type !== 'saveSettings') return send(message,reply);
      chrome.runtime.sendMessage = send;
      reply({error:'Simulated write failure'});
    };
  });
  await field.fill('{id}-{title}');
  await options.locator('#filename-error').filter({hasText:'Enter'}).waitFor();
  await field.blur();
  assert.equal(await field.inputValue(),'{id}-{title}');
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('filenameTemplate')).filenameTemplate), '青山-{id}');
  await field.press('Enter');
  await options.locator('#filename-error').waitFor({state:'hidden'});
  await options.locator('.status[data-state="saved"]').waitFor();
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get('filenameTemplate')).filenameTemplate), '{id}-{title}');
  await options.reload();
  await field.waitFor();
  assert.equal(await field.inputValue(), '{id}-{title}');
  await field.focus();
  await worker.evaluate(() => chrome.storage.local.set({filenameTemplate:'{artist}-{id}'}));
  await field.blur();
  await options.waitForFunction(() => document.querySelector('#filenameTemplate').value === '{artist}-{id}');
  await field.fill('{id}-{title}');
  await options.locator('.status[data-state="saved"]').waitFor();
  await options.locator('#tab-browse').click();
  await options.locator('input[name=workbenchDensity][value=compact]').check();
  await page.locator('.ppw-shell[data-density=compact]').waitFor();
  await options.locator('#tab-downloads').click();
  await options.locator('#downloadConcurrency').selectOption('1');
  await options.locator('#duplicatePolicy').selectOption('overwrite');
  await options.locator('#overwrite-warning').waitFor();
  await options.locator('#duplicatePolicy').selectOption('skip');
  await options.locator('#overwrite-warning').waitFor({state:'hidden'});
  await options.locator('.status[data-state="saved"]').waitFor();
  await options.close();
  await page.bringToFront();
  console.log('Passed IME, unsaved draft retry, settings persistence, density synchronization and overwrite warning.');
}

async function queue(page, worker) {
  await page.locator('#pp-panel-pause').click();
  await thumb(page, '2').click();
  await imageReady(page, 'Work 2 - 1');
  await page.locator('#ppw-download-current').click();
  await page.locator('.pp-download-item[data-state=queued]').waitFor();
  await page.locator('#pp-panel-cancel-all').click();
  await page.locator('.pp-download-item[data-state=queued]').waitFor({state:'detached'});
  assert.equal((await files(page))['2-Work 2.png'], undefined);
  await page.locator('#pp-panel-pause').click();
  await page.locator('#ppw-download-current').click();
  await waitSaved(page, '2-Work 2.png');
  await page.locator('#ppw-download-current').click();
  await page.locator('.pp-toast.warning').first().waitFor();
  assert.equal(await worker.evaluate(() => self.requests.filter(url => url.startsWith('GET ') && url.includes('/2_p0.')).length), 1);
  await page.locator('#pp-queue-toggle').click();
  await page.locator('#ppw-batch-toggle').click();
  await thumb(page, '4').click({ modifiers: ['Shift'] });
  assert.equal(await page.locator('.ppw-thumb.batch-selected').count(), 3);
  assert.equal(await thumb(page, '3').getAttribute('aria-pressed'), 'true');
  await thumb(page,'3').click();
  assert.equal(await thumb(page,'3').getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  await page.locator('#ppw-batch-bar').waitFor({ state: 'hidden' });
  // A batch can spend seconds on metadata before a single job exists.
  const details = 'https://www.pixiv.net/ajax/illust/10';
  const gate = Promise.withResolvers();
  await page.route(details,async route=>{
    await gate.promise;
    await pixiv(route).catch(()=>{});
  },{times:1});
  try {
    await page.locator('#ppw-batch-toggle').click();
    await thumb(page,'2').click();
    await thumb(page,'10').click();
    assert.equal(await page.locator('.ppw-thumb.batch-selected').count(),1);
    const waiting = page.waitForRequest(details);
    await page.locator('#ppw-batch-download').click();
    await waiting;
    await page.locator('#ppw-downloads').click();
    assert.equal(await page.locator('#pp-panel-count').textContent(),'');
    await page.locator('#pp-panel-cancel-all').click();
    await page.locator('#pp-panel-cancel-all').waitFor({state:'hidden'});
    await page.locator('#pp-panel-close').click();
  } finally { gate.resolve(); }
  assert.equal((await files(page))['10-Work 10.png'],undefined);
  assert.equal(await worker.evaluate(()=>self.requests.some(url=>url.includes('/10_p0.'))),false);
  console.log('Passed pause, early batch cancellation, resume, skip and Shift selection.');
}

async function jpegAndRetry(page, worker) {
  await thumb(page,'12').click();
  await imageReady(page,'Work 12 - 1');
  await worker.evaluate(() => { self.truncateNext = true; });
  await page.locator('#ppw-download-current').click();
  await page.locator('#pp-inline-status.error').waitFor();
  assert.equal(await page.locator('.pp-download-item').count(), 0, 'Collapsed jobs do not create rows');
  assert.equal((await files(page))['12-Work 12.jpg'],undefined);
  await page.locator('#ppw-downloads').click();
  await page.locator('.pp-dl-retry:visible').click();
  await page.locator('.pp-download-item[data-state=interrupted]').waitFor({state:'detached'});
  await waitSaved(page,'12-Work 12.jpg');
  await worker.evaluate(() => chrome.storage.local.set({embedTags:false,duplicatePolicy:'rename'}));
  await page.locator('#ppw-download-current').click();
  await waitSaved(page,'12-Work 12 (2).jpg');
  const actual = await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('PixivPlus QA');
    const photo = async name => (await dir.getFileHandle(name)).getFile();
    const tagged = await photo('12-Work 12.jpg');
    const clean = await photo('12-Work 12 (2).jpg');
    const decode = async file => {
      const image = await createImageBitmap(file);
      const ctx = new OffscreenCanvas(image.width,image.height).getContext('2d');
      ctx.drawImage(image,0,0);
      return [image.width,image.height,Array.from(ctx.getImageData(0,0,image.width,image.height).data)];
    };
    const a = await decode(tagged), b = await decode(clean);
    return [(await tagged.text()).includes('A&amp;B'),a[0],a[1],JSON.stringify(a) === JSON.stringify(b),
      Array.from(new Uint8Array(await clean.arrayBuffer()))];
  });
  assert.deepEqual(actual,[true,37,19,true,await worker.evaluate(() => self.jpeg)]);
  assert.equal(await worker.evaluate(() => self.requests.filter(url => url.startsWith('GET ') && url.includes('/12_p0.')).length),2);
  await worker.evaluate(() => chrome.storage.local.set({embedTags:true,duplicatePolicy:'skip'}));
  await page.locator('#pp-queue-toggle').click();
  console.log('Passed truncated transfer rejection, retry, JPEG pixel equality, tag toggle and byte-identical original.');
}

async function sharedFolder(page, worker, base) {
  const second = await context.newPage();
  await second.goto(feedUrl);
  await imageReady(second, 'Work 1 - 1');
  const change = async policy => {
    await worker.evaluate(value => chrome.storage.local.set({duplicatePolicy:value}), policy);
  };
  async function simultaneous(id, policy) {
    await change(policy);
    await Promise.all([page, second].map(async tab => {
      await thumb(tab, id).click();
      await imageReady(tab, `Work ${id} - 1`);
    }));
    await Promise.all([page, second].map(tab => tab.locator('#ppw-download-current').click()));
    await waitSaved(page, `${id}-Work ${id}.png`);
    if (policy === 'rename') await waitSaved(page, `${id}-Work ${id} (2).png`);
    for (const tab of [page,second]) {
      await tab.waitForFunction(() => {
        const root = document.getElementById('pp-panel-host').shadowRoot;
        return !root.getElementById('pp-panel-count').textContent;
      });
    }
    for (const tab of [page, second]) {
      assert.equal(await tab.locator('#pp-inline-status.error').count(), 0);
    }
    const names = Object.keys(await files(page)).filter(key => key.startsWith(id+'-'));
    assert.equal(names.length, policy === 'rename' ? 2 : 1);
  }
  await simultaneous('4','rename');
  await simultaneous('6','skip');
  await simultaneous('7','overwrite');
  await change('skip');
  const options = await context.newPage();
  await options.goto(base + '/popup/popup.html?view=page#downloads');
  const forget = options.locator('.folder-actions button').last();
  await options.getByText('PixivPlus QA', {exact:true}).waitFor();
  const before = await files(page);
  await forget.click();
  await options.locator('.folder-name').filter({ hasNotText: 'PixivPlus QA' }).waitFor();
  await Promise.all([page, second].map(tab => tab.waitForFunction(() => {
    const text = document.getElementById('pp-panel-host').shadowRoot.getElementById('pp-choose-folder').textContent;
    return !text.includes('PixivPlus QA');
  })));
  assert.deepEqual(await files(second), before);
  await options.close();
  await second.close();
  console.log('Passed simultaneous two-tab rename, skip and overwrite, then forgot the folder without deleting its files.');
}

// An actual mouse drag into a separate document can differ from a scripted
// DataTransfer. Let the receiving browser pick a name, but verify every byte.
async function dragIntoFrame(page) {
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.id = 'pp-test-drop';
    frame.style.cssText='position:fixed;left:16px;top:120px;width:185px;height:180px;z-index:2147483647';
    document.documentElement.append(frame);
    const doc = frame.contentDocument;
    doc.addEventListener('dragover',event=>{
      event.preventDefault();
      event.dataTransfer.dropEffect='copy';
    });
    doc.addEventListener('drop', async event=>{
      event.preventDefault();
      const file = event.dataTransfer.files[0];
      window.receivedDrop = {trusted:event.isTrusted, url:event.dataTransfer.getData('text/uri-list'),
        bytes:file ? [...new Uint8Array(await file.arrayBuffer())] : []};
    });
  });
  // Playwright's intercept-and-replay drag path drops in-memory File items.
  // Drive native pointer input directly so Chromium delivers the full payload.
  const input = await page.context().newCDPSession(page);
  try {
    const image = page.locator('#ppw-image');
    for (const scale of [1,2]) {
      if (scale === 2) await image.dblclick();
      const from = await image.evaluate(async node=>{
        await Promise.all(node.getAnimations().map(a=>a.finished));
        const box = node.getBoundingClientRect();
        return [box.x+box.width/2,box.y+box.height/2];
      });
      await page.evaluate(()=>{window.receivedDrop=null;});
      const send = (type,x,y,buttons) => input.send('Input.dispatchMouseEvent',{
        type, x, y, buttons, button:'left', clickCount:type==='mouseMoved'?0:1
      });
      await send('mouseMoved',...from,0);
      await send('mousePressed',...from,1);
      for(let i=1;i<=22;i++){
        await send('mouseMoved',from[0]+(100-from[0])*i/22,from[1]+(200-from[1])*i/22,1);
        await page.evaluate(()=>new Promise(requestAnimationFrame));
      }
      await send('mouseMoved',105,206,1);
      await send('mouseReleased',105,206,0);
      await page.waitForFunction(()=>window.receivedDrop);
      const {trusted,url,bytes} = await page.evaluate(()=>window.receivedDrop);
      assert.equal(trusted,true);
      assert.equal(url,pageUrls('1').original);
      assert.deepEqual(Buffer.from(bytes),png,'Wrong cross-document drop at '+scale+'×');
    }
    await page.locator('#ppw-zoom-reset').click();
    console.log('Passed native cross-document drag at fit and 2×, including the URL and identical cached bytes.');
  } finally {
    await input.detach();
    await page.evaluate(()=>{document.querySelector('#pp-test-drop').remove();delete window.receivedDrop;});
  }
}

async function automaticPreload(page, worker) {
  await page.bringToFront();
  await worker.evaluate(() => chrome.storage.local.set({workbenchPreloadOriginals:true}));
  const pause = page.locator('#ppw-load-originals[data-i=pause]');
  await pause.click();
  const resume = page.locator('#ppw-load-originals[data-i=play]');
  await resume.waitFor();
  assert.equal(await page.locator('.ppw-thumb[data-original-state=loading]').count(),0);
  assert.equal(await worker.evaluate(async ()=>(await chrome.storage.local.get('workbenchPreloadOriginals')).workbenchPreloadOriginals),true);
  await resume.click();
  await page.locator('#ppw-load-originals[data-i=check]').waitFor({timeout:18000});
  const completed = page.locator('.ppw-thumb[data-original-state="cached"]');
  assert.equal(await completed.count(),12);
  assert.equal(await thumb(page,'5').getAttribute('data-original-state'),'failed');
  await thumb(page,'1').click();
  await imageReady(page,'Work 1 - 1');
  assert.match(await page.locator('#ppw-image').getAttribute('src'),/^blob:/);
  const requests = () => worker.evaluate(() => self.requests.length);
  const before = await requests();
  const payload = await page.locator('#ppw-image').evaluate(el => {
    const dataTransfer = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragstart', { dataTransfer, bubbles:true, cancelable:true }));
    const file = dataTransfer.files[0];
    const result = [dataTransfer.getData('text/uri-list'), file?.name, file?.size, dataTransfer.getData('DownloadURL')];
    el.dispatchEvent(new DragEvent('dragend', { dataTransfer, bubbles:true }));
    return result;
  });
  await dragIntoFrame(page);
  assert.deepEqual(payload.slice(0,3), [pageUrls('1').original,'1-Work 1_p0.png',png.length]);
  assert.match(payload[3], /^image\/png:1-Work 1_p0\.png:blob:/);
  await page.evaluate(() => {
    const tick = document.querySelector('#tick');
    for (let i=0; i<200; i++) tick.textContent = String(i);
  });
  await worker.evaluate(() => chrome.storage.local.set({workbenchPreloadOriginals:false}));
  await page.locator('#ppw-page-next').click();
  await imageReady(page, 'Work 1 - 2');
  await page.locator('#ppw-page-next').click();
  await imageReady(page, 'Work 1 - 3');
  assert.equal(await requests(), before);
  console.log('Passed full-feed preload, first-page cache states, failed item isolation and disabling automatic loading.');
}

async function verifyUpgrade() {
  const old = await setup(process.argv[4] || join(root,'dist/pixiv-plus-2.4.0.zip'));
  const from = await old.worker.evaluate(()=>chrome.runtime.getManifest().version);
  const settings = {
    filenameTemplate:'{id}-{title}', workbenchLeftWidth:370, workbenchDensity:'filmstrip',
    duplicatePolicy:'rename', workbenchPreloadOriginals:false, embedTags:false,
    workbenchSeenWorkIds:['1',4,'100000000'],
    pp_download_history:[{id:'legacy',state:'complete',workId:'4',filename:'legacy.png',timestamp:10}]
  };
  await old.worker.evaluate(data=>chrome.storage.local.set(data),settings);
  await old.page.goto('https://www.pixiv.net/artworks/1');
  await seedFolder(old.page);
  await old.page.evaluate(async()=>{
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('PixivPlus QA');
    const out = await (await dir.getFileHandle('1-Work 1_p0.png',{create:true})).createWritable();
    await out.write('keep');
    await out.close();
  });
  await context.close();
  rmSync(extension,{recursive:true,maxRetries:3});
  const {page,worker,base} = await setup();
  assert.equal(base,old.base,'The extension ID must be stable across upgrades');
  const to = await worker.evaluate(()=>chrome.runtime.getManifest().version);
  assert.equal(to,JSON.parse(readFileSync(join(root,'manifest.json'))).version);
  assert.deepEqual(await worker.evaluate(keys=>chrome.storage.local.get(keys),Object.keys(settings)),settings);
  await page.goto(feedUrl);
  await imageReady(page,'Work 1 - 1');
  await page.locator('.ppw-shell[data-density=filmstrip]').waitFor();
  assert.equal(await page.locator('#ppw-filter option').first().textContent(),locale.startsWith('zh')?'全部作品':'All');
  assert.equal(await page.locator('#ppw-resizer').getAttribute('aria-valuenow'),'370');
  assert.equal(await thumb(page,'4').locator('.ppw-unread').count(),0);
  await page.locator('#ppw-download-current').click();
  await waitSaved(page,'1-Work 1_p0 (2).png');
  assert.deepEqual(await files(page),{'1-Work 1_p0.png':4,'1-Work 1_p0 (2).png':png.length});
  await page.locator('#ppw-downloads').click();
  await page.locator('#pp-show-more').filter({hasText:'(2)'}).click();
  await page.locator('.pp-history-card').filter({hasText:'legacy.png'}).waitFor();
  await page.keyboard.press('Escape');
  await thumb(page,'2').click();
  await imageReady(page,'Work 2 - 1');
  await page.waitForFunction(()=>!document.getElementById('pixivplus-workbench-host').shadowRoot
    .querySelector('[data-work-id="2"] .ppw-unread'));
  await context.close();
  const again = await setup();
  assert.equal(again.base,base);
  const data = await again.worker.evaluate(()=>chrome.storage.local.get(null));
  assert.deepEqual(data.workbenchSeenWorkIds,settings.workbenchSeenWorkIds);
  assert.deepEqual(data.pp_seen_0,['2']);
  assert.equal(data.pp_download_history.length,2);
  await again.page.goto(feedUrl);
  await imageReady(again.page,'Work 1 - 1');
  assert.equal(await thumb(again.page,'2').locator('.ppw-unread').count(),0);
  await again.page.locator('#ppw-downloads').click();
  await again.page.locator('#pp-choose-folder').filter({hasText:'PixivPlus QA'}).waitFor();
  console.log('Passed '+from+' to '+to+' upgrade, retained settings, legacy and new read marks, history, first-click rename, folder and restart.');
}

async function homeLink(page) {
  const url = 'https://www.pixiv.net/';
  const count = context.pages().length;
  const home = page.locator('#ppw-home');
  for (const action of ['wordmark','icon','keyboard']) {
    await page.setViewportSize({width:action === 'icon' ? 320 : 1320,height:740});
    if (action !== 'wordmark') await page.goto(feedUrl);
    await home.waitFor();
    assert.equal(await home.getAttribute('title'),locale.startsWith('zh') ? '返回 Pixiv 首页' : 'Back to Pixiv home');
    assert.equal(await home.getAttribute('href'),url);
    if (action === 'icon') await home.locator('svg').click();
    else if (action === 'keyboard') {
      await imageReady(page,'Work 1 - 1');
      await home.press('Enter');
    } else {
      const rect = await home.boundingBox();
      assert.ok(rect.width > 65);
      await page.mouse.click(rect.x + rect.width - 12,rect.y + rect.height / 2);
    }
    await page.waitForURL(url);
    assert.equal(context.pages().length,count);
    assert.equal(await page.locator('#pixivplus-workbench-host').count(),0);
  }
  console.log('Home link passed for wordmark, narrow icon and Enter in the current tab');
}

async function regressions() {
  const { page, worker, base } = await setup();
  await navigation(page, worker);
  await layout(page);
  await interactions(page,worker);
  await downloads(page, worker);
  await settings(page, base, worker);
  await queue(page, worker);
  await jpegAndRetry(page, worker);
  await sharedFolder(page, worker, base);
  await automaticPreload(page, worker);
  await worker.evaluate(()=>chrome.storage.local.set({workbenchPreloadOriginals:false}));
  await largeFeed(page,worker);
  await homeLink(page);
}

try {
  if (upgrade) await verifyUpgrade();
  else await regressions();
  assert.deepEqual(errors, []);
  console.log('Browser checks passed in ' + context.browser().version() + ' (' + locale + ')');
} finally {
  try { await context?.close(); }
  finally { rmSync(temp, { recursive: true, force: true, maxRetries: 3 }); }
}
