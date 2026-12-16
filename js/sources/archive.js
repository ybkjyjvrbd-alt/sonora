// Internet Archive, limitado a colecciones curadas: Live Music Archive (etree: grupos que
// autorizan expresamente la difusión de sus conciertos) y Netlabels (sellos que publican bajo
// Creative Commons). Ofrece FLAC (16/44.1 y a menudo 24/96).
// Se EXCLUYEN 'opensource_audio' y similares: ahí la licencia la declara quien sube el
// archivo, y hay mucha música comercial subida con licencias CC falsas.
import { TTLCache, fetchJSON } from '../net.js';
import { normalize } from '../match.js';

const cache = new TTLCache(60 * 60_000);
const LICENSED = '(collection:etree OR collection:netlabels)';

function parseLength(l) {
  if (l == null) return 0;
  const s = String(l);
  if (s.includes(':')) return s.split(':').reduce((acc, x) => acc * 60 + Number(x), 0);
  return Number(s) || 0;
}

function qualityOf(f) {
  const fmt = (f.format || '').toLowerCase();
  if (fmt.includes('flac')) {
    const hi = fmt.includes('24bit');
    return { codec: 'FLAC', lossless: true, bitDepth: hi ? 24 : 16, sampleRate: null, bitrate: f.length && f.size ? Math.round((f.size * 8) / parseLength(f.length) / 1000) : null, origin: 'declarada' };
  }
  const br = f.bitrate ? Number(f.bitrate) : (f.length && f.size ? Math.round((f.size * 8) / parseLength(f.length) / 1000) : null);
  return { codec: fmt.includes('ogg') ? 'Vorbis' : 'MP3', lossless: false, bitrate: br, origin: 'declarada' };
}

async function items(artist, title) {
  const quote = s => s.replace(/["\\]/g, ' ').trim();
  const base = `creator:("${quote(artist)}") AND (mediatype:audio OR mediatype:etree) AND ${LICENSED}`;
  const url = q => `https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}&fl[]=identifier&fl[]=title&fl[]=creator&sort[]=downloads+desc&rows=5&output=json`;
  const withTitle = await cache.wrap('q:' + artist + '|' + title, () => fetchJSON(url(`${base} AND ("${quote(title)}")`)));
  let docs = withTitle?.response?.docs || [];
  if (!docs.length) docs = (await cache.wrap('q:' + artist, () => fetchJSON(url(base))))?.response?.docs || [];
  return docs;
}

export const archive = {
  id: 'archive',
  name: 'Internet Archive',
  async find(want) {
    const plain = want.title.replace(/\s*[\(\[].*?[\)\]]\s*/g, ' ').replace(/\s-\s.*$/, '').trim() || want.title;
    const docs = await items(want.artist, plain);
    const wantT = normalize(plain);
    const out = [];
    await Promise.all(docs.slice(0, 4).map(async d => {
      const meta = await cache.wrap('m:' + d.identifier, () => fetchJSON(`https://archive.org/metadata/${encodeURIComponent(d.identifier)}`)).catch(() => null);
      if (!meta?.files) return;
      const creator = Array.isArray(meta.metadata?.creator) ? meta.metadata.creator[0] : (meta.metadata?.creator || d.creator || '');
      // Agrupa por título de pista y elige el mejor formato disponible
      const byTitle = new Map();
      for (const f of meta.files) {
        if (!/\.(flac|mp3|ogg)$/i.test(f.name)) continue;
        const t = f.title || f.name.replace(/\.[^.]+$/, '').replace(/^[\w.-]*?[dst]\d+t?\d+[\s_-]*/i, '');
        if (!normalize(t).includes(wantT.split(' ')[0])) continue; // filtro barato
        const k = normalize(t);
        const prev = byTitle.get(k);
        const q = qualityOf(f);
        const rank = q.lossless ? 1000 + q.bitDepth : (q.bitrate || 0);
        if (!prev || rank > prev.rank) byTitle.set(k, { f, t, q, rank });
      }
      for (const { f, t, q } of byTitle.values()) {
        out.push({
          source: 'archive', ref: `${d.identifier}/${f.name}`,
          title: t, artist: creator, duration: parseLength(f.length), album: meta.metadata?.title,
          quality: q, live: [].concat(meta.metadata?.collection || []).includes('etree'),
          cover: `https://archive.org/services/img/${encodeURIComponent(d.identifier)}`,
          link: `https://archive.org/details/${d.identifier}`,
          url: `https://archive.org/download/${encodeURIComponent(d.identifier)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
        });
      }
    }));
    return out;
  },
};
