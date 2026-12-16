// Fachada de datos: todo se resuelve en el navegador (sin servidor). Mantiene la misma
// interfaz que usaba la interfaz cuando había servidor.
import * as catalog from './catalog.js';
import * as lib from './sources/local.js';
import { resolve, urlFor, forget } from './resolve.js';
import { store } from './store.js';
import { fetchJSON, TTLCache } from './net.js';

const lyricsCache = new TTLCache(6 * 3600_000);
const probeCache = new TTLCache(3600_000);

export const api = {
  async search(q) {
    const [remote, local] = await Promise.all([catalog.search(q).catch(e => ({ tracks: [], artists: [], albums: [], error: e.message })), lib.searchLocal(q)]);
    return { ...remote, local };
  },
  charts: () => catalog.charts(),
  album: id => catalog.album(id),
  artist: id => catalog.artist(id),
  track: id => catalog.track(id),
  resolve: (track, opts) => resolve(track, opts),
  forget, urlFor,

  // Calidad medida leyendo la cabecera real del fichero remoto (FLAC STREAMINFO, cabecera MP3…)
  probe(choice) {
    return probeCache.wrap(choice.source + choice.ref, async () => {
      const url = await urlFor(choice);
      const r = await fetch(url, { headers: { Range: 'bytes=0-262143' }, signal: AbortSignal.timeout(12000) });
      const total = Number((r.headers.get('content-range') || '').split('/')[1]) || undefined;
      const buf = new Uint8Array(await r.arrayBuffer());
      const { parseBuffer } = await import('../vendor/music-metadata.js');
      const mm = await parseBuffer(buf, { mimeType: r.headers.get('content-type') || undefined, size: total }, { duration: false, skipCovers: true });
      const f = mm.format;
      return {
        codec: (f.codec || f.container || '').replace(/MPEG 1 Layer 3/i, 'MP3'), lossless: !!f.lossless,
        bitDepth: f.bitsPerSample || null, sampleRate: f.sampleRate || null,
        // En MP3 VBR la cabecera parcial no da un bitrate fiable: mejor no inventarlo
        bitrate: f.bitrate && f.bitrate >= 32000 && !(f.codecProfile || '').startsWith('V') ? Math.round(f.bitrate / 1000) : null,
        channels: f.numberOfChannels || null, origin: 'medida',
      };
    });
  },

  lyrics(t) {
    const key = [t.artist, t.title, t.album, t.duration].join('|');
    return lyricsCache.wrap(key, async () => {
      const qs = new URLSearchParams({ artist_name: t.artist, track_name: t.title });
      if (t.album) qs.set('album_name', t.album);
      if (t.duration) qs.set('duration', String(t.duration));
      let r = await fetchJSON(`https://lrclib.net/api/get?${qs}`).catch(() => null);
      if (!r) {
        const list = await fetchJSON(`https://lrclib.net/api/search?${new URLSearchParams({ artist_name: t.artist, track_name: t.title })}`).catch(() => null);
        r = (list || []).filter(x => !t.duration || Math.abs(x.duration - t.duration) <= 4).sort((a, b) => !!b.syncedLyrics - !!a.syncedLyrics)[0] || null;
      }
      if (!r) return { found: false };
      return { found: true, synced: r.syncedLyrics || null, plain: r.plainLyrics || null, instrumental: !!r.instrumental };
    });
  },

  settings: async () => store.settings(),
  saveSettings: async s => store.setSettings(s),
  favorites: async () => store.favorites(),
  toggleFavorite: async t => ({ favorite: store.toggleFavorite(t) }),
  history: async () => store.history(),
  addHistory: async t => store.addHistory(t),
  clearHistory: async () => store.clearHistory(),
  playlists: async () => store.playlists(),
  playlist: async id => store.playlist(id),
  createPlaylist: async name => store.createPlaylist(name),
  updatePlaylist: async (id, patch) => store.updatePlaylist(id, patch),
  deletePlaylist: async id => store.deletePlaylist(id),

  localTracks: async () => lib.list(),
  localUsage: () => lib.usage(),
  importFiles: (files, onProgress) => lib.importFiles(files, onProgress),
  removeLocal: id => lib.remove(id),
  coverUrl: id => lib.coverUrl(id),
};
