const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('the extension loads no legacy hover UI or thumbnail injection', () => {
  const manifest = JSON.parse(read('manifest.json'));
  const scripts = manifest.content_scripts.flatMap(entry => entry.js || []);
  assert.ok(scripts.includes('content/workbench.js'));
  assert.ok(!scripts.includes('content/hover-preview.js'));
  assert.ok(!manifest.content_scripts.flatMap(entry => entry.css || []).includes('content/style.css'));
  for (const file of [...scripts, 'popup/popup.js']) {
    assert.doesNotMatch(read(file), /PixivPlusHover|addDownloadIcon|markDownloadedWorks|updateThumbnailState|hoverPreview|hoverDelay|previewBehavior|workbenchEnabled|ppw-original\b/);
  }
});

test('loading a feed does not initialize the download queue and two clicks share a single setup', async () => {
  let starts = 0;
  const window = { PixivPlusDownload: {}, PixivPlusDownloadPanel: { init() { starts++; } } };
  vm.runInNewContext(read('content/main.js'), { window });
  assert.equal(starts, 0);
  const first = window.PixivPlusLoadDownloads();
  const second = window.PixivPlusLoadDownloads();
  assert.equal(first, second);
  assert.equal(await first, window.PixivPlusDownload);
  assert.equal(starts, 1);
});

test('the download loader recovers from interrupted initialization', async () => {
  let starts = 0;
  const window = { PixivPlusDownload: {}, PixivPlusDownloadPanel: { init() {
    if (!starts++) throw new Error('Interrupted');
  } } };
  vm.runInNewContext(read('content/main.js'), { window });
  await assert.rejects(window.PixivPlusLoadDownloads(), /Interrupted/);
  assert.equal(await window.PixivPlusLoadDownloads(), window.PixivPlusDownload);
  assert.equal(starts, 2);
});
