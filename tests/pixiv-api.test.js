const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const apiSource = fs.readFileSync(
  path.join(__dirname, '..', 'lib', 'pixiv-api.js'),
  'utf8'
);

function response(body, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body
  };
}

function loadApi(fetchImpl, settings = {}, csrfToken = '', overrides = {}) {
  const storage = {
    filenameTemplate: '{artist}-{title}-{id}',
    ...settings
  };
  const context = {
    window: {},
    document: {
      querySelector: selector => selector.includes('#meta-global-data') && csrfToken
        ? { getAttribute: () => JSON.stringify({ token: csrfToken }) }
        : null,
      querySelectorAll: () => [],
      cookie: ''
    },
    chrome: {
      storage: {
        local: { get: (_defaults, callback) => callback(storage) },
        onChanged: { addListener: () => {} }
      }
    },
    fetch: fetchImpl,
    console,
    DOMException,
    AbortController,
    TextEncoder,
    clearTimeout,
    setInterval: () => 0,
    setTimeout: (callback, ms) => {
      if (ms !== 30000) callback();
      return 0;
    },
    ...overrides
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve('../lib/settings.js'), 'utf8'), context);
  vm.runInContext(apiSource, context);
  return context.window.PixivPlusAPI;
}

function workBody(overrides = {}) {
  return {
    id: '42',
    title: 'Work',
    userName: 'Artist',
    userId: '7',
    pageCount: 1,
    illustType: 0,
    tags: { tags: [] },
    urls: {
      original: 'https://i.pximg.net/42_p0.jpg',
      regular: 'https://i.pximg.net/42_p0_master1200.jpg',
      small: 'https://i.pximg.net/42_p0_square1200.jpg'
    },
    metaSinglePage: { originalImageUrl: 'https://i.pximg.net/42_p0.jpg' },
    ...overrides
  };
}

test('a failed work request does not poison the serialized request queue', async () => {
  const api = loadApi(async url => {
    if (url.endsWith('/bad')) return response({ error: true, body: [] }, 404);
    return response({ error: false, body: workBody() });
  });

  await assert.rejects(api.getWorkInfo('bad'), /NOT_FOUND/);
  const result = await api.getWorkInfo('42');
  assert.equal(result.id, '42');
  assert.equal(result.pageUrls[0].original, 'https://i.pximg.net/42_p0.jpg');
});

test('multi-page works use the authoritative pages endpoint', async () => {
  const calls = [];
  const api = loadApi(async url => {
    calls.push(url);
    if (url.endsWith('/pages')) {
      return response({
        error: false,
        body: [
          { width: -1, height: 2, urls: { original: 'https://i.pximg.net/42_p0.png', regular: 'https://i.pximg.net/42_p0_master1200.jpg' } },
          { width: '4500', height: 3000, urls: { original: 'https://i.pximg.net/42_p1.jpg', regular: 'https://i.pximg.net/42_p1_master1200.jpg' } }
        ]
      });
    }
    return response({
      error: false,
      body: workBody({
        pageCount: 2,
        urls: { original: null, regular: null, small: null },
        metaSinglePage: {}
      })
    });
  });

  const result = await api.getWorkInfo('42');
  assert.deepEqual(calls, ['/ajax/illust/42', '/ajax/illust/42/pages']);
  assert.equal(result.pageUrls.length, 2);
  assert.equal(result.pageUrls[0].size, '');
  assert.equal(result.pageUrls[1].size, '4500×3000');
  assert.equal(result.pageUrls[1].original, 'https://i.pximg.net/42_p1.jpg');
  assert.equal(result.pageUrls[1].regular, 'https://i.pximg.net/42_p1_master1200.jpg');
});

test('page suffix is not suppressed by _p text in the title', () => {
  const api = loadApi(async () => response({ error: false, body: workBody() }));
  const filename = api.generateFilename({
    id: '42',
    artist: 'Artist',
    title: 'contains_p text',
    pageCount: 2,
    pageUrls: [{ original: 'https://i.pximg.net/42_p0.png' }]
  }, 0);

  assert.equal(filename, 'Artist-contains_p text-42_p0.png');
});

test('filenames are bounded and avoid reserved Windows device names', () => {
  const api = loadApi(async () => response({ error: false, body: workBody() }), {
    filenameTemplate: '{title}'
  });
  const reserved = api.generateFilename({
    id: '42', artist: 'Artist', title: 'CON', pageCount: 1,
    pageUrls: [{ original: 'https://i.pximg.net/42_p0.jpg' }]
  }, 0);
  const long = api.generateFilename({
    id: '42', artist: 'Artist', title: 'x'.repeat(500), pageCount: 1,
    pageUrls: [{ original: 'https://i.pximg.net/42_p0.jpg' }]
  }, 0);

  assert.equal(reserved, '_CON.jpg');
  assert.ok(long.length <= 204);
  assert.ok(long.endsWith('.jpg'));
});

test('settings preview uses the download filename rules without changing the active template', () => {
  const api = loadApi(async () => response({}), { filenameTemplate: '{artist}-{id}' });
  const work = { id: '42', artist: 'Artist', title: 'CON', pageCount: 2, pageUrls: [{ original: 'https://i.pximg.net/42.jpg' }] };
  assert.equal(api.generateFilename(work, 0, '{title}'), '_CON_p0.jpg');
  assert.equal(api.generateFilename(work, 0, '{id}{page}'), '42_p0.jpg');
  assert.equal(api.generateFilename(work, 0), 'Artist-42_p0.jpg');
});

test('Unicode filenames fit the UTF-8 filesystem byte budget without splitting emoji', () => {
  const api = loadApi(async () => response({}), { filenameTemplate: '{artist}-{title}-{id}' });
  for (const title of ['中文'.repeat(100), '🎨🖼️'.repeat(100)]) {
    const filename = api.generateFilename({ id: '42', artist: '画师'.repeat(50), title, pageCount: 2,
      pageUrls: [{ original: 'https://i.pximg.net/42.jpg' }] }, 0);
    assert.ok(Buffer.byteLength(filename, 'utf8') <= 220);
    assert.equal(Buffer.from(filename).toString('utf8'), filename);
    assert.ok(filename.endsWith('_p0.jpg'));
  }
});

test('truncating a template never removes the unique multi-page suffix', () => {
  const api = loadApi(async () => response({}));
  for (const title of ['x'.repeat(100), '画'.repeat(100)]) {
    const work = { id: '42', artist: 'Artist', title, pageCount: 2,
      pageUrls: [{ original: 'https://i.pximg.net/42_p0.jpg' }, { original: 'https://i.pximg.net/42_p1.jpg' }] };
    for (const template of ['{title}{title}{title}{page}', '{title}{page}{title}{title}']) {
      const names = [0, 1].map(page => api.generateFilename(work, page, template));
      assert.notEqual(names[0], names[1]);
      names.forEach((name, page) => {
        assert.ok(Buffer.byteLength(name) <= 220);
        assert.ok(name.includes('_p' + page));
      });
    }
  }
});

test('foreground metadata runs before queued background preloads', async () => {
  let release;
  const calls = [];
  const api = loadApi(async url => {
    calls.push(url);
    if (url.endsWith('/1')) await new Promise(resolve => { release = resolve; });
    return response({ body: workBody() });
  });
  const first = api.getWorkInfo('1');
  await new Promise(setImmediate);
  const background = api.getWorkInfo('2');
  const foreground = api.getWorkInfo('3', { priority: 'foreground' });
  release(); await Promise.all([first, background, foreground]);
  assert.deepEqual(calls, ['/ajax/illust/1', '/ajax/illust/3', '/ajax/illust/2']);
});

test('metadata timeout covers a stalled response body and releases the request queue', async () => {
  let timeout;
  const api = loadApi(async (url, { signal }) => {
    if (url.endsWith('/1')) return { ok: true, status: 200,
      json: () => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))) };
    return response({ body: workBody() });
  }, {}, '', { setTimeout: (fn, ms) => { if (ms === 30000) timeout = fn; else fn(); return 0; } });
  const first = api.getWorkInfo('1');
  const rejection = assert.rejects(first, { name: 'TimeoutError' });
  const next = api.getWorkInfo('2');
  await new Promise(setImmediate); timeout(); await rejection;
  assert.equal((await next).id, '42');
});

test('ugoira metadata exposes the source ZIP and frame timing', async () => {
  const api = loadApi(async url => {
    assert.equal(url, '/ajax/illust/42/ugoira_meta');
    return response({
      error: false,
      body: {
        originalSrc: 'https://i.pximg.net/ugoira/42.zip',
        mime_type: 'application/zip',
        frames: [{ file: '000000.jpg', delay: 60 }]
      }
    });
  });

  const result = await api.getUgoiraMeta('42');
  assert.equal(result.zipUrl, 'https://i.pximg.net/ugoira/42.zip');
  assert.deepEqual(JSON.parse(JSON.stringify(result.frames)), [{ file: '000000.jpg', delay: 60 }]);
});

test('bookmark actions use Pixiv AJAX endpoints without opening another page', async () => {
  const calls = [];
  const api = loadApi(async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/add')) return response({ error: false, body: { last_bookmark_id: '99' } });
    return response({ error: false, body: {} });
  }, {}, 'csrf-token');

  const added = await api.bookmarkWork('42');
  await api.unbookmarkWork('42', added.bookmarkId);

  assert.equal(added.bookmarkId, '99');
  assert.equal(calls[0].url, '/ajax/illusts/bookmarks/add');
  assert.equal(calls[0].options.headers['x-csrf-token'], 'csrf-token');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    illust_id: '42', restrict: 0, comment: '', tags: []
  });
  assert.equal(calls[1].url, '/ajax/illusts/bookmarks/delete');
  assert.deepEqual(JSON.parse(calls[1].options.body), { bookmark_id: '99' });
});

test('metadata cache expires after five minutes without mutating visible artwork', async () => {
  let now = 1000000;
  let calls = 0;
  let sweep;
  const api = loadApi(async () => {
    calls++;
    return response({ body: workBody({ title: `Version ${calls}` }) });
  }, {}, '', {
    Date: { now: () => now },
    setInterval: (fn, ms) => { assert.equal(ms, 60000); sweep = fn; }
  });
  const visible = await api.getWorkInfo('42');
  now += 299999;
  assert.equal(await api.getWorkInfo(42), visible);
  now++;
  sweep();
  assert.notEqual(await api.getWorkInfo('42'), visible);
  assert.equal(calls, 2);
  assert.equal(visible.title, 'Version 1');
});

test('artwork cache uses least-recently-used eviction at 200 entries', async () => {
  let calls = 0;
  const api = loadApi(async () => { calls++; return response({ body: workBody() }); });
  for (let id = 1; id <= 200; id++) await api.getWorkInfo(id);
  await api.getWorkInfo(1); // Protect the most recently accessed entry.
  await api.getWorkInfo(201);
  await api.getWorkInfo(1);
  assert.equal(calls, 201);
  await api.getWorkInfo(2);
  assert.equal(calls, 202);
});

test('the cached work supplies artist details with no second user lookup', async () => {
  const calls = [];
  const api = loadApi(async url => {
    calls.push(url);
    return response({body:workBody({userName:'青山', userId:7})});
  });
  const info = await api.getWorkInfo('42');
  assert.equal(info.artist, '青山');
  assert.equal(info.userId, '7');
  assert.equal((await api.getWorkInfo(42)).artist, '青山');
  assert.deepEqual(calls, ['/ajax/illust/42']);
});

test('aborted queued preload never starts a request or poisons the queue', async () => {
  let release;
  const calls = [];
  const api = loadApi(async url => {
    calls.push(url);
    if (url.endsWith('/1')) await new Promise(resolve => { release = resolve; });
    return response({ body: workBody() });
  });
  const first = api.getWorkInfo('1');
  await new Promise(resolve => setImmediate(resolve));
  const controller = new AbortController();
  const cancelled = api.getWorkInfo('2', { signal: controller.signal });
  const rejected = assert.rejects(cancelled, { name: 'AbortError' });
  controller.abort();
  release();
  await first;
  await rejected;
  await api.getWorkInfo('3');
  assert.deepEqual(calls, ['/ajax/illust/1', '/ajax/illust/3']);
});

test('aborting a rate-limit wait cancels its timer and allows foreground requests', async () => {
  const waits = new Map();
  let token = 0;
  let calls = 0;
  const api = loadApi(async () => {
    calls++;
    return calls === 1 ? response({}, 429) : response({ body: workBody() });
  }, {}, '', {
    Date: { now: () => 1000000 },
    setTimeout: (fn, ms) => { const id = ++token; waits.set(id, { fn, ms }); return id; },
    clearTimeout: id => waits.delete(id)
  });
  const controller = new AbortController();
  const pending = api.getWorkInfo('1', { signal: controller.signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal([...waits.values()][0].ms, 60000);
  controller.abort();
  await rejected;
  assert.equal(waits.size, 0);
  const foreground = api.getWorkInfo('2');
  await new Promise(resolve => setImmediate(resolve));
  for (const [id, timer] of waits) { waits.delete(id); timer.fn(); }
  await foreground;
  assert.equal(calls, 2);
});

test('cancelling an in-flight metadata request propagates the signal to fetch', async () => {
  let receivedSignal;
  const api = loadApi(async (url, { signal }) => {
    if (url.endsWith('/1')) {
      receivedSignal = signal;
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    }
    return response({ body: workBody() });
  });
  const controller = new AbortController();
  const pending = api.getWorkInfo('1', { signal: controller.signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(receivedSignal);
  controller.abort();
  assert.equal(receivedSignal.aborted, true);
  await rejected;
  assert.equal((await api.getWorkInfo('2')).id, '42');
});

test('concurrent metadata consumers share the same fetch and can independently leave', async () => {
  let finish, upstream, count = 0;
  const api = loadApi(async (_url, {signal}) => {
    count++; upstream = signal;
    await new Promise(resolve => { finish = resolve; });
    return response({body:workBody()});
  });
  const c = new AbortController();
  const preload = api.getWorkInfo('42', {signal:c.signal});
  await new Promise(setImmediate);
  const visible = api.getWorkInfo(42, {priority:'foreground'});
  c.abort();
  await assert.rejects(preload, {name:'AbortError'});
  assert.equal(upstream.aborted, false);
  finish();
  assert.equal((await visible).id, '42');
  assert.equal(count, 1);
});

test('failed shared metadata can be retried without duplicate concurrent requests', async () => {
  let count = 0;
  const api = loadApi(async () => ++count === 1 ? response({},403) : response({body:workBody()}));
  const results = await Promise.allSettled([api.getWorkInfo(42), api.getWorkInfo('42')]);
  assert.deepEqual(results.map(result => result.reason.message), ['FORBIDDEN', 'FORBIDDEN']);
  assert.equal((await api.getWorkInfo(42)).title, 'Work');
  assert.equal(count, 2);
});

test('missing pages do not renumber the other originals, and bookmarks skip page enumeration', async () => {
  const calls = [];
  const api = loadApi(async url => {
    calls.push(url);
    return response({body:url.endsWith('/pages') ? [{urls:{original:'1.png'}}, null, {urls:{original:'3.JPG?t=2'}}]
      : workBody({pageCount:'3',bookmarkData:{id:'12'}})});
  });
  const work = await api.getWorkInfo(42);
  assert.equal(work.pageUrls.length, 3);
  assert.equal(work.pageUrls[1].original, '');
  assert.equal(api.generateFilename(work, 2), 'Artist-Work-42_p2.jpg');
  const status = await api.getWorkInfo(42,{fresh:true,bookmarkOnly:true});
  assert.equal(status.bookmarkId, '12');
  assert.equal(calls.length, 3);
  assert.equal(await api.getWorkInfo(42),work);
});

test('a user selection can overtake a stalled preload while preserving the 500 ms start interval', async () => {
  const calls = [];
  let now = 1000, unblock;
  const api = loadApi(async url => {
    calls.push([url, now]);
    if (url.endsWith('/1')) await new Promise(resolve => { unblock = resolve; });
    return response({body:workBody({id:url.split('/').pop()})});
  }, {}, '', {
    Date: { now: () => now },
    setTimeout(callback, ms) { if (ms !== 30000) { now += ms; callback(); } return 1; },
    clearTimeout() {}
  });
  const slow = api.getWorkInfo(1);
  await new Promise(setImmediate);
  const queued = api.getWorkInfo(2);
  const visible = api.getWorkInfo(2, {priority:'foreground'});
  await new Promise(setImmediate);
  assert.deepEqual(calls, [['/ajax/illust/1',1000],['/ajax/illust/2',1500]]);
  assert.equal(await visible, await queued);
  unblock();
  assert.equal((await slow).id,'1');
});

test('a late preload cannot replace a newer forced refresh in the cache', async () => {
  let calls = 0, unblock;
  const api = loadApi(async () => {
    const first = !calls++;
    if (first) await new Promise(resolve => { unblock = resolve; });
    return response({body:workBody({title:first ? 'old' : 'new'})});
  });
  const slow = api.getWorkInfo(42);
  await new Promise(setImmediate);
  const fresh = await api.getWorkInfo(42, {priority:'foreground',fresh:true});
  unblock();
  assert.equal((await slow).title,'old');
  assert.equal(fresh.title,'new');
  assert.equal(await api.getWorkInfo(42),fresh);
});

test('a rate-limited retry reports the final status through the same error mapping', async () => {
  for (const [status, message] of [[401,'FORBIDDEN'],[403,'FORBIDDEN'],[404,'NOT_FOUND'],[429,'RATE_LIMITED']]) {
    let calls = 0;
    const api = loadApi(async () => response({}, calls++ === 0 ? 429 : status));
    await assert.rejects(api.getWorkInfo('81'), new RegExp(message));
    assert.equal(calls,2);
  }
});

test('an early first-page preview is shared but a departed viewer never receives it', async () => {
  let resolveDetail, resolvePages;
  const detail = new Promise(resolve => {resolveDetail = resolve;});
  const pages = new Promise(resolve => {resolvePages = resolve;});
  const calls = [], previews = [];
  const api = loadApi(url => {
    calls.push(url);
    return url.endsWith('/pages') ? pages : detail;
  });
  const regular = 'https://i.pximg.net/42_p0_master1200.jpg';
  const controller = new AbortController();
  const former = api.getWorkInfo('42', {signal: controller.signal, onPreview: () => previews.push('stale')});
  const current = api.getWorkInfo('42', {onPreview: url => previews.push(url)});
  controller.abort();
  await assert.rejects(former, {name:'AbortError'});
  resolveDetail(response({error:false,body:workBody({pageCount:2,urls:{regular}})}));
  await new Promise(setImmediate);
  assert.deepEqual(previews, [regular]);
  const late = api.getWorkInfo('42',{onPreview:url => previews.push(url)});
  assert.deepEqual(previews,[regular,regular]);
  resolvePages(response({error:false,body:[{urls:{regular}},{urls:{original:'second'}}]}));
  assert.equal((await current).pageUrls[1].original,'second');
  assert.equal((await late).pageUrls[1].original,'second');
  assert.equal(calls.length,2);
});
