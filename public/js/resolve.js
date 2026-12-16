// Resolución en el navegador: busca la canción en todas las fuentes activas a la vez, puntúa
// cada candidato y elige. Orden de preferencia entre coincidencias fiables:
//   1. Fuente directa (biblioteca local, Audius verificado, Internet Archive fiable):
//      audio real → EQ, crossfade, normalización, calidad medida y suena con pantalla bloqueada.
//      Entre ellas gana la de mayor calidad real.
//   2. YouTube (reproductor oficial): catálogo comercial completo.
//   3. Vista previa de 30 s (sólo si el usuario la permite).
import { scoreMatch, MATCH_THRESHOLD, qualityRank, versionFlags } from './match.js';
import { enrich, track as catalogTrack } from './catalog.js';
import { local, count as localCount } from './sources/local.js';
import { audius } from './sources/audius.js';
import { archive } from './sources/archive.js';
import { youtube, YouTubeKeyError } from './sources/youtube.js';
import { withTimeout, PersistentCache } from './net.js';

export const SOURCES = { local, audius, archive, youtube };
const TIMEOUT = { local: 3000, audius: 4500, archive: 3000, youtube: 9000 };
const remoteCache = new PersistentCache('sonora.resolve', 3000);
export const DIRECT = new Set(['local', 'audius', 'archive', 'preview']);

export async function resolve(input, { sources = ['local', 'youtube', 'audius', 'archive'], allowPreview = true } = {}) {
  const t0 = performance.now();
  const errors = [];
  // Velocidad: las fuentes arrancan YA con los datos de la búsqueda; el ISRC/sonoridad de
  // Deezer llega en paralelo (sólo lo necesitan la biblioteca local y la normalización).
  const enrichP = String(input.id).startsWith('dz:') ? withTimeout(enrich(input), 1200, input) : Promise.resolve(input);
  // Un archivo propio ya es la fuente: no hace falta buscar nada en internet
  const remote = String(input.id).startsWith('local:') ? [] : sources.filter(s => s !== 'local' && SOURCES[s]);
  const ck = `${input.id}|${remote.join(',')}`;

  const run = async (s, want) => {
    const p = SOURCES[s].find(want).catch(e => { errors.push({ source: s, error: e.message, key: e instanceof YouTubeKeyError }); return []; });
    const r = await withTimeout(p, TIMEOUT[s], null);
    if (r === null) { errors.push({ source: s, error: 'tardó demasiado' }); return []; }
    return r;
  };

  let remoteCands = remoteCache.get(ck);
  const fromCache = !!remoteCands;
  const localP = sources.includes('local') && localCount() ? enrichP.then(w => run('local', w)) : Promise.resolve([]);
  if (!remoteCands) {
    // Fuentes rápidas (YouTube, Audius) primero; Internet Archive es lenta y casi nunca tiene
    // la canción: sólo se la espera si las rápidas no dan una coincidencia fiable.
    const slow = remote.filter(s => s === 'archive');
    const fast = remote.filter(s => s !== 'archive');
    const slowP = Promise.all(slow.map(s => run(s, input))).then(l => l.flat());
    const fastC = (await Promise.all(fast.map(s => run(s, input)))).flat();
    const fastOk = fastC.some(c => { const m = c.source === 'youtube' ? youtube.score(input, c) : scoreMatch(input, c); return !m.reject && m.score >= MATCH_THRESHOLD; });
    // En directo merece esperar a Archive (Live Music Archive); si no, como mucho 1 s
    const liveWanted = versionFlags(input.title).includes('live');
    const slowC = await withTimeout(slowP, fastOk ? 150 : liveWanted ? TIMEOUT.archive : input.preview ? 400 : 1000, []);
    remoteCands = [...fastC, ...slowC];
    if (slow.length) slowP.then(all => { // completa la caché para la próxima vez
      const list = [...fastC, ...all].map(c => ({ ...c, ...(c.source === 'youtube' ? youtube.score(input, c) : scoreMatch(input, c)) }));
      if (list.length) remoteCache.set(ck, list.map(({ reject, ...c }) => ({ ...c, rejected: !!reject })), 7 * 864e5);
    });
  }
  const [localCands, want] = await Promise.all([localP, withTimeout(enrichP, 150, input)]);

  const scored = [...localCands, ...remoteCands].map(c => {
    if (c.exact) return { ...c, score: 1, reasons: ['pista local seleccionada'] };
    if (c.score != null && fromCache && c.source !== 'local') return c;
    const m = c.source === 'youtube' ? youtube.score(want, c) : scoreMatch(want, { ...c, title: c.live ? `${c.title} (live)` : c.title });
    return { ...c, score: m.score, reasons: m.reasons, rejected: !!m.reject };
  }).sort((a, b) => b.score - a.score);

  const reliable = scored.filter(c => !c.rejected && c.score >= MATCH_THRESHOLD);
  const direct = reliable.filter(c => DIRECT.has(c.source));
  const top = direct[0]?.score ?? 0;
  const bestDirect = direct.filter(c => c.score >= top - 0.08)
    .sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality) || (b.source === 'local') - (a.source === 'local'))[0];
  const yt = reliable.filter(c => c.source === 'youtube');

  let preview = null;
  if (allowPreview && want.preview) preview = { source: 'preview', ref: want.id, url: want.preview, title: want.title, artist: want.artist, duration: 30, score: 1, quality: { codec: 'MP3', bitrate: 128, preview: true, origin: 'fuente' }, reasons: ['vista previa de 30 s de Deezer'] };

  const ordered = [bestDirect, ...yt, ...direct.filter(c => c !== bestDirect), preview].filter(Boolean);
  const best = ordered[0] || null;

  // Sólo se cachean los resultados remotos con coincidencia (los locales cambian al importar)
  if (!fromCache && remoteCands.length && !errors.length) remoteCache.set(ck, scored.filter(c => c.source !== 'local'), 7 * 864e5);
  // La sonoridad/ISRC de Deezer, si llegan tarde, se incorporan a la pista igualmente
  if (want === input) enrichP.then(w => { if (w !== input) Object.assign(input, { isrc: w.isrc, gain: w.gain }); });

  const keyError = errors.find(e => e.key);
  return {
    track: want, best, alternatives: ordered.slice(1),
    candidates: scored.slice(0, 14).map(({ replayGain, ...c }) => c),
    replayGain: best?.source === 'local' ? best.replayGain : null,
    errors, ms: Math.round(performance.now() - t0), cached: fromCache,
    message: best ? null
      : keyError ? `YouTube: ${keyError.error}.`
      : !sources.includes('youtube') || !youtube.key ? 'No está en las fuentes libres. Añade tu clave de YouTube en Ajustes para el catálogo completo.'
      : scored.length ? 'Hay resultados, pero ninguno es la misma grabación (versión, artista o duración no coinciden).'
      : 'No se encontró esta canción en las fuentes disponibles.',
  };
}

export function forget(track, sources) {
  remoteCache.delete(`${track.id}|${sources.filter(s => s !== 'local').join(',')}`);
}

// URL reproducible de una elección (las vistas previas de Deezer caducan: se piden al momento)
export async function urlFor(choice) {
  if (choice.source === 'local') return (await import('./sources/local.js')).audioUrl(choice.ref);
  if (choice.source === 'preview') {
    // La URL de la búsqueda sirve si es reciente (caduca a las pocas horas)
    const exp = Number(/exp=(\d+)/.exec(choice.url || '')?.[1]) * 1000;
    if (choice.url && exp - Date.now() > 120_000) return choice.url;
    const t = await catalogTrack(choice.ref); if (!t?.preview) throw new Error('vista previa no disponible'); return t.preview; }
  return choice.url;
}
