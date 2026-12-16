// YouTube: búsqueda con la YouTube Data API v3 oficial (clave gratuita del usuario, se
// guarda sólo en su dispositivo) y reproducción con el reproductor oficial IFrame.
// No se descarga ni se extrae audio: suena dentro del reproductor de YouTube.
//
// Cuota gratuita: 10 000 unidades/día. search = 100, videos = 1 → ~99 canciones nuevas al
// día. Cada resultado se guarda en el dispositivo, así que repetir una canción no gasta.
import { fetchJSON, PersistentCache } from '../net.js';
import { similarity, versionFlags, cleanTitle, normalize } from '../match.js';

const API = 'https://www.googleapis.com/youtube/v3';
const cache = new PersistentCache('sonora.yt', 4000);

const compact = s => normalize(s).replace(/\s+/g, '');

// "Bad Bunny - Topic", "BadBunnyVEVO", "Bad Bunny Official" → nombre de artista
function channelArtist(ch = '') {
  return ch.replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').replace(/\b(official|oficial|music|tv)\b/gi, '').trim();
}

// Adornos típicos de títulos de vídeo que no cambian la grabación
function cleanVideoTitle(t = '') {
  return t
    .replace(/[\(\[][^\)\]]*\b(official|oficial|video|vídeo|audio|lyrics?|letra|visuali[sz]er|music video|clip|hd|hq|4k|mv)\b[^\)\]]*[\)\]]/gi, ' ')
    .replace(/\|.*$/, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function iso8601(d = '') {
  const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d) || [];
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
}

export function scoreVideo(want, v) {
  const reasons = [];
  const chArtist = channelArtist(v.channel);
  const topic = /-\s*Topic$/i.test(v.channel);
  const vevo = /VEVO$/i.test(v.channel);
  let title = cleanVideoTitle(v.title);
  let artistText = chArtist;
  // "Artista - Título" en el título del vídeo
  const parts = title.split(/\s[-–—]\s/);
  if (parts.length >= 2) {
    const a0 = parts[0];
    if (similarity(a0, want.artist) > 0.7 || compact(a0).includes(compact(want.artist))) { artistText += ', ' + a0; title = parts.slice(1).join(' - '); }
  }
  const wantFlags = versionFlags(want.title), gotFlags = versionFlags(v.title);
  const extra = gotFlags.filter(f => !wantFlags.includes(f)), missing = wantFlags.filter(f => !gotFlags.includes(f));
  if (extra.length) return { score: 0, reject: true, reasons: [`versión distinta: ${extra.join(', ')}`] };
  if (missing.length) return { score: 0, reject: true, reasons: [`falta versión pedida: ${missing.join(', ')}`] };

  const t = Math.max(similarity(cleanTitle(want.title), cleanTitle(title)), similarity(want.title, title));
  const wa = compact(want.artist.split(/,|&| feat\.? | ft\.? /i)[0]);
  const a = compact(artistText).includes(wa) || wa.includes(compact(chArtist)) && compact(chArtist).length > 2 ? 1 : similarity(want.artist, artistText);
  if (t < 0.6) return { score: 0, reject: true, reasons: [`título distinto (${t.toFixed(2)})`] };
  if (a < 0.5) return { score: 0, reject: true, reasons: [`artista/canal distinto (${a.toFixed(2)})`] };

  const official = topic || vevo || compact(chArtist) === wa;
  let d = 0.85;
  if (want.duration && v.duration) {
    const diff = Math.abs(want.duration - v.duration);
    // Los videoclips oficiales suelen añadir intro/outro; los "Topic" son la pista exacta
    if (diff <= 3) d = 1;
    else if (diff <= 10) d = 0.85;
    else if (diff <= 45 && official) d = 0.6;
    else if (diff <= 100 && official) d = 0.4; // videoclip con escenas extra
    else return { score: 0, reject: true, reasons: [`duración distinta (${Math.round(diff)} s)`] };
    reasons.push(`Δ duración ${Math.round(diff)} s`);
  }
  let score = t * 0.45 + a * 0.35 + d * 0.2;
  if (topic) { score += 0.08; reasons.push('canal oficial «Topic» (audio de la discográfica)'); }
  else if (official) { score += 0.04; reasons.push('canal oficial del artista'); }
  else { score -= 0.06; reasons.push('canal no oficial'); }
  reasons.unshift(`título ${t.toFixed(2)}`, `artista ${a.toFixed(2)}`);
  return { score: Math.min(1, Math.round(score * 1000) / 1000), reasons };
}

export class YouTubeKeyError extends Error {}

export const youtube = {
  id: 'youtube',
  name: 'YouTube',
  key: '',
  cacheGet: id => cache.get(id),
  forget: id => cache.delete(id),
  async find(want) {
    if (!this.key) return [];
    const ck = want.isrc || want.id;
    const hit = cache.get(ck);
    if (hit) return hit;
    const q = `${want.artist.split(',')[0]} ${cleanTitle(want.title)}`;
    const qs = new URLSearchParams({ part: 'snippet', type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', maxResults: '8', q, key: this.key });
    let search;
    try { search = await fetchJSON(`${API}/search?${qs}`, { retries: 0 }); }
    catch (e) {
      const reason = e.body?.error?.errors?.[0]?.reason || '';
      if (/quota/i.test(reason)) throw new YouTubeKeyError('cuota diaria de YouTube agotada (se renueva a las 9:00, hora de España)');
      if (/key|forbidden|accessNotConfigured/i.test(reason) || e.status === 400 || e.status === 403) throw new YouTubeKeyError('la clave de YouTube no es válida o la API no está activada');
      throw e;
    }
    const ids = (search?.items || []).map(i => i.id.videoId).filter(Boolean);
    if (!ids.length) return cache.set(ck, [], 3 * 864e5);
    const det = await fetchJSON(`${API}/videos?${new URLSearchParams({ part: 'contentDetails,snippet,status', id: ids.join(','), key: this.key })}`, { retries: 0 });
    const out = (det?.items || [])
      .filter(v => v.status?.embeddable !== false && v.snippet?.liveBroadcastContent === 'none')
      .map(v => ({
        source: 'youtube', ref: v.id, title: v.snippet.title.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'),
        channel: v.snippet.channelTitle, artist: v.snippet.channelTitle, duration: iso8601(v.contentDetails?.duration),
        cover: v.snippet.thumbnails?.high?.url || '', link: `https://www.youtube.com/watch?v=${v.id}`,
        quality: { codec: 'YouTube', lossless: false, origin: 'la decide YouTube', processing: false },
      }));
    return cache.set(ck, out);
  },
  score: scoreVideo,
};
