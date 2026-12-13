// Exercise packaged code with real Edge extension messaging and local storage.
// Run only against trusted local builds. The browser uses a disposable profile
// and synthetic Pixiv responses. No account, production traffic or file picker.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { unzipSync } from 'fflate';

const root = resolve(import.meta.dirname, '..');
const version = JSON.parse(readFileSync(join(root,'manifest.json'))).version;
const files = process.argv.slice(2);
if (!files.length) files.push(...['2.5.0',version].map(v => join(root,'dist',`pixiv-plus-${v}.zip`)));
const png = readFileSync(join(root,'icons/icon128.png'));
const records = 65536;
const withDisk = process.env.PIXIVPLUS_BENCH_DISK === '1';
const rounds = withDisk ? 5 : 3;
const median = values => values.toSorted((a,b) => a-b)[Math.floor(values.length/2)];

// Load the unmodified packaged modules on the extension's own page so the
// same public queue API and OPFS can be tested without changing any user files.
async function diskQueue(writer, contents) {
  await writer.bringToFront();
  for (const file of ['lib/directory.js','content/app.js','content/download.js']) {
    if (contents[file]) await writer.addScriptTag({url:new URL('../'+file,writer.url()).href});
  }
  return writer.evaluate(async () => {
    const api = window.PixivPlusDownload, panel = window.PixivPlusDownloadPanel;
    await api.ready;
    panel.init();
    panel.setWorkbenchActive(true);
    api.toggleQueuePaused(true);
    panel.openQueue(false);
    const filenames = [];
    const update = panel.updateDownload;
    panel.updateDownload = data => {
      if (data.state === 'queued') filenames.push(data.filename);
      update(data);
    };
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('test',{create:true});
    const name = i => i === 1 ? 'Artist.png' : 'Artist ('+i+').png';
    for (let i=1;i<=300;i++) await dir.getFileHandle(name(i), {create:true});
    let probes = 0;
    const dirHandle = {getFileHandle(file) { probes++; return dir.getFileHandle(file); }};
    const start = performance.now();
    for (let i=1;i<=300;i++) {
      const queued = await api.downloadFile('https://i.pximg.net/'+i+'.png',name(1),[],{},{
        id:String(i), dirHandle, duplicatePolicy:'rename'
      });
      if (!queued || filenames[i-1] !== name(i+300)) throw new Error('Incorrect filename for job '+i);
    }
    const queue300Ms = performance.now() - start;
    if (filenames.length !== 300) throw new Error('Lost queue entries');
    return {queue300Ms,probes};
  });
}

async function run(file) {
  const blob = readFileSync(file);
  const expected = readFileSync(file+'.sha256','utf8').split(/\s+/)[0];
  assert.equal(createHash('sha256').update(blob).digest('hex'), expected);
  const contents = unzipSync(blob);
  const manifest = JSON.parse(Buffer.from(contents['manifest.json']));
  const temp = mkdtempSync(join(tmpdir(),'pixivplus-run-'));
  let context;
  try {
    const extension = join(temp, 'app');
    for (const [path,data] of Object.entries(contents)) {
      assert.match(path, /^(?:[\w-]+\/)*[\w-]+(?:\.\d+)*\.(?:js|json|png|css|html)$/);
      const dest = join(extension,path);
      mkdirSync(dirname(dest),{recursive:true});
      writeFileSync(dest,data);
    }
    context = await chromium.launchPersistentContext(join(temp,'profile'), {
      ...(process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : {channel:'msedge'}),
      args:['--disable-extensions-except='+extension,'--load-extension='+extension,
        '--disable-background-networking','--no-first-run','--no-proxy-server',
        '--host-resolver-rules=MAP www.pixiv.net ~NOTFOUND, MAP i.pximg.net ~NOTFOUND']
    });
    const errors = [];
    context.on('weberror', event => errors.push(event.error().message));
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const writer = context.pages()[0];
    await writer.goto(worker.url().split('/background/')[0]+'/popup/popup.html');
    const data = await writer.evaluate(async n => {
      // First seed the same number of works in each version's steady-state
      // storage layout. The old array remains supported on upgraded profiles.
      const key = globalThis.PixivPlusSettings.seenKey || (() => 'workbenchSeenWorkIds');
      const state = {};
      for (let i=0;i<n;i++) {
        const id = String(100000000+i);
        (state[key(id)] ||= []).push(id);
      }
      await chrome.storage.local.set(state);
      return Object.keys(state).length;
    },records);
    const page = await context.newPage();
    await page.route('**/*',async route => {
      const url = new URL(route.request().url());
      const urls = { regular:'https://www.pixiv.net/large.png',original:'https://i.pximg.net/1_p0.png' };
      if (url.pathname === '/bookmark_new_illust.php') {
        const cards = Array.from({length:240},(_,i) =>
          `<li><a href="/artworks/${i+1}"><img src="/small.png" width="64" alt="Artwork ${i+1}"></a></li>`).join('');
        return route.fulfill({contentType:'text/html',body:`<!doctype html><ul>${cards}</ul>`});
      }
      if (/^\/(?:small|large)\.png$/.test(url.pathname)) return route.fulfill({contentType:'image/png',body:png});
      const match = url.pathname.match(/^\/ajax\/illust\/(\d+)(\/pages)?$/);
      if (!match) return route.abort();
      await delay(180);
      const body = match[2] ? [{urls},{urls}] : {id:match[1],title:'Artwork',userName:'Creator',pageCount:2,urls};
      return route.fulfill({json:{error:false,body}}).catch(()=>{});
    });
    // Sample visible decoded pixels at frame boundaries. The old version
    // has just the main preview. Never count a loader or a broken image.
    await page.addInitScript(() => {
      const start = () => {
        window.sample = {};
        const inspect = () => {
          const root = document.getElementById('pixivplus-workbench-host')?.shadowRoot;
          for (const id of ['ppw-poster','ppw-image']) {
            const node = root?.getElementById(id);
            if (!node || node.hidden || !node.naturalWidth || !node.complete || !node.getBoundingClientRect().width) continue;
            const at = performance.now() - performance.getEntriesByType('navigation')[0].domContentLoadedEventStart;
            window.sample.visualMs ??= at;
            if (node.src.endsWith('/large.png')) window.sample.regularMs ??= at;
            if (id === 'ppw-image') window.sample.readyMs = at;
          }
          if (!window.sample.readyMs) requestAnimationFrame(inspect);
        };
        requestAnimationFrame(inspect);
      };
      document.addEventListener('DOMContentLoaded',start,{once:true});
    });
    const timings = [];
    for (let i=0;i<3;i++) {
      await page.goto('https://www.pixiv.net/bookmark_new_illust.php?p='+(i+1));
      await page.waitForFunction(() => window.sample?.readyMs,undefined,{timeout:8000});
      timings.push(await page.evaluate(() => window.sample));
      assert.equal(await page.locator('.ppw-thumb').count(),240);
    }
    const stats = await writer.evaluate(async n => {
      const key = globalThis.PixivPlusSettings.seenKey || (() => 'workbenchSeenWorkIds');
      const times = [], marks = [];
      for (let i=0;i<17;i++) {
        const id = String(200000000+i*139);
        const start = performance.now();
        const reply = await chrome.runtime.sendMessage({type:'markWorkSeen',workId:id});
        if (!reply.ok) throw new Error('Missing read confirmation');
        if (i>1) times.push(performance.now()-start);
        marks.push(id);
      }
      const state = await chrome.storage.local.get(null);
      for (const id of marks) if (!state[key(id)]?.includes(id)) throw new Error('Lost read mark');
      const stored = Object.entries(state).filter(([name]) => name === 'workbenchSeenWorkIds' || name.startsWith('pp_seen_'))
        .reduce((count,[,ids])=>count+ids.length,0);
      if (stored < n+marks.length) throw new Error('Lost history');
      return {times, sizes:marks.map(id=>JSON.stringify(state[key(id)]).length)};
    }, records);
    const queue = withDisk ? await diskQueue(writer, contents) : {};
    assert.deepEqual(errors,[]);
    return {version:manifest.version,browser:context.browser().version(),records,groups:data,
      ...Object.fromEntries(['visualMs','regularMs','readyMs'].map(metric=>[metric,median(timings.map(row=>row[metric]))])),
      writeMs:median(stats.times), listBytes:median(stats.sizes), ...queue};
  } finally {
    try { await context?.close(); }
    finally { rmSync(temp,{force:true,recursive:true,maxRetries:3}); }
  }
}

const results = files.map(() => []);
for (let round=0; round<rounds; round++) {
  const order = [...files.keys()];
  if (round%2) order.reverse();
  for (const i of order) {
    const sample = await run(files[i]);
    results[i].push(sample);
    console.error('Round '+(round+1)+'/'+rounds+' completed for '+sample.version);
  }
}
console.log(JSON.stringify(results.map(series => ({...series[0],
  ...Object.fromEntries(['visualMs','regularMs','readyMs','writeMs','listBytes',...(withDisk?['queue300Ms','probes']:[])].map(key=>[key,+median(series.map(r=>r[key])).toFixed(2)]))
})),null,2));
