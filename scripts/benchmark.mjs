// Run the same workload against this checkout or an extracted source tree.
// Network is intercepted before navigation. No profile, account or user files.
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { platform } from 'node:os';
import assert from 'node:assert/strict';

const root = resolve(process.argv[2] || resolve(import.meta.dirname, '..'));
const read = path => readFileSync(resolve(root, path), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const scripts = manifest.content_scripts.find(entry => entry.js.includes('content/workbench.js'))?.js
  || manifest.web_accessible_resources[0].resources.filter(name => name.endsWith('.js'));
const browser = await chromium.launch(process.env.CHROMIUM_PATH
  ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'msedge' });
async function run(withControls) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => route.fulfill({
    headers: {'cross-origin-opener-policy':'same-origin', 'cross-origin-embedder-policy':'require-corp'},
    contentType: 'text/html', body: '<main><div id="tick"></div><ul></ul></main>'
  }));
  await page.goto('https://www.pixiv.net/bookmark_new_illust.php');
  await page.evaluate(withControls => {
    if (!crossOriginIsolated) throw new Error('High-resolution performance timer unavailable');
    window.chrome = {
      i18n: { getUILanguage: () => 'zh-CN', getMessage: () => '' },
      runtime: { onMessage: {addListener(){}}, sendMessage: (_, cb) => cb?.({ ok: true }) },
      storage: {local: {get: (initial, cb) => cb(initial), set: (_, cb) => cb?.()}, onChanged: {addListener(){}}}
    };
    // Keep API latency and image decodes out of DOM timings.
    window.fetch = () => new Promise(() => {});
    const list = document.querySelector('ul');
    window.addCard = id => {
      const card = document.createElement('li');
      const link = document.createElement('a');
      link.href = '/artworks/' + id;
      const img = document.createElement('img');
      img.alt = 'Artwork ' + id;
      link.append(img);
      card.append(link);
      if (withControls) {
        const artist = document.createElement('a');
        artist.href = '/users/' + (id + 1000);
        artist.textContent = 'Artist ' + id;
        const button = document.createElement('button');
        button.setAttribute('aria-label','Bookmark');
        card.append(artist, button);
      }
      list.append(card);
    };
    for (let i = 1; i <= 240; i++) addCard(i);
    // Measure script time in observer callbacks and scheduled animation frames,
    // separately from the time waiting for the next frame.
    const frame = window.requestAnimationFrame.bind(window), Observer = MutationObserver;
    window.timeSpent = 0;
    const measure = fn => (...args) => {
      const start = performance.now();
      try { return fn(...args); } finally { window.timeSpent += performance.now() - start; }
    };
    window.MutationObserver = class extends Observer { constructor(fn) { super(measure(fn)); } };
    window.requestAnimationFrame = fn => frame(measure(fn));
    window.frame = () => new Promise(done => frame(() => frame(done)));
  }, withControls);
  for (const script of manifest.web_accessible_resources?.length > 1
    ? manifest.web_accessible_resources.flatMap(group => group.resources) : scripts) {
    let code = read(script);
    // Expose just the private functions measured, without a production API.
    if (script.endsWith('workbench.js')) code = code.replace('  window.PixivPlusWorkbench = {', '  window.scan = scanDocument;\n  window.PixivPlusWorkbench = {');
    if (script.endsWith('bookmark-download.js')) code = code.replace('  window.PixivPlusDownload = {', '  window.tag = injectTags; window.allocate = reserveNames;\n  window.PixivPlusDownload = {');
    await page.addScriptTag({ content: code });
  }
  await page.waitForFunction(() => document.querySelector('#pixivplus-workbench-host')?.shadowRoot.querySelectorAll('.ppw-thumb').length === 240);
  await page.addScriptTag({ content: `(() => {
    const chrome = {runtime:{onConnect:{addListener(){}},onMessage:{addListener(){}}}};
    const importScripts = () => {};
    ${read(manifest.background.service_worker)}
    window.encode = bytesToBase64;
  })();` });
  const result = await page.evaluate(async ([withControls,withDisk]) => {
    const median = values => {
      values.sort((a,b) => a-b);
      const i = Math.floor(values.length / 2);
      return values.length % 2 ? values[i] : (values[i-1] + values[i]) / 2;
    };
    const measure = async (fn, iterations, rounds = 7) => {
      const times = [];
      for (let i = -1; i < rounds; i++) {
        const start = performance.now();
        for (let j = 0; j < iterations; j++) await fn(j);
        if (i >= 0) times.push((performance.now() - start) / iterations);
      }
      return median(times);
    };
    const root = document.querySelector('#pixivplus-workbench-host').shadowRoot;
    await frame();
    const rescanMs = await measure(() => scan(), 3);
    const ticker = document.querySelector('#tick');
    window.timeSpent = 0;
    for (let i = 0; i < 20; i++) { ticker.textContent = String(i); await frame(); }
    const unrelated20Ms = window.timeSpent;
    const append = [];
    for (let i = 241; i <= 260; i++) {
      window.timeSpent = 0;
      addCard(i);
      await frame();
      if (root.querySelectorAll('.ppw-thumb').length !== i) throw new Error('Lost artwork ' + i);
      append.push(window.timeSpent);
    }
    // Charge both direct JS work and any frame work. Track the actual number
    // of mounted images, and prove the final offscreen card remains reachable.
    const mounted = root.querySelectorAll('.ppw-thumb img').length;
    const last = root.querySelector('.ppw-thumb[data-work-id="260"]');
    last.scrollIntoView({block:'nearest'});
    for (let i=0; i<10 && !last.querySelector('img'); i++) await frame();
    if (!last.querySelector('img')) throw new Error('Last thumbnail is unreachable');
    const dom = { rescanMs, unrelated20Ms, appendMs:median(append), mounted };
    if (!withControls) return dom;
    PixivPlusDownloadPanel.init();
    const update = PixivPlusDownloadPanel.updateDownload;
    const job = {id: '0', filename:'art.jpg', state:'in_progress', totalBytes: 1000, speed:'8 MB/s'};
    await frame();
    const panel = document.querySelector('#pp-panel-host').shadowRoot;
    const burst = async fn => {
      window.timeSpent = 0;
      const start = performance.now();
      fn();
      const sync = performance.now() - start;
      await frame();
      return sync + window.timeSpent;
    };
    const queue500Ms = await burst(() => {
      for (let i=0; i<500; i++) update({ ...job, id:String(i), state:'queued' });
    });
    if (!panel.getElementById('pp-panel-count').textContent.includes('500')) throw new Error('Incomplete queue summary');
    const progressTimes = [];
    for (let sample=0; sample<8; sample++) {
      const duration = await burst(() => {
        for (let j=0; j<100; j++) update({...job,bytesReceived:j*5});
      });
      if (!panel.getElementById('pp-inline-status').textContent.includes('%')) throw new Error('Missing progress');
      if (sample) progressTimes.push(duration / 100);
    }
    const progressMs = median(progressTimes);
    // Valid SOI and leading JFIF marker, followed by a synthetic bulk payload.
    const blob = new Blob([Uint8Array.of(255,216,255,224,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0),
      new Uint8Array(16*1024*1024),Uint8Array.of(255,217)], {type:'image/jpeg'});
    const tags = ['Art', 'Example', '青山', '春', 'Test'];
    const tag16MiBMs = await measure(async () => {
      const output = await tag(blob, tags);
      if (output.size <= blob.size) throw new Error('Missing XMP');
    }, 3);
    // Drive the real receiver before measuring tagging. Both versions start
    // with the exact same completed, cached object from the image stream.
    const stream = [
      btoa(String.fromCharCode(...new Uint8Array(await blob.slice(0,20).arrayBuffer()))),
      ...Array(64).fill(btoa(String.fromCharCode(0).repeat(262144))), btoa(String.fromCharCode(255,217))
    ];
    chrome.runtime.connect = () => {
      let receive;
      return {onMessage: {addListener(fn){receive=fn;}}, onDisconnect:{addListener(){}}, disconnect(){},
        postMessage({type}) {
          if (type !== 'start') return;
          for (const data of stream) receive({type:'chunk',data});
          receive({type:'done',received:blob.size,contentType:blob.type});
        }};
    };
    const cached = await PixivPlusOriginalCache.get('https://i.pximg.net/fixture.jpg');
    const sample = await tag(cached,tags);
    if (sample.size !== (await tag(blob,tags)).size || sample.size <= cached.size) throw new Error('Invalid tagged file');
    const tagCached16MiBMs = await measure(async () => {
      const output = await tag(cached, tags);
      if (output.size !== sample.size) throw new Error('Incomplete cached XMP');
    }, 3);
    const blocks = Array.from({length:64}, (_,i) => new Uint8Array(65536).fill(i + 1));
    const expected = btoa(String.fromCharCode(1).repeat(65536));
    if (encode(blocks[0]) !== expected) throw new Error('Invalid encoded bytes');
    const encode4MiBMs = await measure(() => {
      for (const block of blocks) {
        if (encode(block).length !== expected.length) throw new Error('Wrong base64 length');
      }
    }, 1);
    const disk = {};
    if (withDisk) {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('rename-test',{create:true});
      const filename = n => n === 1 ? 'Artist.png' : `Artist (${n}).png`;
      const count = 300;
      for (let i=1;i<=count;i++) await dir.getFileHandle(filename(i),{create:true});
      let probes = 0;
      const handle = { getFileHandle(name) { probes++; return dir.getFileHandle(name); } };
      const start = performance.now();
      for (let i=1;i<=count;i++) {
        const out = await allocate(handle,filename(1),null,'rename',String(i),null,0);
        if (out.filename !== filename(count+i)) throw new Error('Rename skipped a suffix');
      }
      disk.allocate300Ms = performance.now() - start;
      disk.probes = probes;
    }
    return { ...dom, ...disk, queue500Ms, progressMs, tag16MiBMs, tagCached16MiBMs, encode4MiBMs };
  }, [withControls,process.env.PIXIVPLUS_BENCH_DISK === '1']);
  assert.deepEqual(errors, []);
  await page.close();
  return result;
}
try {
  const controls = await run(true);
  const fallback = await run(false);
  console.log(JSON.stringify({version:manifest.version, platform:platform(), browser: browser.version(), controls, fallback}, null, 2));
} finally { await browser.close(); }
