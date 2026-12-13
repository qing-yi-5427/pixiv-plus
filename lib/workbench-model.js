// Preserve first discovery order. Feed placeholders never replace API details.
(() => {
  'use strict';

  function extractWorkId(href) {
    return typeof href === 'string'
      ? href.match(/^(?:(?:https?:)?\/\/www\.pixiv\.net)?\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?artworks\/(\d+)\/?(?:[?#]|$)/i)?.[1] || null
      : null;
  }

  function normalize(record, id) {
    return {
      id,
      title: String(record.title || ''),
      artist: String(record.artist || ''),
      thumbUrl: String(record.thumbUrl || ''),
      pageCount: Math.max(1, Number.parseInt(record.pageCount, 10) || 1),
      isUgoira: Boolean(record.isUgoira),
      loaded: Boolean(record.loaded)
    };
  }

  function createStore() {
    const positions = new Map();
    const records = [];
    const indexOf = id => positions.get(String(id)) ?? -1;
    const get = id => records[indexOf(id)] || null;
    function merge(discovered) {
      const added = [], updated = [];
      const initialSize = records.length;
      for (const candidate of discovered || []) {
        const id = String(candidate?.id || '');
        if (!/^\d+$/.test(id)) continue;
        const index = indexOf(id);
        if (index < 0) {
          const next = normalize(candidate, id);
          positions.set(id, records.length);
          records.push(next);
          added.push(next);
          continue;
        }
        const current = records[index];
        let changed = false;
        for (const key of ['title', 'artist', 'thumbUrl']) {
          const value = candidate[key];
          if (!value || value === current[key] || (current.loaded && current[key] && !candidate.loaded)) continue;
          current[key] = String(value);
          changed = true;
        }
        if (candidate.loaded) {
          const { pageCount, isUgoira } = normalize(candidate, id);
          if (!current.loaded || current.pageCount !== pageCount || current.isUgoira !== isUgoira) {
            Object.assign(current, { loaded: true, pageCount, isUgoira });
            changed = true;
          }
        }
        if (changed && index < initialSize) updated.push(current);
      }
      return { added, updated };
    }
    function update(id, patch) {
      const current = get(id);
      return current ? Object.assign(current, normalize({ ...current, ...patch }, current.id)) : null;
    }
    return {
      merge, update, get, indexOf, at: index => records[index], all: () => records.slice(),
      clear() { positions.clear(); records.length = 0; },
      get size() { return records.length; }
    };
  }

  window.PixivPlusWorkbenchModel = { extractWorkId, createStore };
})();
