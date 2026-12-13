const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'lib', 'workbench-model.js'),
  'utf8'
);

function loadModel() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(source, context);
  return context.window.PixivPlusWorkbenchModel;
}

test('workbench extracts artwork ids only from valid artwork links', () => {
  const model = loadModel();
  assert.equal(model.extractWorkId('https://www.pixiv.net/artworks/123456'), '123456');
  assert.equal(model.extractWorkId('/users/123456'), null);
  assert.equal(model.extractWorkId(null), null);
});

test('workbench store preserves discovery order and enriches records', () => {
  const model = loadModel();
  const store = model.createStore();
  const first = store.merge([
    { id: '20', title: 'Twenty', thumbUrl: '20.jpg' },
    { id: '10', title: 'Ten', thumbUrl: '10.jpg' },
    { id: '20', artist: 'Artist' }
  ]);
  store.update('20', { pageCount: 4, isUgoira: false, loaded: true });

  assert.deepEqual(JSON.parse(JSON.stringify(first.added.map(item => item.id))), ['20', '10']);
  assert.deepEqual(JSON.parse(JSON.stringify(store.all().map(item => item.id))), ['20', '10']);
  assert.equal(store.get('20').artist, 'Artist');
  assert.equal(store.get('20').pageCount, 4);
  assert.equal(store.indexOf('10'), 1);
});

test('localized links work while lookalike domains, query strings and nonnumeric suffixes are ignored', () => {
  const {extractWorkId} = loadModel();
  assert.equal(extractWorkId('/en/artworks/123?ref=feed'), '123');
  assert.equal(extractWorkId('https://www.pixiv.net/zh-cn/artworks/99/#page'), '99');
  for (const invalid of ['https://example.com/artworks/5','/users/1?next=/artworks/7','/artworks/1oops','/artworks/1/draft']) {
    assert.equal(extractWorkId(invalid), null);
  }
});

test('identical scans do no work and placeholders cannot undo metadata enrichment', () => {
  const store = loadModel().createStore();
  const card = {id:'1', title:'placeholder', thumbUrl:'small.png'};
  store.merge([card]);
  assert.equal(store.merge([card]).updated.length, 0);
  store.update(1, {title:'actual', pageCount:3, loaded:true});
  assert.equal(store.merge([card]).updated.length, 0);
  assert.equal(store.at(0).title, 'actual');
  assert.equal(store.at(0).pageCount, 3);
  store.clear();
  assert.equal(store.size, 0);
  assert.equal(store.get('1'), null);
  assert.equal(store.indexOf(1), -1);
});
