import { api } from './api.js';
import { Player } from './player.js';
import { EQ_FREQS, EQ_PRESETS } from './engine.js';
import { hydrateIcons, icon } from './icons.js';
import { store, isIOS } from './store.js';
import * as lib from './sources/local.js';

// ---------- utilidades ----------
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const fmtLong = s => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
const fmtBytes = b => b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : (b / 1e6).toFixed(0) + ' MB';
const enc = encodeURIComponent;
const isMobile = () => matchMedia('(max-width: 760px)').matches;
const IMG_FALLBACK = 'data:image/svg+xml,' + enc('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#26262b"/><path d="M9 17V7l8-1.5v9" stroke="#71717a" stroke-width="1.4" fill="none"/><circle cx="7.5" cy="17" r="1.8" fill="#71717a"/><circle cx="15.5" cy="15.5" r="1.8" fill="#71717a"/></svg>');
// Las portadas de archivos locales viven en el dispositivo: se cargan después ("local-cover:id")
const img = (src, cls = '', alt = '') => src?.startsWith?.('local-cover:')
  ? `<img class="${cls}" src="${IMG_FALLBACK}" data-lc="${esc(src.slice(12))}" alt="${esc(alt)}">`
  : `<img class="${cls}" src="${esc(src || IMG_FALLBACK)}" alt="${esc(alt)}" loading="lazy" decoding="async" crossorigin="anonymous" onerror="this.onerror=null;this.src='${IMG_FALLBACK}'">`;
async function hydrateCovers(root = document) {
  for (const el of root.querySelectorAll('img[data-lc]')) { const u = await api.coverUrl(el.dataset.lc).catch(() => ''); if (u) el.src = u; el.removeAttribute('data-lc'); }
}
async function setImg(el, src) {
  if (!el) return;
  if (el.dataset.src === (src || '')) return;
  el.dataset.src = src || '';
  el.src = src?.startsWith('local-cover:') ? (await api.coverUrl(src.slice(12)).catch(() => '')) || IMG_FALLBACK : src || IMG_FALLBACK;
}

const player = new Player();
window.sonora = player; // depuración desde la consola

const state = { settings: {}, favorites: [], favIds: new Set(), playlists: [], history: [], lists: new Map(), listSeq: 0, rightTab: null, fullTab: null, fullOpen: false, lyrics: null };

// Calidad legible y honesta (sólo lo que la fuente da o se ha medido)
function qualityLabel(q, source) {
  if (source === 'youtube') return { text: 'YouTube', cls: 'yt' };
  if (!q) return null;
  if (q.preview) return { text: 'VISTA PREVIA 30 s', cls: 'pv' };
  const khz = q.sampleRate ? `${+(q.sampleRate / 1000).toFixed(1)} kHz` : '';
  const codec = (q.codec || '').replace(/^MPEG-4\/AAC.*/i, 'AAC').replace(/^PCM.*/i, 'WAV').replace(/^MPEG-4\/ALAC.*/i, 'ALAC');
  if (q.lossless) {
    const hi = (q.bitDepth || 16) > 16 || (q.sampleRate || 44100) > 48000;
    return { text: `${codec} ${[q.bitDepth ? q.bitDepth + '-bit' : '', khz].filter(Boolean).join(' / ')}`.trim(), cls: hi ? 'hr' : 'll', tag: hi ? 'Hi-Res' : 'Lossless' };
  }
  return { text: `${codec}${q.bitrate ? ' ' + q.bitrate + ' kbps' : ''}`, cls: '' };
}
const SOURCE_NAMES = { local: 'Tus archivos', audius: 'Audius', archive: 'Internet Archive', youtube: 'YouTube', preview: 'Vista previa (Deezer)' };

// ---------- listas de pistas ----------
function registerList(tracks, meta) { const k = 'l' + (++state.listSeq); state.lists.set(k, { tracks, meta }); if (state.lists.size > 40) state.lists.delete(state.lists.keys().next().value); return k; }

function trackRows(tracks, { meta = {}, album = true, cover = true, playlistId = null } = {}) {
  if (!tracks.length) return '';
  const key = registerList(tracks, meta);
  const cur = player.current?.track?.id;
  return `<div class="tracks ${album ? '' : 'noalbum'}" data-list="${key}" ${playlistId ? `data-playlist="${playlistId}"` : ''}>
    <div class="th"><span style="text-align:right">#</span><span>Título</span>${album ? '<span class="al">Álbum</span>' : ''}<span></span><span style="text-align:right">${icon('clock')}</span><span></span></div>
    ${tracks.map((t, i) => {
      const q = t.local && t.quality ? qualityLabel(t.quality) : null;
      const on = t.id === cur;
      return `<div class="trow ${on ? 'playing' : ''}" data-i="${i}" data-id="${esc(t.id)}">
        <div class="idx"><span class="n">${on ? `<span class="eqbars ${player.playing ? '' : 'paused'}"><i></i><i></i><i></i><i></i></span>` : (meta.albumOrder && t.trackNumber) || i + 1}</span><span class="p">${icon('play')}</span></div>
        <div class="ti">${cover ? img(t.coverSmall || t.cover) : ''}<div>
          <div class="t1"><span style="overflow:hidden;text-overflow:ellipsis">${esc(t.title)}</span>${t.explicit ? '<span class="tag e">E</span>' : ''}${q?.tag ? `<span class="tag ${q.cls}">${q.tag}</span>` : ''}</div>
          <div class="t2">${t.artistId ? `<a href="#/artist/${enc(t.artistId)}">${esc(t.artist)}</a>` : esc(t.artist)}</div></div></div>
        ${album ? `<div class="al">${t.albumId ? `<a href="#/album/${enc(t.albumId)}">${esc(t.album)}</a>` : esc(t.album || '')}</div>` : ''}
        <button class="icon-btn fav ${state.favIds.has(t.id) ? 'on' : ''}" data-act="fav" title="Me gusta">${icon(state.favIds.has(t.id) ? 'heart-fill' : 'heart')}</button>
        <div class="dur">${fmt(t.duration)}</div>
        <button class="icon-btn more" data-act="menu" title="Más opciones">${icon('more')}</button>
      </div>`;
    }).join('')}</div>`;
}

function cards(items, kind) {
  return items.map(x => kind === 'artist'
    ? `<a class="card artist" href="#/artist/${enc(x.id)}"><div class="cv">${img(x.pictureSmall || x.picture, '', x.name)}</div><div class="t1">${esc(x.name)}</div><div class="t2">Artista</div></a>`
    : `<a class="card" href="#/album/${enc(x.id)}"><div class="cv">${img(x.coverSmall || x.cover, '', x.title)}<button class="fab" data-act="play-album" data-id="${esc(x.id)}" title="Reproducir">${icon('play')}</button></div><div class="t1">${esc(x.title)}</div><div class="t2">${[x.year, x.type === 'single' ? 'Sencillo' : x.type === 'ep' ? 'EP' : x.artist].filter(Boolean).map(esc).join(' • ')}</div></a>`).join('');
}

// ---------- color dominante de una portada ----------
const colorCache = new Map();
function dominant(url) {
  if (!url || url.startsWith('local-cover:')) return Promise.resolve('#3a3a44');
  if (colorCache.has(url)) return colorCache.get(url);
  const p = new Promise(res => {
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = c.height = 16;
        const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0, 16, 16);
        const d = g.getImageData(0, 0, 16, 16).data;
        let best = null, bs = -1, r = 0, gg = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) {
          const R = d[i], G = d[i + 1], B = d[i + 2];
          const mx = Math.max(R, G, B), mn = Math.min(R, G, B), sat = mx ? (mx - mn) / mx : 0, score = sat * (mx / 255) * (mx > 40 ? 1 : 0.2);
          r += R; gg += G; b += B; n++;
          if (score > bs) { bs = score; best = [R, G, B]; }
        }
        const pick = bs > 0.25 ? best : [r / n, gg / n, b / n];
        const k = Math.max(...pick) > 170 ? 0.7 : 1;
        res(`rgb(${pick.map(v => Math.round(v * k)).join(',')})`);
      } catch { res('#3a3a44'); }
    };
    im.onerror = () => res('#3a3a44');
    im.src = url;
  });
  colorCache.set(url, p);
  return p;
}
async function setHeaderColor(url) { document.documentElement.style.setProperty('--hdr', await dominant(url)); }

// ---------- vistas ----------
const view = $('#view');
const main = $('#main');
let renderToken = 0;
const skeleton = () => `<div style="padding-top:20px"><div class="skel" style="height:200px;margin-bottom:24px"></div>${'<div class="skel" style="height:52px;margin-bottom:8px"></div>'.repeat(6)}</div>`;

const routes = [
  [/^\/?$/, 'home', renderHome],
  [/^\/search(?:\/(.*))?$/, 'search', renderSearch],
  [/^\/artist\/(.+)$/, 'artist', renderArtist],
  [/^\/album\/(.+)$/, 'album', renderAlbum],
  [/^\/playlist\/(.+)$/, 'playlist', renderPlaylist],
  [/^\/favorites$/, 'favorites', renderFavorites],
  [/^\/history$/, 'history', renderHistory],
  [/^\/library$/, 'library', renderLibrary],
  [/^\/collection$/, 'collection', renderCollection],
  [/^\/settings(?:\/(\w+))?$/, 'settings', renderSettings],
];

async function router() {
  const hash = decodeURIComponent(location.hash.slice(1) || '/');
  const token = ++renderToken;
  if (state.fullOpen && !location.hash.includes('full')) closeFull(true);
  document.documentElement.style.setProperty('--hdr', '#3a3a44');
  hideMenu();
  for (const [re, name, fn] of routes) {
    const m = re.exec(hash);
    if (!m) continue;
    document.body.dataset.route = name;
    $$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === name || (name === 'library' && a.dataset.nav === 'collection' && isMobile())));
    $$('.lib-item').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + hash));
    if (name !== 'search') { view.className = 'view'; view.innerHTML = skeleton(); main.scrollTop = 0; }
    try {
      const out = await fn(...m.slice(1));
      if (token !== renderToken || out == null) return;
      view.className = 'view' + (out.flush ? ' flush' : '');
      view.innerHTML = out.html ?? out;
      view.style.animation = 'none'; void view.offsetWidth; view.style.animation = '';
      hydrateIcons(view); hydrateCovers(view);
      out.after?.();
    } catch (e) {
      if (token !== renderToken) return;
      console.error(e);
      view.innerHTML = `<div class="empty"><b>No se pudo cargar</b>${esc(e.message)}<br><br><button class="btn ghost" onclick="location.reload()">Reintentar</button></div>`;
    }
    return;
  }
  view.innerHTML = '<div class="empty"><b>Página no encontrada</b></div>';
}

function ytNotice() {
  if (state.settings.youtubeKey || !state.settings.sources.includes('youtube')) return '';
  return `<a class="notice" href="#/settings/youtube" style="display:block">${icon('key')} <b>Activa el catálogo completo:</b> añade tu clave gratuita de YouTube en Ajustes (5 min, una sola vez). Mientras tanto suenan tus archivos, Audius, Internet Archive y vistas previas.</a>`;
}

async function renderHome() {
  const h = new Date().getHours();
  const greet = h < 6 ? 'Buenas noches' : h < 13 ? 'Buenos días' : h < 21 ? 'Buenas tardes' : 'Buenas noches';
  const charts = await api.charts().catch(() => null);
  const recent = state.history.slice(0, 8);
  const quick = [
    `<a href="#/favorites"><div class="ph">${icon('heart-fill')}</div><span>Tus me gusta</span></a>`,
    ...state.playlists.slice(0, 3).map(p => `<a href="#/playlist/${p.id}">${p.covers[0] ? img(p.covers[0]) : `<div class="ph">${icon('music')}</div>`}<span>${esc(p.name)}</span></a>`),
    ...recent.slice(0, 4).map(t => `<a href="${t.albumId ? '#/album/' + enc(t.albumId) : '#/history'}">${img(t.coverSmall || t.cover)}<span>${esc(t.album || t.title)}</span></a>`),
  ].slice(0, 6);
  return `<h1 style="margin-top:8px">${greet}</h1>${ytNotice()}
    <div class="quick">${quick.join('')}</div>
    ${recent.length ? `<h2>Escuchado recientemente <small><a href="#/history">Ver todo</a></small></h2>${trackRows(recent.slice(0, 5), { meta: { name: 'Recientes', route: '#/history' } })}` : ''}
    ${charts?.tracks?.length ? `<h2>Lo más escuchado hoy</h2>${trackRows(charts.tracks.slice(0, 10), { meta: { name: 'Lo más escuchado', route: '#/' } })}` : ''}
    ${charts?.albums?.length ? `<h2>Álbumes populares</h2><div class="grid">${cards(charts.albums.slice(0, 12), 'album')}</div>` : ''}
    ${charts?.artists?.length ? `<h2>Artistas populares</h2><div class="grid">${cards(charts.artists.slice(0, 12), 'artist')}</div>` : ''}
    ${!charts ? '<div class="empty"><b>Sin conexión con el catálogo</b>Tus archivos siguen disponibles en Biblioteca.</div>' : ''}`;
}

let searchTimer;
async function renderSearch(q = '') {
  q = (q || '').trim();
  if ($('#q').value.trim() !== q) $('#q').value = q;
  if (!q) {
    if (!isMobile() || document.activeElement !== $('#q')) setTimeout(() => !isMobile() && $('#q').focus(), 50);
    const recent = state.history.slice(0, 12);
    return `<h1 style="margin-top:8px">Buscar</h1><p class="muted">Canciones, artistas o álbumes. Tus archivos aparecen primero.</p>
      ${recent.length ? `<h2>Escuchado recientemente</h2>${trackRows(recent, { meta: { name: 'Recientes', route: '#/history' } })}` : ''}`;
  }
  const r = await api.search(q);
  const top = r.local[0] ? { kind: 'track', x: r.local[0] } : r.artists[0] && r.tracks[0]?.artistId === r.artists[0].id ? { kind: 'artist', x: r.artists[0] } : r.tracks[0] ? { kind: 'track', x: r.tracks[0] } : null;
  const songs = [...r.local, ...r.tracks].slice(0, 5);
  if (!songs.length && !r.artists.length && !r.albums.length) return `<div class="empty" style="padding-top:60px"><b>No hay resultados para «${esc(q)}»</b>${r.error ? 'Sin conexión con el catálogo.' : 'Prueba con otras palabras.'}</div>`;
  const topHtml = !top ? '' : top.kind === 'artist'
    ? `<a class="topres artist" href="#/artist/${enc(top.x.id)}">${img(top.x.pictureSmall || top.x.picture)}<div><div class="t1">${esc(top.x.name)}</div><div class="t2">Artista</div></div><button class="fab" data-act="play-artist" data-id="${esc(top.x.id)}">${icon('play')}</button></a>`
    : `<div class="topres" data-act="play-top">${img(top.x.cover || top.x.coverSmall)}<div><div class="t1">${esc(top.x.title)}</div><div class="t2">Canción • ${esc(top.x.artist)}${top.x.local ? ' • Tus archivos' : ''}</div></div><button class="fab">${icon('play')}</button></div>`;
  const meta = { name: `Búsqueda: ${q}`, route: '#/search/' + enc(q) };
  return {
    html: `<div class="sr-top" style="margin-top:4px">
        <div><h2 style="margin-top:8px">Resultado principal</h2>${topHtml}</div>
        <div><h2 style="margin-top:${isMobile() ? 24 : 8}px">Canciones</h2>${trackRows(songs, { meta, album: false })}</div>
      </div>
      ${r.artists.length ? `<h2>Artistas</h2><div class="grid">${cards(r.artists, 'artist')}</div>` : ''}
      ${r.albums.length ? `<h2>Álbumes</h2><div class="grid">${cards(r.albums, 'album')}</div>` : ''}
      ${r.tracks.length > 5 ? `<h2>Más canciones</h2>${trackRows(r.tracks.slice(5), { meta })}` : ''}`,
    after() { view.querySelector('[data-act=play-top]')?.addEventListener('click', e => { e.preventDefault(); player.playContext(songs, songs.indexOf(top.x), meta); }); },
  };
}

async function renderArtist(id) {
  const a = await api.artist(id);
  if (!a) return '<div class="empty"><b>Artista no encontrado</b></div>';
  setHeaderColor(a.pictureSmall);
  return {
    flush: true,
    html: `<div class="hdr">${img(a.picture, 'art round', a.name)}<div><div class="kind">Artista</div><h1>${esc(a.name)}</h1><div class="meta">${a.fans.toLocaleString('es')} seguidores<span class="sep"></span>${a.albumsCount} lanzamientos</div></div></div>
      <div class="hdr-fade"></div>
      <div class="actions"><button class="big-play" data-act="play-list" data-list-target="top">${icon('play')}</button><button class="icon-btn" data-act="shuffle-list" data-list-target="top" title="Aleatorio">${icon('shuffle')}</button></div>
      <div class="section"><h2 style="margin-top:0">Populares</h2><div id="topList">${trackRows(a.top, { meta: { name: a.name, route: location.hash } })}</div>
      ${a.albums.length ? `<h2>Álbumes</h2><div class="grid">${cards(a.albums, 'album')}</div>` : ''}
      ${a.singles.length ? `<h2>Sencillos y EP</h2><div class="grid">${cards(a.singles.slice(0, 18), 'album')}</div>` : ''}
      ${a.related.length ? `<h2>A los fans también les gusta</h2><div class="grid">${cards(a.related, 'artist')}</div>` : ''}</div>`,
  };
}

async function renderAlbum(id) {
  const a = await api.album(id);
  if (!a) return '<div class="empty"><b>Álbum no encontrado</b></div>';
  setHeaderColor(a.coverSmall);
  const total = a.tracks.reduce((s, t) => s + t.duration, 0);
  return {
    flush: true,
    html: `<div class="hdr">${img(a.cover, 'art', a.title)}<div><div class="kind">${a.type === 'single' ? 'Sencillo' : a.type === 'ep' ? 'EP' : 'Álbum'}</div><h1>${esc(a.title)}</h1>
      <div class="meta"><a href="#/artist/${enc(a.artistId)}">${esc(a.artist)}</a><span class="sep"></span>${esc(a.year)}<span class="sep"></span>${a.tracks.length} canciones, ${fmtLong(total)}</div></div></div>
      <div class="hdr-fade"></div>
      <div class="actions"><button class="big-play" data-act="play-list">${icon('play')}</button><button class="icon-btn" data-act="shuffle-list" title="Aleatorio">${icon('shuffle')}</button><button class="icon-btn" data-act="queue-all" title="Añadir todo a la cola">${icon('queue')}</button></div>
      <div class="section">${trackRows(a.tracks, { meta: { name: a.title, route: location.hash, albumOrder: true }, album: false, cover: false })}
      <p class="note" style="margin-top:24px">${esc(a.label || '')}${a.genres?.length ? ' · ' + a.genres.map(esc).join(', ') : ''}</p></div>`,
  };
}

async function renderPlaylist(id) {
  const p = await api.playlist(id);
  if (!p) return '<div class="empty"><b>Lista no encontrada</b></div>';
  setHeaderColor(p.tracks[0]?.coverSmall);
  const total = p.tracks.reduce((s, t) => s + (t.duration || 0), 0);
  const covers = p.tracks.slice(0, 4).map(t => t.coverSmall);
  const art = covers.length >= 4 ? `<div class="art" style="display:grid;grid-template-columns:1fr 1fr;overflow:hidden">${covers.map(c => img(c)).join('')}</div>` : covers[0] ? img(p.tracks[0].cover, 'art') : `<div class="art" style="display:grid;place-items:center;font-size:72px;color:var(--muted)">${icon('music')}</div>`;
  return {
    flush: true,
    html: `<div class="hdr">${art}<div><div class="kind">Lista</div><h1>${esc(p.name)}</h1><div class="meta">${p.tracks.length} canciones${total ? ', ' + fmtLong(total) : ''}</div></div></div>
      <div class="hdr-fade"></div>
      <div class="actions"><button class="big-play" data-act="play-list" ${p.tracks.length ? '' : 'disabled'}>${icon('play')}</button><button class="icon-btn" data-act="shuffle-list" title="Aleatorio">${icon('shuffle')}</button>
        <button class="icon-btn" data-act="rename-playlist" data-id="${p.id}" title="Renombrar">${icon('edit')}</button>
        <button class="icon-btn" data-act="delete-playlist" data-id="${p.id}" title="Eliminar lista">${icon('trash')}</button></div>
      <div class="section">${p.tracks.length ? trackRows(p.tracks, { meta: { name: p.name, route: location.hash }, playlistId: p.id }) : '<div class="empty"><b>Esta lista está vacía</b>Añade canciones desde el menú ⋯ de cualquier canción.</div>'}</div>`,
  };
}

async function renderFavorites() {
  document.documentElement.style.setProperty('--hdr', '#4b3aa8');
  const f = state.favorites;
  return {
    flush: true,
    html: `<div class="hdr"><div class="art" style="display:grid;place-items:center;background:linear-gradient(135deg,#5b3cc4,#9ad7e0);font-size:80px">${icon('heart-fill')}</div><div><div class="kind">Lista</div><h1>Tus me gusta</h1><div class="meta">${f.length} canciones</div></div></div>
      <div class="hdr-fade"></div>
      <div class="actions"><button class="big-play" data-act="play-list" ${f.length ? '' : 'disabled'}>${icon('play')}</button><button class="icon-btn" data-act="shuffle-list" title="Aleatorio">${icon('shuffle')}</button></div>
      <div class="section">${f.length ? trackRows(f, { meta: { name: 'Tus me gusta', route: '#/favorites' } }) : '<div class="empty"><b>Aún no tienes canciones favoritas</b>Pulsa el corazón de cualquier canción.</div>'}</div>`,
  };
}

async function renderHistory() {
  state.history = await api.history();
  return `<h1 style="margin-top:8px;display:flex;justify-content:space-between;align-items:center;gap:12px">Historial ${state.history.length ? `<button class="btn ghost" data-act="clear-history" style="font-size:13px">Borrar</button>` : ''}</h1>
    ${state.history.length ? trackRows(state.history, { meta: { name: 'Historial', route: '#/history' } }) : '<div class="empty"><b>Todavía no has escuchado nada</b></div>'}`;
}

function importBox() {
  return `<div class="drop" id="dropZone">${icon('upload')} Elige canciones de la app <b>Archivos</b> o iCloud Drive (FLAC, WAV, ALAC/AAC, MP3…). Se copian a este dispositivo sin convertirlas.
    <br><label class="btn accent">Añadir canciones<input type="file" id="fileIn" multiple accept="audio/*,.flac,.m4a,.wav,.aiff,.mp3,.ogg,.opus" hidden></label><div class="note" id="impProg" style="margin-top:8px"></div></div>`;
}

async function renderLibrary() {
  const [tracks, u] = await Promise.all([api.localTracks(), api.localUsage()]);
  const ll = tracks.filter(t => t.quality?.lossless).length;
  const hr = tracks.filter(t => t.quality?.lossless && ((t.quality.bitDepth || 16) > 16 || (t.quality.sampleRate || 0) > 48000)).length;
  return `<h1 style="margin-top:8px">Mis archivos</h1>
    <p class="muted">${tracks.length} canciones · ${ll} sin pérdida${hr ? ` · ${hr} alta resolución` : ''} · ${fmtBytes(u.bytes)} en este dispositivo${u.quota ? ` (disponible ${fmtBytes(u.quota)})` : ''}</p>
    ${importBox()}
    ${tracks.length ? `<div class="actions" style="padding:16px 0"><button class="big-play" data-act="play-list">${icon('play')}</button><button class="icon-btn" data-act="shuffle-list" title="Aleatorio">${icon('shuffle')}</button></div>${trackRows(tracks, { meta: { name: 'Mis archivos', route: '#/library' }, playlistId: '__local' })}` : ''}`;
}

async function renderCollection() {
  return `<h1 style="margin-top:8px;display:flex;justify-content:space-between;align-items:center">Tu biblioteca <button class="icon-btn" data-action="new-playlist" title="Crear lista" style="font-size:26px">${icon('plus')}</button></h1><div class="coll">${libHtml()}</div>`;
}

const SRC_INFO = {
  local: ['Tus archivos', 'FLAC/WAV/ALAC hasta 24-bit/192 kHz. Calidad original. Suena con la pantalla bloqueada.'],
  youtube: ['YouTube', 'Catálogo comercial completo con el reproductor oficial. Se pausa al bloquear la pantalla. Sin EQ.'],
  audius: ['Audius', 'Artistas verificados · MP3 320 kbps · música independiente y electrónica.'],
  archive: ['Internet Archive', 'Live Music Archive y Netlabels · FLAC/MP3 · catálogo limitado.'],
};

async function renderSettings(section) {
  const s = state.settings = await api.settings();
  const u = await api.localUsage();
  const eq = s.eq;
  const proc = player.engine.processing;
  const onYT = player.backend === 'youtube' && player.current?.started;
  const order = [...s.sources, ...Object.keys(SRC_INFO).filter(k => !s.sources.includes(k))];
  return {
    html: `<div class="settings"><h1 style="margin-top:8px">Ajustes</h1>

    <section class="set-card" id="youtube"><h3>${icon('yt')} Catálogo completo (YouTube)</h3>
      <p>Para encontrar cualquier canción, Sonora busca la versión oficial en YouTube y la reproduce con el reproductor oficial. Buscar necesita una <b>clave gratuita de Google</b>, que se guarda solo en este dispositivo.</p>
      ${s.youtubeKey ? '' : `<ol class="steps">
        <li>Abre <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noopener" style="color:var(--accent)">console.cloud.google.com → YouTube Data API v3</a> e inicia sesión con tu cuenta de Google.</li>
        <li>Si te lo pide, crea un proyecto (cualquier nombre, por ejemplo «Sonora») y acepta las condiciones.</li>
        <li>Pulsa <b>Habilitar</b>.</li>
        <li>Ve a <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener" style="color:var(--accent)">Credenciales</a> → <b>Crear credenciales</b> → <b>Clave de API</b>.</li>
        <li>Copia la clave (empieza por «AIza…») y pégala aquí abajo. No hace falta tarjeta ni pagar nada.</li></ol>`}
      <div class="range-row"><input class="field" id="ytKey" style="flex:1" placeholder="AIza…" value="${esc(s.youtubeKey || '')}" autocomplete="off" autocapitalize="off" spellcheck="false"><button class="btn accent" data-act="yt-save">${s.youtubeKey ? 'Guardar' : 'Activar'}</button></div>
      <p class="note" id="ytStatus" style="margin-top:8px">${s.youtubeKey ? 'Clave guardada en este dispositivo. Límite gratuito: unas 100 canciones nuevas al día (las ya escuchadas no cuentan).' : 'Sin clave: suenan tus archivos, Audius, Internet Archive y vistas previas de 30 s.'}</p>
    </section>

    <section class="set-card" id="audio"><h3>Modo de audio</h3><p>Se aplica a tus archivos, Audius e Internet Archive. YouTube usa siempre su propio reproductor.</p>
      <div class="set-row"><label>Procesado avanzado<small>Ecualizador, crossfade, transición sin cortes y normalización.${isIOS ? ' <b style="color:var(--warn)">En iPhone, con esto activado la música se detiene al bloquear la pantalla</b> (limitación de Safari).' : ''} Requiere recargar.</small></label><input type="checkbox" class="switch" data-act-change="processing" ${s.processing ? 'checked' : ''}></div>
      <div class="${proc ? '' : 'disabled-block'}">
      <div class="set-row"><label>Crossfade<small>Fundido entre canciones. 0 = transición sin cortes.</small></label>
        <div class="range-row"><input type="range" min="0" max="12" step="1" value="${s.crossfade}" data-set="crossfade" style="width:170px"><output>${s.crossfade} s</output></div></div>
      <div class="set-row"><label>Normalización de volumen<small>ReplayGain del archivo o sonoridad publicada (LUFS) de esa grabación.</small></label><input type="checkbox" class="switch" data-set="normalize" ${s.normalize ? 'checked' : ''}></div>
      <div class="set-row"><label>Nivel objetivo</label>
        <select class="field" data-set="targetLufs">${[-23, -18, -16, -14, -11].map(v => `<option value="${v}" ${s.targetLufs == v ? 'selected' : ''}>${v} LUFS${v === -14 ? ' (normal)' : v === -11 ? ' (alto)' : v <= -18 ? ' (más dinámica)' : ''}</option>`).join('')}</select></div>
      <div class="set-row"><label>Limitador anti-saturación<small>Contiene los picos cuando la normalización o el EQ suben el nivel.</small></label><input type="checkbox" class="switch" data-set="limiter" ${s.limiter ? 'checked' : ''}></div>
      <div class="set-row"><label>Nivel de salida</label><div class="range-row" style="width:240px"><div class="meter"><div id="meterFill"></div></div><span class="led" id="clipLed"></span><output id="grOut" style="width:64px">0.0 dB</output></div></div>
      </div>
    </section>

    <section class="set-card" id="eq"><h3 style="display:flex;justify-content:space-between;align-items:center">Ecualizador de 10 bandas <input type="checkbox" class="switch" data-eq="enabled" ${eq.enabled ? 'checked' : ''} ${proc ? '' : 'disabled'}></h3>
      ${!proc ? '<p class="notice">Desactivado: activa «Procesado avanzado» arriba para usar el ecualizador.</p>' : onYT ? '<p class="notice">La canción actual suena por YouTube: su audio está dentro del reproductor de YouTube y no se puede ecualizar. El EQ se aplica a tus archivos, Audius e Internet Archive.</p>' : '<p>El preamplificador resta automáticamente el mayor realce para que no sature.</p>'}
      <div class="${proc ? '' : 'disabled-block'}">
      <div class="presets">${Object.keys(EQ_PRESETS).map(n => `<button class="chip ${eq.preset === n ? 'on' : ''}" data-preset="${esc(n)}">${esc(n)}</button>`).join('')}</div>
      <div class="eq ${eq.enabled ? '' : 'off'}" id="eqBands">
        <div class="band"><b>${eq.preamp > 0 ? '+' : ''}${eq.preamp}</b><input type="range" min="-12" max="12" step="0.5" value="${eq.preamp}" data-pre><span>Pre</span></div>
        ${EQ_FREQS.map((f, i) => `<div class="band"><b>${eq.bands[i] > 0 ? '+' : ''}${eq.bands[i]}</b><input type="range" min="-12" max="12" step="0.5" value="${eq.bands[i]}" data-band="${i}"><span>${f >= 1000 ? f / 1000 + 'k' : f}</span></div>`).join('')}
      </div></div>
    </section>

    <section class="set-card" id="sources"><h3>Fuentes de audio</h3><p>Cada canción se busca en todas las fuentes activas a la vez. Gana la coincidencia exacta de mejor calidad: tus archivos y las fuentes directas antes que YouTube; la vista previa solo como último recurso.</p>
      <div class="srcorder">${order.map(k => `<div class="so"><input type="checkbox" class="switch" data-src="${k}" ${s.sources.includes(k) ? 'checked' : ''}><b>${SRC_INFO[k][0]}<small>${SRC_INFO[k][1]}</small></b></div>`).join('')}</div>
      <div class="set-row" style="margin-top:8px"><label>Vistas previas de 30 s<small>Si no hay ninguna fuente completa, reproducir el fragmento de Deezer (siempre marcado como «Vista previa»).</small></label><input type="checkbox" class="switch" data-set="allowPreview" ${s.allowPreview ? 'checked' : ''}></div>
    </section>

    <section class="set-card" id="library"><h3>Tus archivos</h3><p>${u.count} canciones · ${fmtBytes(u.bytes)} guardados en este dispositivo.${u.persisted ? ' Almacenamiento protegido.' : ''}</p>
      ${importBox()}
      <p class="note" style="margin-top:10px">Safari puede borrar los datos de webs que no usas en semanas. Abrir Sonora desde la pantalla de inicio lo evita en la práctica; guarda una copia de seguridad de tus listas abajo.</p>
    </section>

    <section class="set-card" id="backup"><h3>Copia de seguridad</h3><p>Favoritos, listas e historial viven solo en este dispositivo. Descarga una copia para no perderlos o para pasarlos a otro.</p>
      <div class="range-row" style="flex-wrap:wrap"><button class="btn ghost" data-act="export">Descargar copia</button><label class="btn ghost">Restaurar copia<input type="file" id="backupIn" accept="application/json,.json" hidden></label></div>
    </section>

    <section class="set-card"><h3>Instalar en el iPhone</h3>
      <ol class="steps"><li>Abre esta página en <b>Safari</b>.</li><li>Toca el botón <b>Compartir</b> (cuadrado con flecha).</li><li>Elige <b>Añadir a pantalla de inicio</b> → <b>Añadir</b>.</li></ol>
      <p class="note">Se abrirá a pantalla completa, como una app.</p>
    </section>

    <section class="set-card"><h3>Diagnóstico</h3>
      <dl class="kv"><dt>Modo de audio</dt><dd>${proc ? 'procesado (Web Audio)' : 'sencillo (suena con pantalla bloqueada)'}</dd>
      <dt>Frecuencia de salida</dt><dd>${player.engine.outputSampleRate ? player.engine.outputSampleRate / 1000 + ' kHz (el navegador adapta el archivo a la del dispositivo)' : '—'}</dd>
      <dt>Formatos</dt><dd>${['audio/flac', 'audio/wav', 'audio/mp4; codecs="alac"', 'audio/mp4; codecs="mp4a.40.2"', 'audio/mpeg', 'audio/ogg; codecs="opus"'].map(m => { const a = new Audio().canPlayType(m); return `${m.split(';')[0].split('/')[1]}${m.includes('alac') ? '(alac)' : m.includes('mp4a') ? '(aac)' : ''} ${a ? '✓' : '✗'}`; }).join(' · ')}</dd></dl>
    </section></div>`,
    after() { if (section) document.getElementById(section)?.scrollIntoView({ block: 'start' }); startMeter(); },
  };
}

let meterRAF;
function startMeter() {
  cancelAnimationFrame(meterRAF);
  let hold = 0;
  const tick = () => {
    const fill = document.getElementById('meterFill');
    if (!fill) return;
    const { peak, reduction } = player.engine.meter();
    fill.style.width = Math.min(100, peak * 100) + '%';
    if (reduction < -0.5 || peak >= 0.999) hold = 30;
    document.getElementById('clipLed').classList.toggle('on', hold-- > 0);
    document.getElementById('grOut').textContent = `${reduction.toFixed(1)} dB`;
    meterRAF = requestAnimationFrame(tick);
  };
  tick();
}

// ---------- ajustes: eventos ----------
async function saveSettings(patch) { state.settings = await api.saveSettings(patch); player.updateSettings(state.settings); }
view.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.set === 'crossfade') t.nextElementSibling.textContent = t.value + ' s';
  if (t.dataset.band != null || t.dataset.pre != null) {
    const eq = { ...state.settings.eq, bands: state.settings.eq.bands.slice() };
    if (t.dataset.band != null) eq.bands[+t.dataset.band] = +t.value; else eq.preamp = +t.value;
    eq.preset = 'Personalizado';
    t.previousElementSibling.textContent = (+t.value > 0 ? '+' : '') + t.value;
    state.settings.eq = eq;
    player.updateSettings(state.settings);
    view.querySelectorAll('[data-preset]').forEach(b => b.classList.remove('on'));
    clearTimeout(view._eqT); view._eqT = setTimeout(() => api.saveSettings({ eq }), 300);
  }
});
view.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'fileIn') return importFromInput(t);
  if (t.id === 'backupIn') {
    try { store.import(await t.files[0].text()); toast('Copia restaurada'); await Promise.all([refreshFavorites(), refreshLibrary()]); state.history = await api.history(); }
    catch (err) { toast('No se pudo restaurar: ' + err.message, 'error'); }
    return;
  }
  if (t.dataset.actChange === 'processing') {
    await saveSettings({ processing: t.checked });
    toast('Recargando para aplicar el modo de audio…');
    return setTimeout(() => location.reload(), 700);
  }
  if (t.dataset.set) await saveSettings({ [t.dataset.set]: t.type === 'checkbox' ? t.checked : t.type === 'range' || t.tagName === 'SELECT' ? Number(t.value) : t.value });
  if (t.dataset.eq === 'enabled') { await saveSettings({ eq: { ...state.settings.eq, enabled: t.checked } }); $('#eqBands').classList.toggle('off', !t.checked); }
  if (t.dataset.src) await saveSettings({ sources: [...view.querySelectorAll('[data-src]')].filter(x => x.checked).map(x => x.dataset.src) });
});

async function importFromInput(input) {
  const files = [...input.files];
  if (!files.length) return;
  navigator.storage?.persist?.().catch(() => {});
  const prog = $('#impProg');
  const r = await api.importFiles(files, (i, n, name) => { if (prog) prog.textContent = i < n ? `Importando ${i + 1} de ${n}: ${name}` : ''; });
  toast(`${r.added} canciones añadidas${r.skipped ? `, ${r.skipped} ya estaban` : ''}${r.errors.length ? `, ${r.errors.length} con error` : ''}`, r.errors.length ? 'warn' : 'info');
  if (r.errors.length) console.warn(r.errors);
  input.value = '';
  updateTopStatus();
  router();
}

// ---------- acciones (delegación) ----------
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act],[data-action],[data-preset],[data-tab],[data-ftab],[data-ctl]');
  if (!el) { if (!e.target.closest('.menu')) hideMenu(); return; }
  if (el.dataset.ctl) return control(el.dataset.ctl);
  const act = el.dataset.act || el.dataset.action;
  const row = el.closest('.trow');
  const listEl = el.closest('[data-list]') || view.querySelector('[data-list]');
  const list = listEl && state.lists.get(listEl.dataset.list);

  if (el.dataset.preset) { await saveSettings({ eq: { ...state.settings.eq, bands: EQ_PRESETS[el.dataset.preset].slice(), preset: el.dataset.preset, enabled: true } }); return router(); }
  if (el.dataset.tab) return openRight(el.dataset.tab);
  if (el.dataset.ftab) return setFullTab(el.dataset.ftab);

  switch (act) {
    case 'fav': { e.stopPropagation(); const t = list?.tracks[+row.dataset.i]; if (t) await toggleFav(t); return; }
    case 'menu': e.stopPropagation(); return showTrackMenu(list.tracks[+row.dataset.i], el, listEl.dataset.playlist);
    case 'play-list': case 'shuffle-list': {
      const l = el.dataset.listTarget === 'top' ? state.lists.get(view.querySelector('#topList [data-list]').dataset.list) : list;
      if (!l?.tracks.length) return;
      if (act === 'shuffle-list') { player.shuffle = true; updateModes(); return player.playContext(l.tracks, Math.floor(Math.random() * l.tracks.length), l.meta); }
      if (player.ctx.route === (l.meta.route || '') && player.ctx.name === l.meta.name && player.current?.started) return player.toggle();
      return player.playContext(l.tracks, 0, l.meta);
    }
    case 'queue-all': player.addToQueue(list.tracks); return toast(`${list.tracks.length} canciones añadidas a la cola`);
    case 'play-album': { e.preventDefault(); e.stopPropagation(); const a = await api.album(el.dataset.id); return a && player.playContext(a.tracks, 0, { name: a.title, route: '#/album/' + enc(a.id) }); }
    case 'play-artist': { e.preventDefault(); e.stopPropagation(); const a = await api.artist(el.dataset.id); return a && player.playContext(a.top, 0, { name: a.name, route: '#/artist/' + enc(a.id) }); }
    case 'new-playlist': {
      const name = prompt('Nombre de la lista', `Mi lista n.º ${state.playlists.length + 1}`);
      if (!name) return;
      const p = await api.createPlaylist(name);
      await refreshLibrary();
      location.hash = '#/playlist/' + p.id; return;
    }
    case 'rename-playlist': { const name = prompt('Nuevo nombre'); if (name) { await api.updatePlaylist(el.dataset.id, { name }); await refreshLibrary(); router(); } return; }
    case 'delete-playlist': if (confirm('¿Eliminar esta lista?')) { await api.deletePlaylist(el.dataset.id); await refreshLibrary(); location.hash = '#/collection'; } return;
    case 'clear-history': if (confirm('¿Borrar todo el historial?')) { await api.clearHistory(); state.history = []; router(); } return;
    case 'yt-save': return saveYouTubeKey();
    case 'export': {
      const blob = new Blob([store.export()], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `sonora-copia-${new Date().toLocaleDateString('sv')}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000); return;
    }
    case 'back': return history.length > 1 ? history.back() : (location.hash = '#/');
    case 'fwd': return history.forward();
    case 'close-right': return closeRight();
    case 'tab-lyrics': return isMobile() ? openFull('lyrics') : toggleRight('lyrics');
    case 'tab-queue': return isMobile() ? openFull('queue') : toggleRight('queue');
    case 'tab-source': return isMobile() ? openFull('source') : toggleRight('source');
    case 'full-tab-source': return setFullTab('source');
    case 'open-full': if (e.target.closest('[data-ctl]')) return; return player.current && openFull();
    case 'close-full': return closeFull();
    case 'full-menu': return player.current && showTrackMenu(player.current.track, el);
    case 'q-remove': e.stopPropagation(); player.removeFromQueue(+el.dataset.i); return;
    case 'q-jump': return player.jumpToContext(+el.dataset.pos);
    case 'q-play-queued': return player.playQueued(+el.dataset.i);
    case 'use-cand': {
      const cur = player.current;
      const c = [...(cur.alternatives || []), ...(cur.result?.candidates || [])].find(x => x.ref === el.dataset.ref);
      return c && player.useCandidate(c);
    }
  }
});

async function saveYouTubeKey() {
  const key = $('#ytKey').value.trim();
  const st = $('#ytStatus');
  if (key && !/^AIza[0-9A-Za-z_\-]{35}$/.test(key)) { st.innerHTML = '<span style="color:var(--err)">La clave debe empezar por «AIza» y tener 39 caracteres.</span>'; return; }
  if (key) {
    st.textContent = 'Comprobando la clave…';
    try {
      const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=id&id=jNQXAC9IVRw&key=${enc(key)}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d?.error?.errors?.[0]?.reason === 'accessNotConfigured' ? 'la API «YouTube Data API v3» no está habilitada en tu proyecto (paso 3)' : d?.error?.message || 'clave rechazada');
    } catch (err) { st.innerHTML = `<span style="color:var(--err)">No funciona: ${esc(err.message)}</span>`; return; }
  }
  await saveSettings({ youtubeKey: key });
  toast(key ? 'YouTube activado: ya tienes el catálogo completo' : 'Clave eliminada');
  router();
}

// Fila de canción: tocar = reproducir (móvil); doble clic o clic en el número (ordenador)
view.addEventListener('dblclick', e => { const row = e.target.closest('.trow'); if (row && !e.target.closest('a,button')) playRow(row); });
view.addEventListener('click', e => {
  const row = e.target.closest('.trow'); if (!row) return;
  if (e.target.closest('a,button')) return;
  if (isMobile() || e.target.closest('.idx')) return playRow(row);
  view.querySelectorAll('.trow.sel').forEach(r => r.classList.remove('sel'));
  row.classList.add('sel');
});
// Con ratón, empezar a buscar la fuente al pulsar (antes de soltar) gana unos cientos de ms
view.addEventListener('pointerdown', e => {
  if (e.pointerType !== 'mouse') return;
  const row = e.target.closest('.trow'); if (!row || e.target.closest('a,button')) return;
  const t = state.lists.get(row.closest('[data-list]').dataset.list)?.tracks[+row.dataset.i];
  if (t) player.resolve(t).catch(() => {});
});
function playRow(row) {
  const l = state.lists.get(row.closest('[data-list]').dataset.list);
  const i = +row.dataset.i;
  if (player.current?.track.id === l.tracks[i].id && player.current.started) return player.toggle();
  player.playContext(l.tracks, i, l.meta);
}

// ---------- menú contextual ----------
const menu = $('#menu');
function hideMenu() { menu.hidden = true; }
function showMenu(items, anchor) {
  menu.innerHTML = items.map(it => it === '-' ? '<hr>' : `<button data-mi="${esc(it.id)}">${icon(it.icon)}${esc(it.label)}</button>`).join('');
  menu.hidden = false;
  menu._scroll = main.scrollTop;
  if (!isMobile()) {
    const r = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.right - mw)) + 'px';
    menu.style.top = (r.bottom + mh + 8 > innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4) + 'px';
  }
  return new Promise(res => { menu.onclick = ev => { const b = ev.target.closest('[data-mi]'); if (!b) return; ev.stopPropagation(); hideMenu(); res(b.dataset.mi); }; });
}
async function showTrackMenu(t, anchor, playlistId) {
  const items = [
    { id: 'next', icon: 'next2', label: 'Reproducir a continuación' },
    { id: 'queue', icon: 'queue', label: 'Añadir a la cola' },
    { id: 'fav', icon: state.favIds.has(t.id) ? 'heart-fill' : 'heart', label: state.favIds.has(t.id) ? 'Quitar de Me gusta' : 'Añadir a Me gusta' },
    { id: 'pl', icon: 'plus', label: 'Añadir a una lista…' },
    ...(t.artistId || t.albumId ? ['-'] : []),
    ...(t.artistId ? [{ id: 'artist', icon: 'user', label: 'Ir al artista' }] : []),
    ...(t.albumId ? [{ id: 'album', icon: 'disc', label: 'Ir al álbum' }] : []),
    ...(playlistId === '__local' ? ['-', { id: 'rmlocal', icon: 'trash', label: 'Borrar del dispositivo' }] : playlistId ? ['-', { id: 'rm', icon: 'trash', label: 'Quitar de esta lista' }] : []),
  ];
  const r = await showMenu(items, anchor);
  if (r === 'next') { player.playNext(t); toast('Sonará a continuación'); }
  if (r === 'queue') { player.addToQueue(t); toast('Añadida a la cola'); }
  if (r === 'fav') toggleFav(t);
  if (r === 'artist') { closeFull(true); location.hash = '#/artist/' + enc(t.artistId); }
  if (r === 'album') { closeFull(true); location.hash = '#/album/' + enc(t.albumId); }
  if (r === 'rm') { await api.updatePlaylist(playlistId, { remove: t.id }); await refreshLibrary(); router(); }
  if (r === 'rmlocal' && confirm(`¿Borrar «${t.title}» de este dispositivo?`)) { await api.removeLocal(t.id); updateTopStatus(); router(); }
  if (r === 'pl') {
    const pick = await showMenu([{ id: '__new', icon: 'plus', label: 'Nueva lista' }, ...(state.playlists.length ? ['-'] : []), ...state.playlists.map(p => ({ id: p.id, icon: 'music', label: p.name }))], anchor);
    let id = pick;
    if (pick === '__new') { const name = prompt('Nombre de la lista'); if (!name) return; id = (await api.createPlaylist(name)).id; }
    await api.updatePlaylist(id, { add: t });
    await refreshLibrary();
    toast(`Añadida a «${state.playlists.find(p => p.id === id)?.name}»`);
  }
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { hideMenu(); if (state.fullOpen) closeFull(); } });
addEventListener('resize', () => { hideMenu(); placeYT(); });
main.addEventListener('scroll', () => { if (!menu.hidden && Math.abs(main.scrollTop - (menu._scroll || 0)) > 60) hideMenu(); $('#topbar').classList.toggle('solid', main.scrollTop > 40); }, { passive: true });

// ---------- favoritos / biblioteca ----------
async function toggleFav(t) {
  const { favorite } = await api.toggleFavorite(t);
  await refreshFavorites();
  toast(favorite ? 'Añadida a Tus me gusta' : 'Quitada de Tus me gusta');
  $$(`.trow[data-id="${CSS.escape(t.id)}"] .fav`).forEach(b => { b.classList.toggle('on', favorite); b.innerHTML = icon(favorite ? 'heart-fill' : 'heart'); });
  updateNowPlaying();
  if (document.body.dataset.route === 'favorites') router();
}
async function refreshFavorites() { state.favorites = await api.favorites(); state.favIds = new Set(state.favorites.map(f => f.id)); renderLib(); }
async function refreshLibrary() { state.playlists = await api.playlists(); renderLib(); }
function libHtml() {
  const r = player.ctx.route;
  return `<a class="lib-item ${r === '#/favorites' ? 'playing' : ''}" href="#/favorites"><div class="thumb grad">${icon('heart-fill')}</div><div><div class="t1">Tus me gusta</div><div class="t2">Lista • ${state.favorites.length} canciones</div></div></a>
    <a class="lib-item" href="#/history"><div class="thumb hist">${icon('clock')}</div><div><div class="t1">Historial</div><div class="t2">${state.history.length} reproducidas</div></div></a>
    <a class="lib-item ${r === '#/library' ? 'playing' : ''}" href="#/library"><div class="thumb">${icon('folder')}</div><div><div class="t1">Mis archivos</div><div class="t2">${lib.count()} canciones en este dispositivo</div></div></a>
    ${state.playlists.map(p => `<a class="lib-item ${r === '#/playlist/' + p.id ? 'playing' : ''}" href="#/playlist/${p.id}"><div class="thumb ${p.covers.length >= 4 ? 'mosaic' : ''}">${p.covers.length >= 4 ? p.covers.map(c => img(c)).join('') : p.covers[0] ? img(p.covers[0]) : icon('music')}</div><div><div class="t1">${esc(p.name)}</div><div class="t2">Lista • ${p.count} canciones</div></div></a>`).join('')}`;
}
function renderLib() {
  $('#libList').innerHTML = libHtml(); hydrateCovers($('#libList'));
  if (document.body.dataset.route === 'collection') { const c = view.querySelector('.coll'); if (c) { c.innerHTML = libHtml(); hydrateCovers(c); } }
}

// ---------- controles de reproducción (barra, mini y pantalla completa) ----------
function control(name) {
  switch (name) {
    case 'play': return player.toggle();
    case 'next': return player.next();
    case 'prev': return player.prev();
    case 'shuffle': return player.setShuffle(!player.shuffle);
    case 'repeat': return player.cycleRepeat();
    case 'fav': return player.current && toggleFav(player.current.track);
    case 'mute': { const v = player.settings.volume ?? 0.8; if (v > 0) { state.preMute = v; setVol(0); } else setVol(state.preMute || 0.8); return; }
  }
}
const npSet = (k, fn) => $$(`[data-np="${k}"]`).forEach(fn);

function updateNowPlaying() {
  const c = player.current, t = c?.track;
  $('#mini').hidden = !t;
  $$('[data-ctl=fav]').forEach(b => { b.hidden = !t; });
  if (!t) { npSet('title', e => e.textContent = ''); npSet('artist', e => e.textContent = ''); npSet('badge', e => e.hidden = true); return; }
  npSet('cover', e => { e.hidden = false; setImg(e, t.coverSmall || t.cover); });
  npSet('cover-big', e => setImg(e, t.cover || t.coverSmall));
  npSet('title', e => { e.textContent = t.title; e.href = t.albumId ? '#/album/' + enc(t.albumId) : '#/library'; });
  npSet('artist', e => { e.textContent = t.artist; e.href = t.artistId ? '#/artist/' + enc(t.artistId) : '#/library'; });
  npSet('title-text', e => e.textContent = t.title);
  npSet('artist-text', e => e.textContent = c.choice ? `${t.artist}${c.choice.source === 'preview' ? ' · vista previa' : ''}` : player.loading ? 'Buscando…' : t.artist);
  npSet('ctx', e => e.textContent = player.ctx.name || 'Sonora');
  const fav = state.favIds.has(t.id);
  $$('[data-ctl=fav]').forEach(b => { b.classList.toggle('on', fav); b.innerHTML = icon(fav ? 'heart-fill' : 'heart'); });
  const q = c.choice ? qualityLabel(c.choice.quality, c.choice.source) : null;
  npSet('badge', e => { e.hidden = !q; if (q) { e.textContent = q.tag ? `${q.tag} · ${q.text}` : q.text; e.className = 'qbadge ' + q.cls; e.title = `Fuente: ${SOURCE_NAMES[c.choice.source]}`; } });
  if (player.ad) npSet('badge', e => { e.hidden = false; e.textContent = 'Anuncio de YouTube'; e.className = 'qbadge yt'; });
  document.title = `${t.title} · ${t.artist}`;
  dominant(t.coverSmall || t.cover).then(col => document.documentElement.style.setProperty('--np', col));
  $$('.trow').forEach(r => {
    const on = r.dataset.id === t.id;
    r.classList.toggle('playing', on);
    const n = r.querySelector('.idx .n');
    if (on) n.innerHTML = `<span class="eqbars ${player.playing ? '' : 'paused'}"><i></i><i></i><i></i><i></i></span>`;
    else if (n.querySelector('.eqbars')) n.textContent = +r.dataset.i + 1;
  });
  updateYT();
  renderLib();
}
function updatePlayState() {
  const playing = player.playing;
  $$('[data-ctl=play]').forEach(b => { b.innerHTML = icon(playing ? 'pause' : 'play'); b.classList.toggle('loading', player.loading); });
  $$('.eqbars').forEach(b => b.classList.toggle('paused', !playing));
  $('#full').classList.toggle('paused', !playing && player.backend !== 'youtube');
  const l = state.lists.get(view.querySelector('[data-list]')?.dataset.list);
  const mine = l && player.ctx.name === l.meta.name && player.ctx.route === (l.meta.route || '');
  view.querySelectorAll('.big-play').forEach(b => { b.innerHTML = icon(mine && playing ? 'pause' : 'play'); });
}
function updateModes() {
  $$('[data-ctl=shuffle]').forEach(b => b.classList.toggle('on', player.shuffle));
  $$('[data-ctl=repeat]').forEach(b => { b.classList.toggle('on', player.repeat !== 'off'); b.innerHTML = icon('repeat') + (player.repeat === 'one' ? '<span class="badge1">1</span>' : ''); b.title = { off: 'Repetir: no', all: 'Repetir: todo', one: 'Repetir: una' }[player.repeat]; });
}

let dragging = false, lastDur = 0, lastT = 0;
function paintProgress(t) {
  const p = lastDur ? Math.min(100, (t / lastDur) * 100) : 0;
  $$('.seek .fill').forEach(f => f.style.width = p + '%');
  $$('.seek .knob').forEach(k => k.style.left = p + '%');
  npSet('mini-fill', f => f.style.width = p + '%');
  npSet('cur', e => e.textContent = fmt(t));
  npSet('dur', e => e.textContent = fmt(lastDur));
}
player.addEventListener('time', ({ detail: { t, d } }) => {
  lastDur = d || player.current?.track?.duration || 0; lastT = t;
  if (!dragging) paintProgress(t);
  syncLyrics(t);
});
player.engine.addEventListener('buffer', ({ detail }) => { if (lastDur) $$('.seek .buf').forEach(b => b.style.width = Math.min(100, detail / lastDur * 100) + '%'); });
player.addEventListener('track', () => {
  $$('.seek .buf').forEach(b => b.style.width = '0%');
  if (!player.current?.started) { lastDur = player.current?.track?.duration || 0; paintProgress(player._restoreAt || 0); }
  updateNowPlaying(); updatePlayState();
  if (state.rightTab || state.fullTab) renderPanel();
});
player.addEventListener('quality', () => { updateNowPlaying(); if ((state.rightTab || state.fullTab) === 'source') renderPanel(); });
player.addEventListener('state', () => { updatePlayState(); if (player.playing) $('#ytTap').hidden = true; });
player.addEventListener('backend', updateYT);
player.addEventListener('queue', () => { updateModes(); if ((state.rightTab || state.fullTab) === 'queue') renderPanel(); });
player.addEventListener('history', async () => { state.history = await api.history(); renderLib(); });
player.addEventListener('toast', ({ detail }) => toast(detail.msg, detail.kind));
player.addEventListener('ad', ({ detail }) => {
  ytDock.classList.toggle('ad', detail);
  if (detail) {
    npSet('badge', e => { e.hidden = false; e.textContent = 'Anuncio de YouTube'; e.className = 'qbadge yt'; });
    if (!state.adTip) { state.adTip = true; toast('YouTube está poniendo un anuncio; la canción empieza justo después. Si en el vídeo aparece «Saltar», puedes tocarlo.', 'info'); }
  } else updateNowPlaying();
});
player.addEventListener('needstap', () => { $('#ytTap').hidden = false; updateYT(); toast('Toca el vídeo una vez para empezar (Safari lo exige la primera vez)', 'info'); });

// sliders (progreso y volumen)
function slider(el, { onMove, onEnd }) {
  const at = e => { const r = el.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  el.addEventListener('pointerdown', e => {
    e.stopPropagation();
    el.setPointerCapture(e.pointerId); el.classList.add('drag'); onMove(at(e));
    const mv = ev => onMove(at(ev));
    const up = ev => { el.classList.remove('drag'); el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); onEnd?.(at(ev)); };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  });
}
$$('.seek').forEach(s => slider(s, {
  onMove: p => { dragging = true; paintProgress(p * lastDur); },
  onEnd: p => { dragging = false; if (lastDur) player.seek(p * lastDur); },
}));
const vol = $('#vol');
function setVol(v) { player.setVolume(v); setVolUI(v); }
function setVolUI(v) { vol.querySelector('.fill').style.width = v * 100 + '%'; vol.querySelector('.knob').style.left = v * 100 + '%'; $$('[data-ctl=mute]').forEach(b => b.innerHTML = icon(v === 0 ? 'mute' : v < 0.5 ? 'vol-low' : 'vol')); }
slider(vol, { onMove: setVol });
vol.addEventListener('wheel', e => { e.preventDefault(); setVol(Math.max(0, Math.min(1, (player.settings.volume ?? 0.8) - Math.sign(e.deltaY) * 0.05))); }, { passive: false });
if (isIOS) $$('.vol-ctl').forEach(x => x.style.display = 'none'); // en iPhone el volumen va por botones

document.addEventListener('keydown', e => {
  if (e.target.matches('input, textarea, select')) return;
  if (e.code === 'Space') { e.preventDefault(); player.toggle(); }
  else if (e.code === 'ArrowRight' && e.shiftKey) player.next();
  else if (e.code === 'ArrowLeft' && e.shiftKey) player.prev();
  else if (e.code === 'ArrowRight') player.seek(player.position + 10);
  else if (e.code === 'ArrowLeft') player.seek(player.position - 10);
  else if (e.key === 'm') control('mute');
  else if (e.key === 's') control('shuffle');
  else if (e.key === 'r') control('repeat');
  else if (e.key === 'l') toggleRight('lyrics');
  else if (e.key === '/') { e.preventDefault(); location.hash = '#/search'; $('#q').focus(); }
});

// ---------- búsqueda instantánea ----------
$('#q').addEventListener('input', e => {
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  searchTimer = setTimeout(() => {
    const h = '#/search' + (q ? '/' + enc(q) : '');
    if (location.hash === h) return;
    if (location.hash.startsWith('#/search')) { history.replaceState(null, '', h); router(); } else location.hash = h;
  }, 250);
});
$('#q').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
$('#q').addEventListener('focus', () => { if (!location.hash.startsWith('#/search')) location.hash = '#/search' + ($('#q').value.trim() ? '/' + enc($('#q').value.trim()) : ''); });
$$('.tabbar [data-nav=search]').forEach(a => a.addEventListener('click', () => setTimeout(() => $('#q').focus(), 60)));

// ---------- panel: cola / letra / fuente (lateral en ordenador, dentro del reproductor en móvil) ----------
const right = $('#right'), rightBody = $('#rightBody'), fullBody = $('#fullBody');
function openRight(tab) { state.rightTab = tab; right.hidden = false; right.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab)); renderPanel(); }
function closeRight() { state.rightTab = null; right.hidden = true; }
function toggleRight(tab) { state.rightTab === tab ? closeRight() : openRight(tab); }
function setFullTab(tab) {
  if (isMobile() && state.fullTab === tab) { state.fullTab = null; fullBody.hidden = true; }
  else { state.fullTab = tab; fullBody.hidden = false; }
  $$('[data-ftab]').forEach(b => b.classList.toggle('on', b.dataset.ftab === state.fullTab));
  renderPanel();
  if (state.fullTab && isMobile()) setTimeout(() => fullBody.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
}

async function renderPanel() {
  const targets = [];
  if (state.rightTab && !right.hidden) targets.push([rightBody, state.rightTab]);
  if (state.fullOpen && state.fullTab) targets.push([fullBody, state.fullTab]);
  for (const [el, tab] of targets) await renderPanelInto(el, tab);
}

async function renderPanelInto(body, tab) {
  const c = player.current;
  if (tab === 'queue') {
    const up = player.upcoming(60);
    const item = (t, attrs, extra = '') => `<div class="qitem" ${attrs}>${img(t.coverSmall || t.cover)}<div><div class="t1">${esc(t.title)}</div><div class="t2">${esc(t.artist)}</div></div>${extra}</div>`;
    body.innerHTML = `${c ? `<div class="qsec">Sonando</div>${item(c.track, '').replace('class="qitem"', 'class="qitem now"')}` : '<div class="empty">Nada en reproducción</div>'}
      ${up.queue.length ? `<div class="qsec">En la cola</div>${up.queue.map((t, i) => item(t, `data-act="q-play-queued" data-i="${i}"`, `<button class="icon-btn x" data-act="q-remove" data-i="${i}" title="Quitar">${icon('x')}</button>`)).join('')}` : ''}
      ${up.context.length ? `<div class="qsec">A continuación de: ${esc(player.ctx.name || 'la lista')}${player.shuffle ? ' (aleatorio)' : ''}</div>${up.context.map(x => item(x.track, `data-act="q-jump" data-pos="${x.pos}"`)).join('')}` : ''}`;
  } else if (tab === 'lyrics') {
    if (!c) { body.innerHTML = '<div class="empty">Nada en reproducción</div>'; return; }
    const t = c.track;
    if (state.lyrics?.id !== t.id) {
      state.lyrics = { id: t.id, loading: true };
      body.innerHTML = '<div class="empty">Buscando letra…</div>';
      const l = await api.lyrics(t).catch(() => ({ found: false }));
      if (state.lyrics.id !== t.id) return;
      state.lyrics = { id: t.id, ...l, lines: l.synced ? parseLrc(l.synced) : null };
    }
    const L = state.lyrics;
    if (L.loading) return;
    if (!L.found) body.innerHTML = '<div class="empty"><b>Sin letra disponible</b>No hay letra para esta canción en LRCLIB.</div>';
    else if (L.instrumental) body.innerHTML = '<div class="empty"><b>♪ Instrumental</b></div>';
    else if (L.lines) body.innerHTML = `<div class="lyrics">${L.lines.map((x, i) => `<p data-t="${x.t}" data-li="${i}">${esc(x.text) || '♪'}</p>`).join('')}<div class="src">Letra sincronizada · LRCLIB${c.choice?.source === 'youtube' ? ' · puede desfasarse si el vídeo tiene introducción' : ''}</div></div>`;
    else body.innerHTML = `<div class="lyrics plain">${esc(L.plain).split('\n').map(x => `<p>${x || '&nbsp;'}</p>`).join('')}<div class="src">Letra sin sincronizar · LRCLIB</div></div>`;
    state.lyricIdx = -1;
    body.querySelectorAll('.lyrics p[data-t]').forEach(p => p.onclick = () => player.seek(+p.dataset.t));
    syncLyrics(lastT, true);
  } else if (tab === 'source') {
    if (!c) { body.innerHTML = '<div class="empty">Nada en reproducción</div>'; return; }
    const ch = c.choice, r = c.result;
    if (!r) { body.innerHTML = '<div class="empty">Buscando fuentes…</div>'; return; }
    const q = ch ? qualityLabel(ch.quality, ch.source) : null;
    const item = c.item, proc = player.engine.processing;
    const yt = ch?.source === 'youtube';
    body.innerHTML = `
      <div class="srcbox"><h4>Fuente en uso</h4>${ch ? `<div class="big">${esc(SOURCE_NAMES[ch.source])} ${q ? `<span class="qbadge ${q.cls}" style="margin:0">${esc(q.tag ? q.tag + ' · ' + q.text : q.text)}</span>` : ''}</div>
        <dl class="kv"><dt>Coincidencia</dt><dd>${Math.round(ch.score * 100)}% · ${esc((ch.reasons || []).join(', '))}</dd>
        ${yt ? `<dt>Vídeo</dt><dd>${esc(ch.title)} · ${esc(ch.channel || '')}</dd>` : `<dt>Códec</dt><dd>${esc(ch.quality?.codec || '—')}${ch.quality?.lossless ? ' (sin pérdida)' : ''}</dd>
        ${ch.quality?.bitDepth ? `<dt>Resolución</dt><dd>${ch.quality.bitDepth} bit</dd>` : ''}
        ${ch.quality?.sampleRate ? `<dt>Frecuencia</dt><dd>${ch.quality.sampleRate / 1000} kHz</dd>` : ''}
        ${ch.quality?.bitrate ? `<dt>Bitrate</dt><dd>${ch.quality.bitrate} kbps</dd>` : ''}
        <dt>Dato</dt><dd>${esc(ch.quality?.origin || '—')}</dd>
        <dt>Normalización</dt><dd>${!proc ? 'no (modo sencillo)' : !player.settings.normalize ? 'desactivada' : item?.loud ? `${item.gainDb > 0 ? '+' : ''}${item.gainDb.toFixed(1)} dB (${esc(item.loud.how)})` : 'sin dato de sonoridad para esta grabación'}</dd>`}
        ${ch.link ? `<dt>Origen</dt><dd><a href="${esc(ch.link)}" target="_blank" rel="noopener" style="color:var(--accent)">abrir ↗</a></dd>` : ''}
        </dl>
        ${yt ? '<p class="notice" style="margin:12px 0 0">Con YouTube no están disponibles el ecualizador, el crossfade, la transición sin cortes, la normalización ni la calidad medida: el audio está dentro del reproductor oficial de YouTube y la calidad la decide YouTube. Además, Safari lo pausa al bloquear la pantalla.</p>' : ''}`
        : `<p style="margin:0">${esc(r.message || 'Sin fuente')}</p>`}</div>
      <div class="srcbox"><h4>Canción buscada</h4><dl class="kv"><dt>Título</dt><dd>${esc(c.track.title)}</dd><dt>Artista</dt><dd>${esc(c.track.artist)}</dd><dt>Duración</dt><dd>${fmt(c.track.duration)}</dd><dt>ISRC</dt><dd>${esc(r.track?.isrc || c.track.isrc || '—')}</dd><dt>Búsqueda</dt><dd>${r.cached ? 'desde la memoria del dispositivo' : (r.ms ?? '—') + ' ms'}</dd></dl></div>
      <div class="qsec">Candidatos evaluados</div>
      ${(r.candidates || []).map(x => `<div class="cand ${x.rejected ? 'rej' : ''}"><div><b>${esc(SOURCE_NAMES[x.source])}</b> · ${esc(x.title)} — ${esc(x.channel || x.artist)} ${x.duration ? '· ' + fmt(x.duration) : ''}</div>
        <div class="cs">${x.rejected ? '✗' : Math.round(x.score * 100) + '%'}</div><div class="cr">${esc((x.reasons || []).join(' · '))}${!x.rejected && x.score >= 0.8 && x.ref !== ch?.ref ? ` · <button data-act="use-cand" data-ref="${esc(x.ref)}">usar esta</button>` : ''}</div></div>`).join('') || '<p class="note">Ninguna fuente devolvió resultados.</p>'}
      ${r.errors?.length ? `<p class="note">Avisos: ${r.errors.map(e => esc(SOURCE_NAMES[e.source] + ': ' + e.error)).join('; ')}</p>` : ''}`;
  }
  hydrateIcons(body); hydrateCovers(body);
}

function parseLrc(s) {
  const out = [];
  for (const line of s.split('\n')) {
    const tags = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const text = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of tags) out.push({ t: +m[1] * 60 + +m[2], text });
  }
  return out.sort((a, b) => a.t - b.t);
}
function syncLyrics(t, force = false) {
  if (!state.lyrics?.lines || state.lyrics.id !== player.current?.track.id) return;
  const lines = state.lyrics.lines;
  let i = -1;
  for (let k = 0; k < lines.length; k++) { if (lines[k].t <= t + 0.15) i = k; else break; }
  if (i === state.lyricIdx && !force) return;
  state.lyricIdx = i;
  for (const body of [rightBody, fullBody]) {
    const ps = body.querySelectorAll('.lyrics p[data-li]');
    if (!ps.length) continue;
    ps.forEach((p, k) => { p.classList.toggle('now', k === i); p.classList.toggle('past', k < i); });
    if (ps[i] && body.offsetParent) {
      const box = body === fullBody ? fullBody.closest('.full-inner') : body;
      const pr = ps[i].getBoundingClientRect(), br = box.getBoundingClientRect();
      if (body === rightBody || state.fullTab === 'lyrics') box.scrollBy({ top: pr.top - br.top - br.height * 0.4, behavior: 'smooth' });
    }
  }
}

// ---------- pantalla completa ----------
const full = $('#full');
function openFull(tab) {
  if (!player.current) return;
  state.fullOpen = true;
  full.classList.add('open'); full.setAttribute('aria-hidden', 'false');
  if (tab || !isMobile()) setFullTab(tab || state.fullTab || 'lyrics');
  if (!location.hash.endsWith('?full')) history.pushState(null, '', location.hash + '?full');
  setTimeout(placeYT, 400); placeYT();
}
function closeFull(fromRouter = false) {
  if (!state.fullOpen) return;
  state.fullOpen = false;
  full.classList.remove('open'); full.setAttribute('aria-hidden', 'true');
  if (!fromRouter && location.hash.endsWith('?full')) { state.justClosedFull = true; history.back(); }
  placeYT();
}
addEventListener('popstate', () => { if (state.fullOpen && !location.hash.endsWith('?full')) closeFull(true); });
// el hash "?full" no es una ruta distinta: se ignora en el router
const _router = router;
let lastRouted = null;
router = async () => {
  const h = location.hash.replace('?full', '');
  if (location.hash.endsWith('?full') || (h === lastRouted && state.justClosedFull)) { state.justClosedFull = false; return; }
  lastRouted = h;
  return _router();
};

// Deslizar hacia abajo para cerrar; izquierda/derecha sobre la portada para cambiar de canción
(function gestures() {
  let sx = 0, sy = 0, dy = 0, mode = null, startScroll = 0;
  const inner = full.querySelector('.full-inner');
  full.addEventListener('touchstart', e => {
    if (e.target.closest('.slider, .full-body')) { mode = 'none'; return; }
    const p = e.touches[0]; sx = p.clientX; sy = p.clientY; dy = 0; mode = null; startScroll = inner.scrollTop;
  }, { passive: true });
  full.addEventListener('touchmove', e => {
    if (mode === 'none') return;
    const p = e.touches[0], dx = p.clientX - sx; dy = p.clientY - sy;
    if (!mode) mode = Math.abs(dy) > Math.abs(dx) ? (dy > 0 && startScroll <= 0 ? 'down' : 'none') : (e.target.closest('.full-art') ? 'side' : 'none');
    if (mode === 'down') { full.classList.add('dragging'); full.style.transform = `translateY(${Math.max(0, dy)}px)`; }
    if (mode === 'side') full.querySelector('.full-art').style.transform = `translateX(${dx * 0.6}px)`;
  }, { passive: true });
  full.addEventListener('touchend', e => {
    const dx = (e.changedTouches[0]?.clientX || sx) - sx;
    full.classList.remove('dragging'); full.style.transform = '';
    const art = full.querySelector('.full-art'); art.style.transform = '';
    if (mode === 'down' && dy > 110) closeFull();
    if (mode === 'side' && Math.abs(dx) > 70) dx < 0 ? player.next() : player.prev();
    mode = null;
  });
})();

// ---------- reproductor de YouTube: en la portada (pantalla completa) o flotante ----------
const ytDock = $('#ytDock');
function ytActive() { return player.backend === 'youtube' && !!player.current?.choice && player.current.choice.source === 'youtube'; }
function updateYT() {
  const on = ytActive();
  ytDock.hidden = !on;
  document.body.classList.toggle('yt-on', on); // los avisos suben para no tapar el vídeo
  $('#fullArt').classList.toggle('yt', on && state.fullOpen);
  if (!on) $('#ytTap').hidden = true;
  placeYT();
}
function placeYT() {
  const on = ytActive();
  $('#fullArt').classList.toggle('yt', on && state.fullOpen);
  if (!on) return;
  if (state.fullOpen) {
    const r = $('#fullArt').getBoundingClientRect();
    Object.assign(ytDock.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', right: 'auto', bottom: 'auto' });
    ytDock.classList.add('in-art');
  } else {
    Object.assign(ytDock.style, { left: '', top: '', width: '', height: '', right: '', bottom: '' });
    ytDock.classList.remove('in-art');
  }
}
full.querySelector('.full-inner').addEventListener('scroll', placeYT, { passive: true });

// ---------- avisos ----------
function toast(msg, kind = 'info') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind; el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, kind === 'error' || kind === 'warn' ? 5000 : 2500);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
}

function updateTopStatus() {
  $('#topStatus').innerHTML = `<span class="pill" title="Tus archivos"><span class="dot ${lib.count() ? 'ok' : ''}"></span>${lib.count()} archivos</span>
    <a class="pill" href="#/settings/youtube" title="Catálogo completo"><span class="dot ${state.settings.youtubeKey ? 'ok' : ''}"></span>YouTube</a>`;
}

// ---------- arranque ----------
(async function boot() {
  hydrateIcons();
  state.settings = await api.settings();
  await lib.init();
  [state.history] = await Promise.all([api.history(), refreshFavorites(), refreshLibrary()]);
  setVolUI(state.settings.volume ?? 0.8);
  await player.init(state.settings);
  updateModes(); updateNowPlaying(); updatePlayState(); renderLib(); updateTopStatus();
  addEventListener('hashchange', router);
  if (location.hash.endsWith('?full')) history.replaceState(null, '', location.hash.replace('?full', ''));
  router();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
