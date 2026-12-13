// Shared settings contract for the editor and background worker.
(() => {
  'use strict';
  const defaults = Object.freeze({
    workbenchPreloadOriginals: false,
    workbenchDensity: 'balanced', workbenchLeftWidth: 340,
    embedTags: true, downloadConcurrency: 3, duplicatePolicy: 'skip',
    multiDownloadDefault: 'ask', filenameTemplate: '{artist}-{title}-{id}'
  });
  const choices = {
    workbenchDensity: ['balanced', 'compact', 'filmstrip'],
    duplicatePolicy: ['skip', 'rename', 'overwrite'],
    multiDownloadDefault: ['ask', 'all']
  };
  const ranges = { downloadConcurrency: [1, 6], workbenchLeftWidth: [240, 520] };
  function templateError(value) {
    if (typeof value !== 'string' || !value.trim()) return 'empty';
    if (value.length > 160) return 'length';
    if (/[{}]/.test(value.replace(/\{(?:artist|title|id|page)\}/g, ''))) return 'token';
    if (/[\u0000-\u001f\u007f\\/:*?"<>|]/.test(value) || /^[. ]+$/.test(value)) return 'characters';
    return null;
  }
  function validatePatch(input) {
    const result = {};
    for (const key of Object.keys(defaults)) {
      if (!Object.hasOwn(input, key)) continue;
      const value = input[key];
      if (typeof defaults[key] === 'boolean' && typeof value !== 'boolean') throw new Error(key);
      if (choices[key] && !choices[key].includes(value)) throw new Error(key);
      if (ranges[key] && (!Number.isInteger(value) || value < ranges[key][0] || value > ranges[key][1])) throw new Error(key);
      if (key === 'filenameTemplate' && templateError(value)) throw new Error(key);
      result[key] = key === 'filenameTemplate' ? value.trim() : value;
    }
    return result;
  }
  function normalize(input = {}) {
    const result = { ...defaults };
    for (const key of Object.keys(defaults)) {
      if (!input || !Object.hasOwn(input, key)) continue;
      try { Object.assign(result, validatePatch({ [key]: input[key] })); } catch { /* Keep the safe default. */ }
    }
    return result;
  }
  function sanitize(name) {
    return String(name ?? '').replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, '_')
      .replace(/[\ud800-\udfff]/gu, '\ufffd').replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '');
  }

  // Count code points and UTF-8 bytes together. Never split a surrogate pair.
  function shorten(value, chars, bytes = Infinity) {
    let units = 0, count = 0, size = 0, cut = 0;
    for (const character of value) {
      const code = character.codePointAt(0);
      size += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
      if (++count > chars || size > bytes) return value.slice(0, cut) + '...';
      units += character.length;
      if (count <= chars - 3 && size <= bytes - 3) cut = units;
    }
    return value;
  }

  function generateFilename(work, pageIndex, template = defaults.filenameTemplate) {
    if (templateError(template)) template = defaults.filenameTemplate;
    const id = sanitize(work.id) || 'pixiv-image';
    const page = work.pageCount > 1 ? '_p' + pageIndex : '';
    const url = work.pageUrls?.[pageIndex]?.original || '';
    const ext = url.split(/[?#]/, 1)[0].match(/\.(?:png|jpe?g|gif|webp|avif)$/i)?.[0].toLowerCase() || '.png';
    const artist = sanitize(work.artist), title = sanitize(work.title);
    // A title containing "$&" or "{id}" is literal, never another substitution.
    const render = limit => {
      const values = { artist: shorten(artist, Math.min(50, limit)), title: shorten(title, limit), id, page };
      const name = sanitize(template.replace(/\{(artist|title|id|page)\}/g, (_, key) => values[key])) || id;
      return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i.test(name) ? '_' + name : name;
    };
    let name = render(80);
    let suffix = template.includes('{page}') ? '' : page;
    const fit = value => shorten(value, 200 - suffix.length, 220 - ext.length - suffix.length);
    if (fit(name) !== name) {
      // Shorten only variable text first. Preserve the user's order and
      // separators, including ID and page tokens placed before long titles.
      let low = 3, high = 79, best;
      while (low <= high) {
        const middle = (low + high) >> 1;
        const candidate = render(middle);
        if (fit(candidate) === candidate) { best = candidate; low = middle + 1; }
        else high = middle - 1;
      }
      if (best) return best + suffix + ext;
      // A template of mostly literal text can overflow by itself.
      const tail = (template.includes('{id}') && /^\d+$/.test(id) && id.length < 40 ? '-' + id : '') + page;
      suffix = tail;
      if (tail && name.endsWith(tail)) name = name.slice(0, -tail.length);
      name = fit(name);
    }
    return name + suffix + ext;
  }

  // Keep adjacent artwork IDs together for batched saves. Each new mark
  // touches one small list even if years of older history are present.
  const seenBuckets = Array.from({length:128}, (_, index) => 'pp_seen_' + index);
  const seenKey = id => seenBuckets[(Number(id) >>> 7) & 127];
  const api = { defaults, validatePatch, normalize, templateError, generateFilename, seenBuckets, seenKey };
  globalThis.PixivPlusSettings = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
