const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { crc32 } = require('node:zlib');

function loadTagger() {
  const source = fs.readFileSync(require.resolve('../content/bookmark-download.js'), 'utf8');
  const context = { Blob, TextEncoder, window:{}, chrome:{runtime:{},
    storage:{local:{get:(_defaults,cb)=>cb(_defaults)},onChanged:{addListener(){}}}
  }};
  context.PixivPlusSettings = require('../lib/settings.js');
  vm.runInNewContext(source.replace('  window.PixivPlusDownload = {','  window.inject = injectTags;\n  window.PixivPlusDownload = {'),context);
  return context.window.inject;
}

const tag = loadTagger();
test('PNG iTXt CRC is valid, comma tags stay intact and pixel data is byte-identical', async () => {
  const png = fs.readFileSync(require.resolve('../icons/icon48.png'));
  const original = new Blob([png], {type:'application/octet-stream'});
  original.arrayBuffer = () => assert.fail('Full-image JS copy');
  const tagged = await tag(original, ['a, b', '〇<>&', 'bad\u0000control']);
  const result = Buffer.from(await tagged.arrayBuffer());
  const length = result.readUInt32BE(33);
  assert.equal(tagged.type,'image/png');
  assert.equal(result.toString('ascii',37,41),'iTXt');
  assert.equal(result.readUInt32BE(41 + length),crc32(result.subarray(37,41 + length)));
  const xmp = result.toString('utf8',41,41+length);
  assert.ok(xmp.startsWith('XML:com.adobe.xmp\0\0\0\0\0'));
  assert.ok(xmp.includes('<rdf:li>a, b</rdf:li><rdf:li>〇&lt;&gt;&amp;</rdf:li><rdf:li>badcontrol</rdf:li>'));
  assert.deepEqual(Buffer.concat([result.subarray(0,33),result.subarray(45+length)]),png);
});

test('JPEG metadata preserves the leading JFIF marker, length and complete source bytes', async () => {
  const jpeg = Buffer.from([255,216,255,224,0,7,74,70,73,70,0,255,219,0,2,255,217]);
  const original = new Blob([jpeg], {type:'image/jpeg'});
  original.arrayBuffer = () => assert.fail('Full-image JS copy');
  const result = Buffer.from(await (await tag(original,['hello'])).arrayBuffer());
  assert.equal(result.readUInt16BE(11),0xffe1);
  const end = 13 + result.readUInt16BE(13);
  assert.ok(result.toString('utf8',15,end).startsWith('http://ns.adobe.com/xap/1.0/\0'));
  assert.ok(result.toString('utf8',15,end).endsWith('<?xpacket end="w"?>'));
  assert.deepEqual(Buffer.concat([result.subarray(0,11),result.subarray(end)]),jpeg);
  await assert.rejects(tag(original,['画'.repeat(30000)]),/Too many tags/);
});

test('a mismatched MIME type or broken header cannot turn another format into a JPEG or PNG',async()=>{
  for (const input of [
    new Blob(['GIF89a...'],{type:'image/png'}),
    new Blob([Uint8Array.of(255,216,255,224,255,255)],{type:'image/jpeg'}),
    new Blob([Uint8Array.of(137,80,78,71)],{type:'image/png'}),
    new Blob(['RIFF....WEBP'],{type:'image/webp'})
  ]) assert.equal(await tag(input,['x']),input);
});
