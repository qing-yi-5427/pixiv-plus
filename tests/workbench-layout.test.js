const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const source = fs.readFileSync(
  path.join(__dirname, '..', 'content', 'workbench.js'),
  'utf8'
);

test('workbench scrolls the feed independently of the artwork stage', () => {
  assert.match(source, /\.ppw-body\s*\{[^}]*grid-template-rows:minmax\(0,1fr\)/);
  assert.match(source, /\.ppw-feed\s*\{[^}]*overflow:auto/);
  assert.match(source, /\.ppw-stage\s*\{[^}]*min-height:0/);
});

test('metadata and controls stay outside the stage without layout reads during panning', () => {
  const stage = source.slice(source.indexOf('<div class="ppw-stage"'), source.indexOf('<footer>'));
  assert.match(stage, /id="ppw-image"/);
  assert.doesNotMatch(stage, /ppw-facts|ppw-tags|ppw-page-nav|ppw-zoom|ppw-current-title/);
  for (const fn of ['onPointerMove', 'applyTransform']) {
    const body = source.split('function ' + fn + '(')[1].split('\n  }')[0];
    assert.doesNotMatch(body, /getBoundingClientRect|offsetHeight|clientWidth|getComputedStyle/);
  }
  assert.match(source, /new ResizeObserver/);
  assert.match(source, /@keyframes reveal/);
  assert.match(fs.readFileSync(require.resolve('../lib/ui.js'),'utf8'), /prefers-reduced-motion:reduce/);
});

test('the square keyboard target owns its size even when far-away images are released', () => {
  assert.match(source, /\.ppw-feed\s*\{[^}]*display:flex[^}]*flex-wrap:wrap[^}]*align-content:flex-start/);
  assert.match(source, /\.ppw-thumb\s*\{[^}]*flex:0 0 calc\([^}]*var\(--cols\)[^}]*height:auto;aspect-ratio:1/);
  assert.match(source, /new IntersectionObserver/);
  assert.match(source, /if \(isIntersecting\) mountThumbnail/);
  assert.match(source, /target\.replaceChildren\(\)/);
  assert.match(source, /thumbObserver\.disconnect\(\)/);
});

test('feed pagination keeps a numeric input and native URL navigation', () => {
  assert.match(source, /id="ppw-feed-prev"/);
  assert.match(source, /id="ppw-feed-page"[^>]+inputmode="numeric"/);
  assert.match(source, /id="ppw-feed-next"/);
  assert.match(source, /function navigateFeedPage\(page\)[\s\S]*?location\.assign\(url\.href\)/);
  assert.doesNotMatch(source, /ppw-launcher|showOriginalPage|workbenchEnabled|userCollapsed/);
  assert.match(source, /#ppw-feed-page\s*\{[^}]*text-align:center/);
});

test('workbench bookmarks through Pixiv AJAX helpers and never opens the legacy form', () => {
  assert.match(source, /const nativeButton = nativeBookmarkButton\(workId\)/);
  assert.match(source, /BOOKMARK_NOT_CONFIRMED/);
  assert.match(source, /PixivPlusAPI\.bookmarkWork\(workId\)/);
  assert.match(source, /PixivPlusAPI\.unbookmarkWork\(workId, fresh\.bookmarkId\)/);
  assert.doesNotMatch(source, /bookmark_add\.php/);
});

test('read state persists by artwork id and page counts only loaded unread works', () => {
  assert.match(source, /const SEEN_WORKS_STORAGE_KEY = 'workbenchSeenWorkIds'/);
  assert.match(source, /chrome\.runtime\.sendMessage\(\{ type: 'markWorkSeen', workId: normalized \}/);
  assert.match(source, /for \(const key of PixivPlusSettings.seenBuckets\) seenLists.set/);
  assert.match(source, /if \(!seenWorkIds\.has\(record\.id\)\) unreadCount\+\+;/);
  assert.match(source, /if \(!seenWorkIds\.has\(record\.id\)\) button\.append\(createUnreadMarker\(\)\)/);
  assert.match(source, /function markWorkSeen[\s\S]*?unreadCount--/);
});
