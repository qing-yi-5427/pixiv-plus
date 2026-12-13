const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(require.resolve('../content/download-panel.js'), 'utf8');

function harness() {
  const paints = [], timers = [], history = [];
  const window = { PixivPlusDownload: { forgetDownload() {} } };
  const context = { window,
    requestAnimationFrame: fn => paints.push(fn),
    setTimeout: fn => timers.push(fn), clearTimeout() {},
    chrome: { runtime: { sendMessage(message, respond) { history.push(message.item); respond({ok:true}); } } }
  };
  const hooks = `
    panel = { hidden: false };
    window.jobs = downloads;
    window.progress = () => totalProgress;
    window.counts = () => Object.values(groups).map(s => s.size).join();
    render = () => { window.renders = (window.renders || 0) + 1; };
  `;
  vm.runInNewContext(source.replace('  window.PixivPlusDownloadPanel = {', hooks + '  window.PixivPlusDownloadPanel = {'), context);
  return { window, history, paints, timers, update:(id,state,fields) => window.PixivPlusDownloadPanel.updateDownload({id:String(id),filename:'a.png',state,...fields}) };
}

test('500 jobs and high-rate progress coalesce to one frame with no collapsed rows', () => {
  const { update, window, paints } = harness();
  for (let id = 0; id < 500; id++) update(id, 'queued');
  for (let i = 0; i < 500; i++) update(0, 'in_progress', {bytesReceived:i, totalBytes:1000});
  assert.equal(window.jobs.size, 500);
  assert.ok([...window.jobs.values()].every(job => !job.row));
  assert.equal(window.counts(), '1,499,0,0');
  assert.equal(window.progress(), 50);
  assert.equal(paints.length, 1);
  paints.shift()();
  assert.equal(window.renders, 1);
  update(1,'in_progress',{bytesReceived:1,totalBytes:4});
  assert.equal(window.progress(), 75);
  assert.equal(paints.length, 1);
});

test('failed jobs remain available and retries neither leak progress nor duplicate history', () => {
  const { update, window, history, timers } = harness();
  update(1,'queued',{workId:'123'});
  update(1,'in_progress',{speed:'Saving...'});
  update(1,'interrupted',{error:'No space'});
  assert.equal(window.progress(), 0);
  assert.equal(window.counts(),'0,0,1,0');
  assert.equal(timers.length,0);
  update(1,'queued');
  update(1,'complete');
  update(1,'complete');
  assert.equal(window.counts(),'0,0,0,1');
  assert.deepEqual(history.map(item=>[item.workId,item.state]),[['123','interrupted'],['123','complete']]);
  timers[0]();
  assert.equal(window.jobs.size, 0);
});
