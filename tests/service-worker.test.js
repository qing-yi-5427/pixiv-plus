const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const workerSource = fs.readFileSync(
  path.join(__dirname, '..', 'background', 'worker.js'),
  'utf8'
);

function loadWorker(fetchImpl, overrides = {}) {
  let connectListener;
  let messageListener;
  const context = {
    fetch: fetchImpl,
    AbortController,
    Uint8Array,
    URL,
    Date,
    btoa,
    console,
    chrome: {
      runtime: {
        onMessage: { addListener: listener => { messageListener = listener; } },
        onConnect: { addListener: listener => { connectListener = listener; } }
      },
      storage: { local: { get: () => {}, set: () => {} } }
    },
    ...overrides
  };
  vm.createContext(context);
  context.importScripts = () => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'lib', 'settings.js'), 'utf8'), context);
  vm.runInContext(workerSource, context);
  connectListener.send = message => new Promise(resolve => messageListener(message, {}, resolve));
  return connectListener;
}

function createPort() {
  const messages = [];
  let messageListener;
  let disconnectListener;
  return {
    port: {
      name: 'pixivplus-image-stream',
      postMessage: message => messages.push(message),
      onMessage: { addListener: listener => { messageListener = listener; } },
      onDisconnect: { addListener: listener => { disconnectListener = listener; } }
    },
    messages,
    start: message => messageListener(message),
    disconnect: () => disconnectListener()
  };
}

async function waitFor(predicate) {
  for (let i = 0; i < 20; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error('Timed out waiting for worker message');
}

test('image stream sends chunks without assembling a full data URL', async () => {
  const connect = loadWorker(async () => ({
    ok: true,
    headers: new Headers({ 'content-length': '3', 'content-type': 'image/png' }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.close();
      }
    })
  }));
  const mock = createPort();
  connect(mock.port);
  mock.start({ type: 'start', requestId: 'request-1', url: 'https://i.pximg.net/image.png' });

  await waitFor(() => mock.messages.some(message => message.type === 'done'));
  const chunk = mock.messages.find(message => message.type === 'chunk');
  const done = mock.messages.find(message => message.type === 'done');
  assert.deepEqual(Array.from(Buffer.from(chunk.data, 'base64')), [1, 2, 3]);
  assert.equal(done.contentType, 'image/png');
  assert.equal(done.received, 3);
});

test('disconnecting the port aborts the background fetch', async () => {
  let fetchSignal;
  const connect = loadWorker(async (_url, options) => {
    fetchSignal = options.signal;
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => {
        reject(new DOMException('Cancelled', 'AbortError'));
      });
    });
  });
  const mock = createPort();
  connect(mock.port);
  mock.start({ type: 'start', requestId: 'request-2', url: 'https://i.pximg.net/image.png' });
  mock.disconnect();

  assert.equal(fetchSignal.aborted, true);
});

test('image stream rejects non-Pixiv media URLs before fetch', async () => {
  let fetched = false;
  const connect = loadWorker(async () => {
    fetched = true;
    throw new Error('should not fetch');
  });
  const mock = createPort();
  connect(mock.port);
  mock.start({ type: 'start', requestId: 'request-3', url: 'https://example.com/private' });

  await waitFor(() => mock.messages.some(message => message.type === 'error'));
  assert.equal(fetched, false);
  assert.match(mock.messages.find(message => message.type === 'error').error, /Blocked non-Pixiv/);
});

test('HTML error pages and truncated bodies are never reported as finished originals', async () => {
  for (const headers of [
    { 'content-type': 'text/html' },
    { 'content-type': 'image/png', 'content-length': '100' }
  ]) {
    let body;
    const connect = loadWorker(async () => ({ ok: true, headers: new Headers(headers),
      body: body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); controller.close(); } }) }));
    const mock = createPort(); connect(mock.port);
    mock.start({ type: 'start', requestId: 'invalid-body', url: 'https://i.pximg.net/image.png' });
    await waitFor(() => mock.messages.some(message => message.type === 'error'));
    assert.ok(!mock.messages.some(message => message.type === 'done'));
    assert.equal(body.locked, false);
  }
});

test('compressed response lengths do not invalidate a decoded image stream', async () => {
  const connect = loadWorker(async () => ({ ok: true,
    headers: new Headers({ 'content-type': 'image/png', 'content-length': '20', 'content-encoding': 'gzip' }),
    body: new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); controller.close(); } }) }));
  const mock = createPort(); connect(mock.port);
  mock.start({ type: 'start', requestId: 'encoded-body', url: 'https://i.pximg.net/image.png' });
  await waitFor(() => mock.messages.some(message => message.type === 'done'));
  assert.equal(mock.messages.at(-1).received, 3);
  assert.equal(mock.messages.at(-1).total, 0);
});

test('size estimates time out stalled HEAD requests without leaving timers behind', async () => {
  const timers = new Map(); let id = 0;
  const connect = loadWorker((url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {once:true});
  }), {setTimeout:(fn,ms)=>{timers.set(++id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id)});
  const sizes = connect.send({type:'estimateSizes',urls:['https://i.pximg.net/stalled.jpg']});
  assert.equal([...timers.values()][0].ms, 10000);
  [...timers.values()][0].fn();
  assert.deepEqual(Array.from((await sizes).sizes), [0]); assert.equal(timers.size, 0);
});

test('a slow tab gets bounded chunks and the stream waits for the right acknowledgement', async () => {
  const bytes = new Uint8Array(4 * 1024 * 1024 + 7).fill(19);
  const connect = loadWorker(async () => new Response(bytes, {headers:{'Content-Type':'image/png'}}));
  const mock = createPort(); connect(mock.port);
  mock.start({type:'start', requestId:'large', url:'https://i.pximg.net/large.png', flowControl:true});
  await waitFor(() => mock.messages.some(m => m.ack));
  const chunks = () => mock.messages.filter(m => m.type === 'chunk');
  assert.equal(chunks().length, 16);
  assert.ok(chunks().every(m => Buffer.from(m.data,'base64').length <= 256 * 1024));
  mock.start({type:'ack', requestId:'other', received:4194304});
  mock.start({type:'ack', requestId:'large', received:2});
  await new Promise(setImmediate);
  assert.equal(mock.messages.some(m=>m.type==='done'),false);
  mock.start({type:'ack',requestId:'large',received:4194304});
  await waitFor(() => mock.messages.some(m => m.type === 'done'));
  assert.deepEqual(Buffer.concat(chunks().map(m=>Buffer.from(m.data,'base64'))),Buffer.from(bytes));
});

test('closing a page selector aborts pending size checks and stops scheduling new ones', async () => {
  let started=0, stopped=0;
  const connect = loadWorker((_url, {signal}) => new Promise((_, reject) => {
    started++;
    signal.addEventListener('abort', () => { stopped++; reject(signal.reason); });
  }), {setTimeout,clearTimeout});
  const urls=Array.from({length:25}, (_,i)=>'https://i.pximg.net/'+i+'.png');
  const pending = connect.send({type:'estimateSizes', requestId:'est', urls});
  assert.equal(started,4);
  await connect.send({type:'cancelEstimate',requestId:'est'});
  const result=await pending;
  assert.equal(started,4);
  assert.equal(stopped,4);
  assert.ok(result.sizes.every(size=>size===0));
});

test('incomplete ranges and nonstandard media endpoints cannot become originals', async () => {
  let count=0;
  const connect=loadWorker(async (_url, opts)=>{
    count++;
    assert.equal(opts.redirect, 'error');
    return new Response('partial',{status:206,headers:{'Content-Type':'image/jpeg'}});
  });
  for (const url of ['https://i.pximg.net/part.jpg','https://i.pximg.net:8443/part.jpg','http://i.pximg.net/part.jpg']) {
    const mock=createPort(); connect(mock.port);
    mock.start({type:'start',requestId:'part',url});
    await waitFor(()=>mock.messages.some(m=>m.type==='error'));
    assert.equal(mock.messages.some(m=>m.type==='chunk'||m.type==='done'),false);
  }
  assert.equal(count,1);
});

test('concurrent read marks coalesce, duplicate marks skip writes, and a quota error does not stall later state', async () => {
  let writes = 0;
  const state = {pp_seen_0:['9'], workbenchSeenWorkIds:['1']};
  const runtime = { onMessage:{ addListener(fn) { runtime.call = fn; } }, onConnect:{ addListener(){} } };
  const storage = {local:{
    get: (defaults, callback) => setImmediate(() => callback({...defaults,...state})),
    set: (patch, callback) => setImmediate(() => {
      if (++writes === 2) runtime.lastError = {message:'quota'};
      else Object.assign(state,patch);
      callback();
      delete runtime.lastError;
    })
  }};
  vm.runInNewContext(workerSource, {chrome:{runtime,storage}, PixivPlusSettings:require('../lib/settings.js'), importScripts() {} });
  const mark = workId => new Promise(resolve => runtime.call({type:'markWorkSeen',workId}, {}, resolve));
  const batch = await Promise.all(Array.from({length:50},(_,i)=>mark(10+i)));
  assert.ok(batch.every(item=>item.ok));
  assert.equal(writes,1);
  assert.equal(state.pp_seen_0.length,51);
  assert.equal((await mark(10)).ok,true);
  assert.equal(writes,1);
  assert.equal((await mark(77)).error,'quota');
  assert.equal((await mark(78)).ok,true);
  assert.equal(state.pp_seen_0.includes('77'),false);
  assert.equal(state.pp_seen_0.at(-1),'78');
  assert.equal((await mark(128)).ok,true);
  assert.equal(state.pp_seen_1[0], '128');
  assert.deepEqual(state.workbenchSeenWorkIds,['1']);
});

test('split error documents with misleading MIME types and invalid animation archives never finish', async () => {
  for (const [name, type, pieces] of [
    ['image.jpg','image/jpeg', [' ', '  ', '<html>error</html>']],
    ['image.png','application/octet-stream', ['\ufeff', '\r\n', '{"error":true}']],
    ['image.png','application/zip', ['PK\x03\x04not an image']],
    ['anim.zip','application/zip', ['P', 'K', 'bad archive']],
    ['anim.zip','application/octet-stream', ['P', 'K']],
    ['anim.zip','image/jpeg', ['wrong media']],
    ['image.jpg','image/svg+xml', ['<svg></svg>']]
  ]) {
    const stream = new ReadableStream({ start(ctrl) {
      for (const piece of pieces) ctrl.enqueue(new TextEncoder().encode(piece));
      ctrl.close();
    } });
    const connect = loadWorker(async () => new Response(stream, {headers:{'Content-Type':type}}));
    const mock = createPort(); connect(mock.port);
    mock.start({type:'start',requestId:'sniff',url:'https://i.pximg.net/'+name});
    await waitFor(() => mock.messages.some(m => m.type === 'error'));
    assert.equal(mock.messages.some(m => m.type === 'done'), false);
    assert.equal(stream.locked, false);
  }
});

test('the compatibility base64 encoder handles nonstandard chunk boundaries in an animation archive', async () => {
  class LegacyBytes extends Uint8Array { get toBase64() { return undefined; } }
  const parts = [new LegacyBytes([80]),new LegacyBytes([75,3]),new LegacyBytes([4]),new LegacyBytes(65539).fill(252)];
  const connect = loadWorker(async () => ({
    ok:true, headers:new Headers({'content-type':'application/octet-stream'}),
    body:new ReadableStream({ start(c) { for(const part of parts) c.enqueue(part); c.close(); } })
  }));
  const mock = createPort(); connect(mock.port);
  mock.start({type:'start',requestId:'zip',url:'https://i.pximg.net/file.ZIP?a=b'});
  await waitFor(() => mock.messages.some(m => m.type === 'done'));
  assert.deepEqual(Buffer.concat(mock.messages.filter(m => m.type === 'chunk').map(m => Buffer.from(m.data,'base64'))),Buffer.concat(parts));
});
