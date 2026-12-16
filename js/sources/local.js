// Biblioteca local en el propio dispositivo (iPhone: importada desde la app Archivos/iCloud).
// Los ficheros se guardan tal cual en IndexedDB: nunca se convierten ni se recomprimen.
// Se leen etiquetas (ISRC, ReplayGain, portada) y la calidad real de cada fichero.
import { scoreMatch, normalize } from '../match.js';

const DB = 'sonora-local', VER = 1;
let dbp = null;
let tracks = [];              // metadatos en memoria
const urls = new Map();       // id -> object URL (audio)
const coverUrls = new Map();  // id -> object URL (portada)

function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('meta', { keyPath: 'id' });
      db.createObjectStore('blobs');
      db.createObjectStore('covers');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const tx = async (stores, mode, fn) => {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(stores, mode);
    const out = fn(t);
    t.oncomplete = () => res(out?.result ?? out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('transacción cancelada (¿sin espacio?)'));
  });
};
const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function init() {
  try {
    const db = await open();
    tracks = await reqP(db.transaction('meta').objectStore('meta').getAll());
  } catch (e) { console.warn('[local] IndexedDB no disponible', e); tracks = []; }
  return tracks.length;
}

async function hashFile(file) {
  const head = await file.slice(0, 65536).arrayBuffer();
  const key = new TextEncoder().encode(`${file.name}|${file.size}|`);
  const buf = new Uint8Array(key.length + head.byteLength); buf.set(key); buf.set(new Uint8Array(head), key.length);
  const h = await crypto.subtle.digest('SHA-1', buf);
  return [...new Uint8Array(h)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Importa ficheros elegidos por el usuario. onProgress(i, total, nombre)
export async function importFiles(files, onProgress = () => {}) {
  const { parseBlob } = await import('../../vendor/music-metadata.js');
  const list = [...files].filter(f => /^audio\//.test(f.type) || /\.(flac|wav|aiff?|m4a|mp4|aac|mp3|ogg|opus|alac)$/i.test(f.name));
  let added = 0, skipped = 0; const errors = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    onProgress(i, list.length, f.name);
    try {
      const id = 'local:' + await hashFile(f);
      if (tracks.some(t => t.id === id)) { skipped++; continue; }
      const mm = await parseBlob(f, { duration: true });
      const c = mm.common, fm = mm.format, pic = c.picture?.[0];
      const codec = (fm.codec || fm.container || f.name.split('.').pop()).replace(/MPEG 1 Layer 3/i, 'MP3');
      const meta = {
        id, file: f.name, size: f.size, mime: f.type || 'audio/' + f.name.split('.').pop().toLowerCase(), addedAt: Date.now(),
        title: c.title || f.name.replace(/\.[^.]+$/, ''), artist: c.artist || c.albumartist || 'Desconocido', album: c.album || '',
        year: c.year || null, trackNumber: c.track?.no || null, duration: Math.round(fm.duration || 0), isrc: c.isrc?.[0] || null,
        hasCover: !!pic,
        replayGain: { track: c.replaygain_track_gain?.dB ?? null, peak: c.replaygain_track_peak?.ratio ?? null },
        quality: { codec, lossless: !!fm.lossless, bitDepth: fm.bitsPerSample || null, sampleRate: fm.sampleRate || null, bitrate: fm.bitrate ? Math.round(fm.bitrate / 1000) : null, channels: fm.numberOfChannels || 2, origin: 'medida' },
      };
      await tx(['meta', 'blobs', 'covers'], 'readwrite', t => {
        t.objectStore('meta').put(meta);
        t.objectStore('blobs').put(f, id);
        if (pic) t.objectStore('covers').put(new Blob([pic.data], { type: pic.format }), id);
      });
      tracks.push(meta); added++;
    } catch (e) { errors.push(`${f.name}: ${e.message}`); }
  }
  onProgress(list.length, list.length, '');
  return { added, skipped, errors, total: tracks.length };
}

export async function remove(id) {
  await tx(['meta', 'blobs', 'covers'], 'readwrite', t => { for (const s of ['meta', 'blobs', 'covers']) t.objectStore(s).delete(id); });
  tracks = tracks.filter(t => t.id !== id);
  for (const m of [urls, coverUrls]) { if (m.has(id)) URL.revokeObjectURL(m.get(id)); m.delete(id); }
}

export async function audioUrl(id) {
  if (urls.has(id)) return urls.get(id);
  const db = await open();
  const blob = await reqP(db.transaction('blobs').objectStore('blobs').get(id));
  if (!blob) throw new Error('el archivo ya no está en el dispositivo');
  const u = URL.createObjectURL(blob); urls.set(id, u); return u;
}

export async function coverUrl(id) {
  if (coverUrls.has(id)) return coverUrls.get(id);
  const db = await open();
  const blob = await reqP(db.transaction('covers').objectStore('covers').get(id));
  const u = blob ? URL.createObjectURL(blob) : ''; coverUrls.set(id, u); return u;
}

export async function usage() {
  const est = await navigator.storage?.estimate?.().catch(() => null);
  return { count: tracks.length, bytes: tracks.reduce((s, t) => s + (t.size || 0), 0), quota: est?.quota || null, persisted: await navigator.storage?.persisted?.().catch(() => false) };
}

export const toTrack = t => ({
  id: t.id, title: t.title, artist: t.artist, album: t.album, albumId: null, artistId: null,
  cover: t.hasCover ? 'local-cover:' + t.id : '', coverSmall: t.hasCover ? 'local-cover:' + t.id : '',
  duration: t.duration, isrc: t.isrc, trackNumber: t.trackNumber, local: true, quality: t.quality, year: t.year,
});

export const list = () => tracks.map(toTrack).sort((a, b) => a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album) || (a.trackNumber || 0) - (b.trackNumber || 0));
export const count = () => tracks.length;

export function searchLocal(q, limit = 20) {
  const words = normalize(q).split(' ').filter(Boolean);
  if (!words.length) return [];
  return tracks.filter(t => { const hay = normalize(`${t.title} ${t.artist} ${t.album}`); return words.every(w => hay.includes(w)); }).slice(0, limit).map(toTrack);
}

export const local = {
  id: 'local',
  name: 'Biblioteca local',
  async find(want) {
    const cand = t => ({ source: 'local', ref: t.id, title: t.title, artist: t.artist, duration: t.duration, isrc: t.isrc, quality: t.quality, replayGain: t.replayGain });
    if (String(want.id).startsWith('local:')) { const t = tracks.find(x => x.id === want.id); return t ? [{ ...cand(t), exact: true }] : []; }
    return tracks.filter(t => (want.isrc && t.isrc === want.isrc) || scoreMatch(want, t).score > 0).slice(0, 20).map(cand);
  },
};
