// Catálogo de referencia (metadatos): API pública de Deezer. Mismos ISRC que Spotify,
// portadas a 1000 px, duración, sonoridad (gain = LUFS integrados) y páginas de
// artista/álbum. No requiere clave. La API no envía cabeceras CORS, pero admite JSONP.
import { TTLCache, jsonp } from './net.js';

const API = 'https://api.deezer.com';
const cache = new TTLCache(30 * 60_000, 5000);

async function dz(path) {
  return cache.wrap(path, async () => {
    const data = await jsonp(API + path);
    if (data && data.error) {
      if (data.error.code === 800) return null; // no encontrado
      throw new Error(`Deezer: ${data.error.message}`);
    }
    return data;
  });
}

export function mapTrack(t, album) {
  const al = t.album || album || {};
  return {
    id: `dz:${t.id}`,
    title: t.title,
    version: t.title_version || '',
    artist: t.artist?.name || '',
    artistId: t.artist ? `dz:${t.artist.id}` : null,
    artists: (t.contributors || []).map(c => ({ id: `dz:${c.id}`, name: c.name })),
    album: al.title || '',
    albumId: al.id ? `dz:${al.id}` : null,
    cover: al.cover_xl || al.cover_big || '',
    coverSmall: al.cover_medium || al.cover_small || '',
    duration: t.duration || 0,
    explicit: !!t.explicit_lyrics,
    isrc: t.isrc || null,
    trackNumber: t.track_position || null,
    disc: t.disk_number || null,
    gain: typeof t.gain === 'number' ? t.gain : null,
    preview: t.preview || null,
  };
}

const mapArtist = a => ({ id: `dz:${a.id}`, name: a.name, picture: a.picture_xl || a.picture_big || '', pictureSmall: a.picture_medium || '', fans: a.nb_fan || 0 });
const mapAlbum = a => ({
  id: `dz:${a.id}`, title: a.title, artist: a.artist?.name || '', artistId: a.artist ? `dz:${a.artist.id}` : null,
  cover: a.cover_xl || a.cover_big || '', coverSmall: a.cover_medium || '', year: (a.release_date || '').slice(0, 4),
  type: a.record_type || 'album', tracks: a.nb_tracks || 0,
});

const raw = id => String(id).replace(/^dz:/, '');

export async function search(q, limit = 20) {
  const e = encodeURIComponent(q);
  const [tr, ar, al] = await Promise.all([
    dz(`/search/track?q=${e}&limit=${limit}`),
    dz(`/search/artist?q=${e}&limit=8`),
    dz(`/search/album?q=${e}&limit=10`),
  ]);
  return {
    tracks: (tr?.data || []).map(t => mapTrack(t)),
    artists: (ar?.data || []).map(mapArtist),
    albums: (al?.data || []).map(mapAlbum),
  };
}

export async function track(id) {
  const t = await dz(`/track/${raw(id)}`);
  return t ? mapTrack(t) : null;
}

export async function album(id) {
  const a = await dz(`/album/${raw(id)}`);
  if (!a) return null;
  const tracks = (a.tracks?.data || []).map((t, i) => ({ ...mapTrack(t, a), trackNumber: i + 1 }));
  return { ...mapAlbum(a), label: a.label, duration: a.duration, genres: (a.genres?.data || []).map(g => g.name), tracks };
}

export async function artist(id) {
  const r = raw(id);
  const [a, top, albums, related] = await Promise.all([
    dz(`/artist/${r}`), dz(`/artist/${r}/top?limit=10`), dz(`/artist/${r}/albums?limit=60`), dz(`/artist/${r}/related?limit=12`),
  ]);
  if (!a) return null;
  const all = (albums?.data || []).map(x => ({ ...mapAlbum(x), artist: a.name, artistId: `dz:${a.id}` }));
  const seen = new Set();
  const uniq = all.filter(x => { const k = x.title.toLowerCase() + x.type; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((x, y) => (y.year || '').localeCompare(x.year || ''));
  return {
    ...mapArtist(a), albumsCount: a.nb_album,
    top: (top?.data || []).map(t => mapTrack(t)),
    albums: uniq.filter(x => x.type === 'album'),
    singles: uniq.filter(x => x.type !== 'album'),
    related: (related?.data || []).map(mapArtist),
  };
}

export async function charts() {
  const c = await dz('/chart/0?limit=24');
  return {
    tracks: (c?.tracks?.data || []).map(t => mapTrack(t)),
    albums: (c?.albums?.data || []).map(mapAlbum),
    artists: (c?.artists?.data || []).map(mapArtist),
  };
}

// Completa ISRC/gain, que no vienen en los resultados de búsqueda.
export async function enrich(t) {
  if (!t || t.isrc || !String(t.id).startsWith('dz:')) return t;
  try { const full = await track(t.id); return full ? { ...t, isrc: full.isrc, gain: full.gain, artists: full.artists } : t; }
  catch { return t; }
}
