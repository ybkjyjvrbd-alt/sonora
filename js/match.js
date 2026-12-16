// Motor de correspondencias: decide si un candidato de una fuente es la misma grabación
// que la canción pedida. Puntúa artista, título, versión y duración, y rechaza versiones
// distintas (directo, remix, instrumental…) salvo que la canción pedida sea esa versión.

const VERSION_WORDS = {
  live: /\b(live|en vivo|en directo|directo|concert|unplugged|session|sessions)\b/,
  remix: /\b(remix|rmx|bootleg|flip|rework|vip mix|club mix|dub mix|extended mix|mashup)\b/,
  instrumental: /\b(instrumental|karaoke|backing track|minus one)\b/,
  acoustic: /\b(acoustic|acustic[oa]|stripped|piano version)\b/,
  cover: /\b(cover|tribute|tributo|in the style of|originally performed|made famous)\b/,
  speed: /\b(sped up|speed up|slowed|reverb|nightcore|8d audio|daycore)\b/,
  edit: /\b(radio edit|edit|short version|clean version)\b/,
  demo: /\b(demo|rehearsal|outtake|alternate take)\b/,
};

export function normalize(s = '') {
  return String(s)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[’'`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Quita adornos que no cambian la grabación: "(Remastered 2011)", "(feat. X)", "- Mono".
export function cleanTitle(s = '') {
  return String(s)
    .replace(/[\(\[][^\)\]]*\b(feat|ft|with|featuring)\b[^\)\]]*[\)\]]/gi, ' ')
    .replace(/\b(feat|ft|featuring)\.?\s.+$/i, ' ')
    .replace(/[\(\[][^\)\]]*\b(remaster(ed)?|deluxe|mono|stereo|bonus track|album version|original mix|official (audio|video)|lyrics?)\b[^\)\]]*[\)\]]/gi, ' ')
    .replace(/\s-\s*(\d{4}\s)?(remaster(ed)?|mono|stereo|album version|original mix)(\s\d{4})?\s*(version)?$/i, ' ')
    .trim();
}

export function versionFlags(s = '') {
  const n = normalize(s);
  return Object.entries(VERSION_WORDS).filter(([, re]) => re.test(n)).map(([k]) => k);
}

function bigrams(s) {
  const t = ` ${s} `;
  const out = new Map();
  for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); out.set(g, (out.get(g) || 0) + 1); }
  return out;
}

// Coeficiente de Dice sobre bigramas: tolera tildes, erratas y orden ligero.
export function similarity(a, b) {
  a = normalize(a); b = normalize(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b);
  let inter = 0, total = 0;
  for (const [g, c] of A) { inter += Math.min(c, B.get(g) || 0); total += c; }
  for (const c of B.values()) total += c;
  return (2 * inter) / total;
}

function artistScore(want, got) {
  const w = normalize(want), g = normalize(got);
  if (!w || !g) return 0;
  if (g.includes(w) || w.includes(g)) return 1;
  // "Artista A, Artista B" — basta con que coincida el principal
  const parts = got.split(/,|&| x | and | feat\.? | ft\.? /i).map(p => normalize(p)).filter(Boolean);
  return Math.max(similarity(w, g), ...parts.map(p => similarity(w, p)));
}

/**
 * want: { title, artist, duration, isrc }
 * got:  { title, artist, duration, isrc }
 * Devuelve { score 0..1, reasons[], reject? }
 */
export function scoreMatch(want, got) {
  const reasons = [];
  if (want.isrc && got.isrc && want.isrc.toUpperCase() === got.isrc.toUpperCase()) {
    return { score: 1, reasons: ['ISRC idéntico'] };
  }

  let gotTitle = got.title || '';
  let gotArtist = got.artist || '';
  // Subidas tipo "Artista - Título" en fuentes abiertas
  const dash = gotTitle.split(/\s[-–—]\s/);
  if (dash.length >= 2 && artistScore(want.artist, dash[0]) > 0.8) {
    gotArtist = `${gotArtist}, ${dash[0]}`;
    gotTitle = dash.slice(1).join(' - ');
  }

  const wantFlags = versionFlags(want.title);
  const gotFlags = versionFlags(gotTitle);
  const extra = gotFlags.filter(f => !wantFlags.includes(f));
  const missing = wantFlags.filter(f => !gotFlags.includes(f));
  if (extra.length) return { score: 0, reject: true, reasons: [`versión distinta: ${extra.join(', ')}`] };
  if (missing.length) return { score: 0, reject: true, reasons: [`falta versión pedida: ${missing.join(', ')}`] };

  const t = Math.max(similarity(cleanTitle(want.title), cleanTitle(gotTitle)), similarity(want.title, gotTitle));
  const a = artistScore(want.artist, gotArtist);
  if (t < 0.6) return { score: 0, reject: true, reasons: [`título distinto (${t.toFixed(2)})`] };
  if (a < 0.5) return { score: 0, reject: true, reasons: [`artista distinto (${a.toFixed(2)})`] };

  let d = 0.85; // duración desconocida: neutro-bajo
  if (want.duration && got.duration) {
    const diff = Math.abs(want.duration - got.duration);
    if (diff <= 3) d = 1;
    else if (diff <= 7) d = 0.85;
    else if (diff <= 15) d = 0.5;
    else return { score: 0, reject: true, reasons: [`duración distinta (${Math.round(diff)} s)`] };
    reasons.push(`Δ duración ${Math.round(diff)} s`);
  }
  reasons.unshift(`título ${t.toFixed(2)}`, `artista ${a.toFixed(2)}`);
  const score = t * 0.45 + a * 0.35 + d * 0.2;
  return { score: Math.round(score * 1000) / 1000, reasons };
}

export const MATCH_THRESHOLD = 0.8;

// Rango de calidad para desempatar entre coincidencias fiables.
export function qualityRank(q = {}) {
  if (q.preview) return 0;
  if (q.lossless) return 1000 + (q.bitDepth || 16) * 10 + (q.sampleRate || 44100) / 1000;
  return Math.min(q.bitrate || 128, 500);
}
