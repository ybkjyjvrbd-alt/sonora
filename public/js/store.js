// Datos personales en el propio dispositivo (localStorage): favoritos, listas, historial y
// ajustes. Nunca salen del iPhone.
import { BUILTIN_YT_KEY } from './config.js';
const KEY = 'sonora.db';
const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const DEFAULTS = {
  favorites: [], playlists: [], history: [],
  settings: {
    crossfade: 4, normalize: true, targetLufs: -14, limiter: true,
    // En iPhone el procesado (Web Audio) se detiene al bloquear la pantalla: apagado por defecto
    processing: !IS_IOS,
    eq: { enabled: false, preamp: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], preset: 'Plano' },
    sources: ['local', 'youtube', 'audius', 'archive'], allowPreview: true,
    youtubeKey: BUILTIN_YT_KEY, volume: 0.8,
  },
};

let data;
try { data = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { data = {}; }
data = { ...structuredClone(DEFAULTS), ...data, settings: { ...DEFAULTS.settings, ...(data.settings || {}) } };
for (const s of DEFAULTS.settings.sources) if (!data.settings.sources.includes(s) && !(data.settings.disabledSources || []).includes(s)) data.settings.sources.push(s);

if (!data.settings.youtubeKey) data.settings.youtubeKey = BUILTIN_YT_KEY;

let timer;
function save() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    try { localStorage.setItem(KEY, JSON.stringify(data)); }
    catch (e) { data.history = data.history.slice(0, 100); try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {} }
  }, 120);
}
addEventListener('pagehide', () => { clearTimeout(timer); try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {} });

const slim = t => ({
  id: t.id, title: t.title, artist: t.artist, artistId: t.artistId || null, album: t.album || '', albumId: t.albumId || null,
  cover: t.cover || '', coverSmall: t.coverSmall || t.cover || '', duration: t.duration || 0, isrc: t.isrc || null,
  explicit: !!t.explicit, local: !!t.local, gain: t.gain ?? null,
});
const uid = () => Math.random().toString(36).slice(2, 10);

export const isIOS = IS_IOS;
export const store = {
  settings: () => data.settings,
  setSettings(patch) {
    data.settings = { ...data.settings, ...patch };
    if (patch.sources) data.settings.disabledSources = DEFAULTS.settings.sources.filter(s => !patch.sources.includes(s));
    save(); return data.settings;
  },
  favorites: () => data.favorites,
  toggleFavorite(t) {
    const i = data.favorites.findIndex(f => f.id === t.id);
    if (i >= 0) data.favorites.splice(i, 1); else data.favorites.unshift({ ...slim(t), addedAt: Date.now() });
    save(); return i < 0;
  },
  history: () => data.history,
  addHistory(t) { data.history = [{ ...slim(t), playedAt: Date.now() }, ...data.history.filter(h => h.id !== t.id)].slice(0, 300); save(); },
  clearHistory() { data.history = []; save(); },
  playlists: () => data.playlists.map(({ tracks, ...p }) => ({ ...p, count: tracks.length, covers: tracks.slice(0, 4).map(t => t.coverSmall) })),
  playlist: id => data.playlists.find(p => p.id === id) || null,
  createPlaylist(name) { const p = { id: uid(), name: String(name || 'Nueva lista').slice(0, 100), tracks: [], createdAt: Date.now() }; data.playlists.push(p); save(); return p; },
  updatePlaylist(id, patch) {
    const p = store.playlist(id); if (!p) return null;
    if (patch.name) p.name = String(patch.name).slice(0, 100);
    if (patch.add) for (const t of [].concat(patch.add)) if (!p.tracks.some(x => x.id === t.id)) p.tracks.push(slim(t));
    if (patch.remove) p.tracks = p.tracks.filter(x => x.id !== patch.remove);
    save(); return p;
  },
  deletePlaylist(id) { data.playlists = data.playlists.filter(p => p.id !== id); save(); },
  // Copia de seguridad (exportar/importar), porque los datos viven sólo en este dispositivo
  export: () => JSON.stringify({ favorites: data.favorites, playlists: data.playlists, history: data.history, settings: { ...data.settings, youtubeKey: '' } }),
  import(json) {
    const d = JSON.parse(json);
    if (!Array.isArray(d.favorites) || !Array.isArray(d.playlists)) throw new Error('archivo no válido');
    data = { ...data, favorites: d.favorites, playlists: d.playlists, history: d.history || data.history, settings: { ...data.settings, ...(d.settings || {}), youtubeKey: data.settings.youtubeKey } };
    save();
  },
};
