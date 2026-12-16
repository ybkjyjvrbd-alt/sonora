// Audius: red abierta de música independiente. API pública sin clave, pistas completas
// en MP3 320 kbps (medido: 320 kbps / 48 kHz). No contiene el catálogo de los grandes sellos.
// Se aceptan únicamente pistas publicadas por cuentas verificadas (artistas oficiales).
import { TTLCache, fetchJSON } from '../net.js';

const API = 'https://api.audius.co/v1';
const APP = 'app_name=sonora_personal';
const cache = new TTLCache(20 * 60_000);

export const audius = {
  id: 'audius',
  name: 'Audius',
  async find(want) {
    const q = `${want.artist} ${want.title}`.slice(0, 120);
    const data = await cache.wrap('s:' + q, () => fetchJSON(`${API}/tracks/search?query=${encodeURIComponent(q)}&${APP}`, { timeout: 10_000 }));
    return (data?.data || [])
      // Sólo cuentas verificadas: en Audius cualquiera puede subir, y las cuentas sin verificar
      // incluyen resubidas no autorizadas de música comercial.
      .filter(t => t.user?.is_verified && t.is_streamable !== false && !t.stream_conditions && !t.is_delete)
      .slice(0, 15)
      .map(t => ({
        source: 'audius', ref: t.id,
        title: t.title, artist: t.user?.name || '', duration: t.duration, isrc: t.isrc || null,
        cover: t.artwork?.['1000x1000'] || t.artwork?.['480x480'] || '',
        quality: { codec: 'MP3', bitrate: 320, sampleRate: 48000, lossless: false, origin: 'fuente' },
        link: t.permalink ? `https://audius.co${t.permalink}` : null,
        url: `${API}/tracks/${encodeURIComponent(t.id)}/stream?${APP}`,
      }));
  },
};
