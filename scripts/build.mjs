import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (file, encoding = 'utf8') => readFileSync(join(root, file), encoding);
const manifest = JSON.parse(read('manifest.json'));
if (!/^\d+(\.\d+){0,3}$/.test(manifest.version)) throw new Error('Invalid version');
const dist = join(root, 'dist');
const preview = process.argv.includes('--preview');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const output = join(dist, `pixiv-plus-${preview ? 'preview-' + stamp : manifest.version}.zip`);
const checksumOutput = `${output}.sha256`;
const verify = process.argv.includes('--verify') ||
  (process.argv.includes('--verify-existing') && existsSync(output) && existsSync(checksumOutput));
if (preview && verify) throw new Error('Choose either --preview or --verify');
if (!verify && (existsSync(output) || existsSync(checksumOutput))) {
  throw new Error('Refusing to overwrite an existing release. Bump the version or use npm run build -- --preview.');
}

const [{ transformSync }, { minify_sync }, { unzipSync }, { icon }, { default: zopfli }, { crc32 }] = await Promise.all([
  import('esbuild'), import('terser'), import('fflate'), import('./icons.mjs'), import('@gfx/zopfli'), import('node:zlib')
]);
const entries = {};
const add = (name, data) => { entries[name] = Buffer.from(data); };
const minify = (text, loader = 'js') => transformSync(text, {
  loader, target: 'chrome' + manifest.minimum_chrome_version, minify: true,
  legalComments: 'none', charset: 'utf8', logLevel: 'error'
}).code.trim();

// Only transform static shadow templates. Keep whitespace in inline text.
function compactMarkup(html) {
  return html.trim().replace(/\n\s*</g, '<').replace(/="([\w-]+)"(?=[\s>])/g, '=$1');
}

function compile(source) {
  const prepared = source.replace(/(const (?:skin|css)|style\.textContent|\w+\.innerHTML) = `([^`]*)`/g, (original, property, text) => {
    if (text.includes('${') || text.includes('\\')) return original;
    const compact = property.endsWith('.innerHTML') ? compactMarkup(text) : minify(text, 'css');
    return property + '=' + JSON.stringify(compact);
  });
  // Standard variable minification only. Chrome APIs, DOM identifiers and
  // message properties cross bundle boundaries and must stay intact.
  return minify_sync(minify(prepared), {
    ecma: 2022, toplevel: true, compress: { passes: 2, sequences: false }, format: { comments: false }
  }).code;
}

// Package a fixed allowlist only. Never include local screenshots, tests,
// browser-generated rules, stale bundles, development packages or editor files.
const feed = manifest.content_scripts[0];
const workbench = ['lib/workbench-model.js', 'lib/pixiv-api.js', 'lib/original-cache.js',
  'content/main.js', 'lib/ui.js', 'content/workbench.js'];
const downloads = ['lib/download-ui.js', 'content/download-panel.js', 'content/bookmark-download.js'];
if (JSON.stringify(feed.js) !== JSON.stringify(['lib/settings.js', ...workbench, 'content/bootstrap.js'])) throw new Error('Unexpected content script order');
const bundle = 'content/app.js';
add(bundle, compile(workbench.map(file => read(file)).join('\n;\n')));
add('content/download.js', compile(downloads.map(file => read(file)).join('\n;\n')));
feed.js = ['lib/settings.js', bundle, 'content/bootstrap.js'];
manifest.web_accessible_resources[0].resources = feed.js.slice(0, -1);
manifest.web_accessible_resources[1].resources = ['lib/directory.js', 'content/download.js'];
// An unpacked upgrade may reuse the previous service worker when only
// its contents change. Give each release a new script URL in the same scope.
const worker = manifest.background.service_worker;
manifest.background.service_worker = `background/worker-${manifest.version}.js`;
add(manifest.background.service_worker, compile(read(worker)));
add('manifest.json', JSON.stringify(manifest));
for (const file of ['lib/directory.js', 'lib/settings.js', 'content/bootstrap.js', 'popup/popup.js']) add(file, compile(read(file)));
for (const file of ['rules.json', '_locales/en/messages.json', '_locales/zh_CN/messages.json']) add(file, JSON.stringify(JSON.parse(read(file))));
add('popup/popup.html', compactMarkup(read('popup/popup.html')));
add('popup/popup.css', minify(read('popup/popup.css'), 'css'));

// Keep the generated indexed icons byte-identical to the checked-in assets.
for (const size of [16, 48, 128]) {
  const file = 'icons/icon' + size + '.png';
  const bytes = read(file, null);
  if (!icon(size).equals(bytes)) throw new Error('Icon differs from scripts/icons.mjs: ' + file);
  add(file, bytes);
}

// The data and CRCs are known up front. Write ordinary, seekable ZIP32
// records, avoiding a streaming descriptor per entry. Files are fixed ASCII
// paths from the allowlist. The DOS date is 2000-01-01 in every timezone.
const local = [], directory = [];
let offset = 0;
for (const [filename, data] of Object.entries(entries)) {
  const name = Buffer.from(filename);
  const deflated = await zopfli.deflateAsync(data, { numiterations: 40 });
  const compressed = deflated.length < data.length;
  const payload = compressed ? deflated : data;
  const file = Buffer.alloc(30);
  file.writeUInt32LE(0x04034b50);
  file.writeUInt16LE(20, 4); // PKZIP 2.0
  file.writeUInt16LE(compressed ? 8 : 0, 8);
  file.writeUInt16LE(0x2821, 12);
  file.writeUInt32LE(crc32(data), 14);
  file.writeUInt32LE(payload.length, 18);
  file.writeUInt32LE(data.length, 22);
  file.writeUInt16LE(name.length, 26);
  local.push(file, name, payload);
  const record = Buffer.alloc(46);
  record.writeUInt32LE(0x02014b50);
  record.writeUInt16LE(20, 4);
  file.copy(record, 6, 4); // Shared fields through the extra field length
  record.writeUInt32LE(offset, 42);
  directory.push(record, name);
  offset += file.length + name.length + payload.length;
}
const index = Buffer.concat(directory);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50);
end.writeUInt16LE(Object.keys(entries).length, 8);
end.writeUInt16LE(Object.keys(entries).length, 10);
end.writeUInt32LE(index.length, 12);
end.writeUInt32LE(offset, 16);
const zip = Buffer.concat([...local, index, end]);
const unpacked = unzipSync(zip);
for (const [file, bytes] of Object.entries(entries)) {
  if (!bytes.equals(unpacked[file])) throw new Error('Archive verification failed: ' + file);
}
const checksum = createHash('sha256').update(zip).digest('hex');
const raw = Object.values(entries).reduce((sum, bytes) => sum + bytes.length, 0);
const scriptBytes = manifest.content_scripts.map(({ js }) => js.reduce((sum, file) => sum + entries[file].length, 0));
const hashLine = `${checksum}  ${basename(output)}\n`;
console.log(`Content scripts: ${scriptBytes[0]} bytes on the feed, ${scriptBytes[1]} bytes elsewhere.`);
if (verify) {
  if (!zip.equals(readFileSync(output)) || hashLine !== readFileSync(checksumOutput, 'utf8')) {
    throw new Error('The existing release or checksum differs from this source build.');
  }
  console.log(`Verified ${basename(output)} and its SHA-256 by a byte-identical rebuild (${zip.length} bytes).`);
  process.exit(0);
}
mkdirSync(dist, { recursive: true });
writeFileSync(output, zip, { flag: 'wx' });
try {
  writeFileSync(checksumOutput, hashLine, { flag: 'wx' });
} catch (error) {
  unlinkSync(output);
  throw error;
}
console.log(`Built ${output} (${zip.length} bytes, unpacked ${raw} bytes, SHA-256 ${checksum})`);
