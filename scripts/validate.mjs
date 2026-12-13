import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const root = resolve(import.meta.dirname, '..');
const manifest = readJson('manifest.json');
const pkg = readJson('package.json');
const errors = [];
const expect = (value, expected, label) => {
  if (!isDeepStrictEqual(value, expected)) errors.push('unexpected ' + label);
};

if (manifest.manifest_version !== 3) errors.push('manifest_version must be 3');
if (manifest.version !== pkg.version) errors.push('manifest.json and package.json versions differ');
expect(manifest.default_locale, 'en', 'default locale');
if (!manifest.name.startsWith('__MSG_')) errors.push('manifest name must be localized');
if (!manifest.description.startsWith('__MSG_')) errors.push('manifest description must be localized');
if (manifest.content_security_policy?.extension_pages !== "script-src 'self'; object-src 'self'; base-uri 'self'") {
  errors.push('extension_pages CSP must allow bundled code only');
}

const pixiv = '*://www.pixiv.net/';
expect(manifest.permissions, ['storage', 'declarativeNetRequest'], 'permissions');
expect(manifest.host_permissions, [pixiv + '*', '*://i.pximg.net/*'], 'host permissions');
expect(manifest.optional_permissions || [], [], 'optional permissions');
expect(manifest.optional_host_permissions || [], [], 'optional host permissions');
const routes = [pixiv + 'bookmark_new_illust.php*', pixiv + '*/bookmark_new_illust.php*'];
const scripts = ['lib/settings.js', 'lib/workbench-model.js', 'lib/pixiv-api.js',
  'lib/original-cache.js', 'content/main.js', 'lib/ui.js', 'content/workbench.js'];
const downloads = ['lib/directory.js', 'lib/download-ui.js', 'content/download-panel.js', 'content/bookmark-download.js'];
expect(manifest.content_scripts, [
  { matches: routes, js: [...scripts, 'content/bootstrap.js'], run_at: 'document_idle' },
  { matches: [pixiv + '*'], exclude_matches: routes, js: ['content/bootstrap.js'], run_at: 'document_idle' }
], 'content script routes or load order');
expect(manifest.web_accessible_resources, [scripts, downloads].map(resources => ({ matches:[pixiv + '*'], resources })), 'SPA resources or scope');
expect(manifest.options_ui, { page: 'popup/popup.html?view=page', open_in_tab: true }, 'settings page');
expect(manifest.action?.default_popup, 'popup/popup.html', 'popup page');
expect(manifest.background, { service_worker: 'background/worker.js' }, 'service worker');
expect(manifest.declarative_net_request?.rule_resources, [{ id: 'pixiv_referer', enabled: true, path: 'rules.json' }], 'rulesets');
expect(readJson('rules.json'), [{
  id: 1, priority: 1,
  action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://www.pixiv.net/' }] },
  condition: { requestDomains: ['i.pximg.net'], resourceTypes: ['image', 'xmlhttprequest'] }
}], 'Referer rule or target');

const requiredFiles = [
  'manifest.json', 'rules.json', 'background/worker.js', 'content/bootstrap.js', ...scripts, ...downloads, 'popup/popup.html',
  'popup/popup.js', 'popup/popup.css', '_locales/en/messages.json',
  '_locales/zh_CN/messages.json', 'icons/icon16.png', 'icons/icon48.png',
  'icons/icon128.png'
];
for (const file of requiredFiles) {
  try { statSync(join(root, file)); } catch { errors.push(`missing required file: ${file}`); }
}

const localeKeys = new Set(Object.keys(readJson('_locales/en/messages.json')));
const used = new Set([manifest.name, manifest.description].map(value => value.slice(6, -2)));
for (const key of used) if (!localeKeys.has(key)) errors.push('untranslated key: ' + key);
for (const key of localeKeys) if (!used.has(key)) errors.push('unused key: ' + key);
for (const [locale, messages] of [
  ['en', readJson('_locales/en/messages.json')],
  ['zh_CN', readJson('_locales/zh_CN/messages.json')]
]) {
  for (const key of localeKeys) if (!messages[key]?.message) errors.push(`${locale} missing message: ${key}`);
  for (const key of Object.keys(messages)) if (!localeKeys.has(key)) errors.push(`${locale} has unexpected message: ${key}`);
}

for (const file of walk(root)) {
  const rel = relative(root, file);
  if (rel.startsWith('.git/') || rel.startsWith('dist/')) continue;
  if (extname(file) === '.js' || extname(file) === '.mjs') {
    try { execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }); }
    catch { errors.push(`JavaScript syntax check failed: ${rel}`); }
    const source = readFileSync(file, 'utf8');
    if (/^(background|content|lib|popup)\//.test(rel)) {
      const withoutLoader = ['content/bootstrap.js', 'content/main.js'].includes(rel) ? source.replace('import(chrome.runtime.getURL(file))', '') : source;
      if (/\bimport\s*\(/.test(withoutLoader)) errors.push('unexpected dynamic import: ' + rel);
    }
    if (/\beval\s*\(|\bnew\s+Function\s*\(|\bimportScripts\s*\(\s*['"]https?:/i.test(source)) {
      errors.push(`possible remote/dynamic code execution: ${rel}`);
    }
    if (/\.innerHTML\s*=\s*`[^`]*\$\{/s.test(source) || /\bon(?:error|load|click)\s*=\s*["']/i.test(source)) {
      errors.push(`dynamic HTML or inline event handler found: ${rel}`);
    }
    if (/^(background|content|lib|popup)\//.test(rel) && /console\.log\s*\(/.test(source)) {
      errors.push(`debug console.log found: ${rel}`);
    }
  }
  if (extname(file) === '.html') {
    const source = readFileSync(file, 'utf8');
    if (/<script[^>]+src=['"]https?:/i.test(source)) errors.push(`remote script found: ${rel}`);
    if (/<script(?![^>]+src=)[^>]*>/i.test(source)) errors.push(`inline script found: ${rel}`);
  }
}

if (errors.length) {
  console.error(`Validation failed:\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
console.log(`Validated PixivPlus ${manifest.version}: manifest, permissions, locales, CSP and source checks passed.`);

function readJson(path) {
  return JSON.parse(readFileSync(join(root, path), 'utf8'));
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && ['.git', 'dist', 'node_modules', '_metadata'].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}
