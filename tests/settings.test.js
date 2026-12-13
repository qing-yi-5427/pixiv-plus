const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const S = require('../lib/settings.js');

test('settings retain false switches without overwriting unrelated data', () => {
  assert.deepEqual(S.validatePatch({workbenchPreloadOriginals: false, workbenchLeftWidth: 240, readWorks: ['42'], type: 'saveSettings'}), {workbenchPreloadOriginals: false, workbenchLeftWidth: 240});
  assert.equal(S.normalize({workbenchPreloadOriginals: false}).workbenchPreloadOriginals, false);
  assert.equal(S.normalize({downloadConcurrency: 100}).downloadConcurrency, 3);
});

test('legacy native-page and hover settings cannot disable or configure the workbench', () => {
  const legacy = {workbenchEnabled: false, hoverPreview: true, hoverDelay: 0, previewBehavior: 'immersive'};
  assert.deepEqual(S.validatePatch(legacy), {});
  assert.deepEqual(S.normalize(legacy), S.defaults);
});

test('invalid settings reject rather than coercing strings, unknown values or unsafe filenames', () => {
  for (const patch of [{embedTags: 'false'}, {workbenchLeftWidth: 0}, {downloadConcurrency: 1.5}, {duplicatePolicy: 'delete'}, {filenameTemplate: '../{title}'}, {filenameTemplate: '{unknown}'}, {filenameTemplate: ''}]) {
    assert.throws(() => S.validatePatch(patch));
  }
  assert.equal(S.templateError('{artist}-{id}{page}'), null);
});

test('background acknowledges writes only after storage completes and propagates failures', async () => {
  let listener;
  const writes = [];
  const context = {
    chrome: {
      runtime: {onMessage: {addListener: fn => { listener = fn; }}, onConnect: {addListener() {}}},
      storage: {local: {set: (patch, callback) => writes.push({patch, callback})}}
    }
  };
  vm.createContext(context);
  context.importScripts = () => vm.runInContext(fs.readFileSync(require.resolve('../lib/settings.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(require.resolve('../background/worker.js'), 'utf8'), context);
  const responses = [];
  listener({type: 'saveSettings', downloadConcurrency: 1}, {}, response => responses.push(response));
  listener({type: 'saveSettings', downloadConcurrency: 4}, {}, response => responses.push(response));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 1);
  assert.equal(responses.length, 0);
  writes[0].callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(responses[0].ok, true);
  assert.equal(writes.length, 2);
  assert.equal(writes[0].patch.downloadConcurrency, 1);
  assert.equal(writes[1].patch.downloadConcurrency, 4);
  context.chrome.runtime.lastError = {message: 'Storage unavailable'};
  writes[1].callback();
  assert.equal(responses[1].error, 'Storage unavailable');
});

test('file templates treat literal replacement sequences and tag-like titles as text', () => {
  const work = {id: '12', artist: '{title}', title: '$& {id} {page}', pageCount: 2, pageUrls: [{original: 'https://i.pximg.net/art.AVIF?q=x.png'}]};
  assert.equal(S.generateFilename(work, 0), '{title}-$& {id} {page}-12_p0.avif');
  assert.equal(S.generateFilename(work, 0, '{id}{page}'), '12_p0.avif');
  assert.equal(S.generateFilename(work, 0, null), S.generateFilename(work, 0));
});

test('long non-ASCII default filenames retain the artwork ID and unique page suffix', () => {
  const work = { artist:'猫'.repeat(80), title:'雪'.repeat(80), id: '1002003', pageCount: 5, pageUrls: [{original:'a.jpeg'}] };
  const name = S.generateFilename(work, 0);
  assert.match(name, /-1002003_p0\.jpeg$/);
  assert.ok(Buffer.byteLength(name) <= 220);
  assert.notEqual(S.generateFilename({...work,id:'1002004'},0), name);
});

test('truncated templates keep ID, page and separators in their chosen positions without duplicate tokens', () => {
  const work = { artist:'亲'.repeat(83), title:'🖼'.repeat(80), id:'26010358', pageCount:20, pageUrls:[] };
  for (const template of ['{id}{page}-{title}', '{page} {id} {title} {artist}', '{artist} {id} {title}{page}']) {
    const name = S.generateFilename(work,12,template);
    assert.equal(name.split(work.id).length,2);
    assert.equal(name.split('_p12').length,2);
    assert.ok(Buffer.byteLength(name) <= 220);
    assert.equal(name.indexOf('_p12') < name.indexOf(work.id),template.indexOf('{page}') < template.indexOf('{id}'));
    assert.equal(Buffer.from(name).toString(),name);
  }
});
