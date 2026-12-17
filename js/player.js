// Reproductor: cola, aleatorio, repetición, resolución de fuentes, transiciones,
// normalización y recuperación de errores. Une dos motores con la misma interfaz:
//  · 'web'     → motor de audio (fuentes directas: local, Audius, Archive, vista previa)
//  · 'youtube' → reproductor oficial IFrame de YouTube
import { api } from './api.js';
import { AudioEngine } from './engine.js';
import { YouTubePlayer } from './yt-player.js';
import { youtube } from './sources/youtube.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class Player extends EventTarget {
  constructor() {
    super();
    this.engine = new AudioEngine();
    this.yt = new YouTubePlayer('ytFrame');
    this.ctx = { tracks: [], name: '', route: '' };
    this.order = []; this.pos = -1;
    this.upNext = [];
    this.shuffle = false; this.repeat = 'off';
    this.current = null;      // { track, result, choice, alternatives, item, backend, started }
    this.nextPrep = null;     // { track, r, item }
    this.backend = 'web';
    this.loading = false;
    this.settings = {};
    this.resolveCache = new Map();
    this.retries = 0; this.skips = 0;
    this.#wire();
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  toast(msg, kind = 'info') { this.emit('toast', { msg, kind }); }

  async init(settings) {
    this.settings = settings;
    youtube.key = settings.youtubeKey || '';
    this.engine.setProcessing(settings.processing);
    this.engine.applySettings(settings);
    this.engine.setVolume(settings.volume ?? 0.8);
    if (youtube.key) this.yt.load().catch(() => {}); // precarga: el primer «play» es inmediato
    this.#restore();
  }

  updateSettings(patch) {
    const keyChanged = patch.youtubeKey !== undefined && patch.youtubeKey !== this.settings.youtubeKey;
    this.settings = { ...this.settings, ...patch };
    youtube.key = this.settings.youtubeKey || '';
    if (keyChanged || patch.sources || patch.allowPreview !== undefined) this.resolveCache.clear();
    if (keyChanged && youtube.key) this.yt.load().catch(() => {});
    this.engine.applySettings(this.settings);
    for (const d of this.engine.decks) if (d.item) { d.item.gainDb = this.#gainFrom(d.item.loud); this.engine.setTrackGain(d, d.item.gainDb); }
    this.nextPrep = null;
  }

  // ---------- resolución ----------
  resolve(track) {
    if (this.resolveCache.has(track.id)) return this.resolveCache.get(track.id);
    const p = api.resolve(track, { sources: this.settings.sources, allowPreview: this.settings.allowPreview })
      .then(r => ({ result: r, choice: r.best, alternatives: r.alternatives.slice() }));
    this.resolveCache.set(track.id, p);
    p.then(r => { if (!r.choice) setTimeout(() => this.resolveCache.delete(track.id), 60_000); }, () => this.resolveCache.delete(track.id));
    return p;
  }

  // Normalización: ReplayGain del fichero, o la sonoridad (LUFS) que publica Deezer para esa
  // misma grabación. Sólo se aplica en modo procesado.
  #loudFor(choice, track, result) {
    if (choice.source === 'local' && result?.replayGain?.track != null && choice.ref === result.best?.ref) return { rg: result.replayGain.track, how: 'ReplayGain del archivo' };
    const g = track.gain ?? result?.track?.gain;
    if (g != null && g < 0 && (choice.score ?? 0) >= 0.9) return { lufs: g, how: 'sonoridad publicada para esta grabación' };
    return null;
  }
  #gainFrom(loud) {
    if (!loud) return 0;
    const target = this.settings.targetLufs ?? -14;
    const g = loud.rg != null ? loud.rg + (target + 18) : target - loud.lufs;
    return clamp(g, -24, 12);
  }
  async #itemFor(track, choice, result) {
    const loud = this.#loudFor(choice, track, result);
    return { track, choice, url: await api.urlFor(choice), loud, gainDb: this.#gainFrom(loud) };
  }

  // ---------- reproducción ----------
  playContext(tracks, index = 0, meta = {}) {
    this.ctx = { tracks: tracks.slice(), name: meta.name || '', route: meta.route || '' };
    this.#buildOrder(index);
    return this.#start(this.ctx.tracks[this.order[this.pos]]);
  }

  #buildOrder(startIndex) {
    const n = this.ctx.tracks.length;
    this.order = [...Array(n).keys()];
    if (this.shuffle) {
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [this.order[i], this.order[j]] = [this.order[j], this.order[i]]; }
      const k = this.order.indexOf(startIndex);
      if (k > 0) [this.order[0], this.order[k]] = [this.order[k], this.order[0]];
      this.pos = 0;
    } else this.pos = startIndex;
  }

  async #start(track, { auto = false, at = 0, paused = false } = {}) {
    if (!track) return;
    const token = this._token = Symbol();
    this.loading = true;
    this.retries = 0;
    this.nextPrep = null;
    this.current = { track, result: null, choice: null, alternatives: [], item: null, backend: null };
    this.emit('track', this.current); this.emit('queue'); this.emit('state', { playing: false });
    let r;
    try { r = await this.resolve(track); }
    catch (e) { r = { choice: null, alternatives: [], result: { message: 'Error al buscar fuentes: ' + e.message, candidates: [] } }; }
    if (token !== this._token) return;
    this.current = { track: { ...track, ...(r.result.track || {}) }, result: r.result, choice: r.choice, alternatives: r.alternatives.slice(), item: null, backend: null };
    if (!r.choice) {
      this.loading = false;
      this.emit('track', this.current);
      this.toast(`«${track.title}»: ${r.result.message}`, 'warn');
      if (auto && this.skips++ < 8) return this.next({ auto: true });
      this.skips = 0;
      this.#stopAll(); this.emit('state', { playing: false });
      return;
    }
    this.skips = 0;
    await this.#playChoice(r.choice, { at, paused, token });
  }

  #stopAll() { this.engine.stop(); this.yt.stop(); clearInterval(this._ytTimer); }

  async #playChoice(choice, { at = 0, paused = false, token = this._token, fade = 0, prepared = null } = {}) {
    const cur = this.current;
    cur.choice = choice;
    this.loading = true; this.emit('state', { playing: false });
    try {
      if (choice.source === 'youtube') {
        this.engine.stop();
        this.backend = cur.backend = 'youtube';
        this.emit('backend', 'youtube');
        await this.yt.play(choice.ref, at);
        if (paused) this.yt.pause();
        this.#pollYT();
      } else {
        if (this.backend === 'youtube') { this.yt.stop(); clearInterval(this._ytTimer); }
        this.backend = cur.backend = 'web';
        this.emit('backend', 'web');
        const item = cur.item = prepared || await this.#itemFor(cur.track, choice, cur.result);
        if (token !== this._token) return;
        if (fade > 0 || this.engine.preloaded(item.url)) await this.engine.transition(item, fade);
        else await this.engine.play(item, { at });
        if (paused) this.engine.pause();
      }
    } catch (e) {
      if (token !== this._token) return;
      if (e.name === 'NotAllowedError') { // el navegador exige un toque para empezar
        this.loading = false; cur.started = false; this.emit('state', { playing: false }); this.emit('track', cur);
        this.toast('Toca ▶ para empezar a reproducir', 'info'); return;
      }
      return this.#recover(`no se pudo iniciar (${e.message})`);
    }
    if (token !== this._token) return;
    this.loading = false;
    this.nextPrep = null;
    cur.started = true;
    this._restoreAt = 0;
    this.emit('track', cur); this.emit('queue');
    if (!paused) api.addHistory(cur.track).then(() => this.emit('history')).catch(() => {});
    this.#mediaSession();
    this.#persist();
    // Resuelve ya la siguiente canción: cuando llegue su turno, arranca al instante
    clearTimeout(this._preT);
    this._preT = setTimeout(() => { const n = this.#peekNext(); if (n && n.kind !== 'same' && token === this._token) this.resolve(n.track).catch(() => {}); }, 2500);
    // Calidad medida del stream real (cabecera del fichero)
    if (choice.source === 'audius' || choice.source === 'archive') {
      api.probe(choice).then(q => {
        if (token !== this._token || !q) return;
        const merged = { ...choice.quality };
        for (const [k, v] of Object.entries(q)) if (v != null) merged[k] = v;
        choice.quality = merged;
        this.emit('quality', cur);
      }).catch(() => {});
    }
  }

  // Recuperación: reintento → siguiente fuente fiable (YouTube ↔ directa) → siguiente canción
  async #recover(reason) {
    const cur = this.current;
    if (!cur?.choice) return;
    const at = this.backend === 'web' ? this.engine.currentTime : (this.yt.position()?.t || 0);
    if (this.retries === 0 && cur.choice.source !== 'youtube' && cur.choice.source !== 'preview') {
      this.retries++;
      console.warn('Reintentando', reason);
      return this.#playChoice(cur.choice, { at });
    }
    if (cur.choice.source === 'youtube') youtube.forget(cur.track.isrc || cur.track.id);
    const alt = cur.alternatives?.shift();
    if (alt) {
      this.retries = 0;
      this.toast(`${cur.choice.source === 'youtube' ? 'YouTube' : cur.choice.source}: ${reason}. Probando otra fuente…`, 'warn');
      return this.#playChoice(alt, { at: alt.source === cur.choice.source ? at : 0 });
    }
    this.toast(`No se pudo reproducir «${cur.track.title}»: ${reason}`, 'error');
    this.loading = false;
    return this.next({ auto: true });
  }

  #pollYT() {
    clearInterval(this._ytTimer);
    this._ytTimer = setInterval(() => {
      if (this.backend !== 'youtube') return clearInterval(this._ytTimer);
      const p = this.yt.position();
      if (!p) return;
      this.emit('time', { t: p.t, d: p.d || this.current?.track.duration || 0 });
      if (p.d && p.d - p.t < 25) this.#prepareNext();
    }, 250);
  }

  // ---------- transporte ----------
  get playing() { return this.backend === 'youtube' ? this.yt.playing : this.engine.playing; }
  get position() { return this.backend === 'youtube' ? (this.yt.position()?.t || 0) : this.engine.currentTime; }

  toggle() {
    if (!this.current) { if (this.ctx.tracks.length) return this.playContext(this.ctx.tracks, Math.max(0, this.order[this.pos] ?? 0), this.ctx); return; }
    if (!this.current.started) {
      if (this.current.choice) return this.#playChoice(this.current.choice, { at: this._restoreAt || 0 });
      if (!this.loading) return this.#start(this.current.track, { at: this._restoreAt || 0 });
      return;
    }
    if (this.backend === 'youtube') return this.playing ? this.yt.pause() : this.yt.resume();
    if (this.playing) this.engine.pause(); else this.engine.resume()?.catch(e => this.#recover(e.message));
  }

  seek(t) {
    if (this.backend === 'youtube') return this.yt.seek(t);
    this.engine.seek(t);
  }

  setVolume(v) {
    this.engine.setVolume(v); this.yt.setVolume(v);
    this.settings.volume = v;
    clearTimeout(this._volT); this._volT = setTimeout(() => api.saveSettings({ volume: v }), 400);
  }

  #peekNext() {
    if (this.repeat === 'one' && this.current) return { track: this.current.track, kind: 'same' };
    if (this.upNext.length) return { track: this.upNext[0], kind: 'queue' };
    if (this.pos + 1 < this.order.length) return { track: this.ctx.tracks[this.order[this.pos + 1]], kind: 'ctx', pos: this.pos + 1 };
    if (this.repeat === 'all' && this.order.length) return { track: this.ctx.tracks[this.order[0]], kind: 'ctx', pos: 0, wrap: true };
    return null;
  }
  #advance(n) { if (n.kind === 'queue') this.upNext.shift(); else if (n.kind === 'ctx') this.pos = n.pos; }

  async next({ auto = false, fade = 0 } = {}) {
    let n = this.#peekNext();
    if (!auto && n?.kind === 'same') { const save = this.repeat; this.repeat = 'off'; n = this.#peekNext(); this.repeat = save; }
    if (!n) { this.engine.pause(); this.yt.pause(); this.emit('state', { playing: false }); return; }
    this.#advance(n);
    if (n.kind === 'same') return this.#playChoice(this.current.choice, { at: 0 });
    const prep = this.nextPrep;
    // Siguiente ya resuelta (y precargada si es directa): arranque inmediato
    if (prep?.track.id === n.track.id && prep.r?.choice) {
      this._token = Symbol();
      this.current = { track: { ...n.track, ...(prep.r.result.track || {}) }, result: prep.r.result, choice: prep.r.choice, alternatives: prep.r.alternatives, item: null, backend: null };
      this.emit('track', this.current);
      return this.#playChoice(prep.r.choice, { fade: this.backend === 'web' && prep.item ? fade : 0, token: this._token, prepared: prep.item });
    }
    return this.#start(n.track, { auto });
  }

  prev() {
    if (this.position > 3 || this.pos <= 0) { this.seek(0); return; }
    this.pos--;
    return this.#start(this.ctx.tracks[this.order[this.pos]]);
  }

  setShuffle(on) {
    this.shuffle = on;
    const curIdx = this.order[this.pos];
    if (curIdx != null) this.#buildOrder(curIdx);
    this.nextPrep = null;
    this.emit('queue'); this.#persist();
  }
  cycleRepeat() { this.repeat = { off: 'all', all: 'one', one: 'off' }[this.repeat]; this.nextPrep = null; this.emit('queue'); this.#persist(); return this.repeat; }
  addToQueue(tracks) { this.upNext.push(...[].concat(tracks)); this.nextPrep = null; this.emit('queue'); this.#persist(); }
  playNext(t) { this.upNext.unshift(t); this.nextPrep = null; this.emit('queue'); this.#persist(); }
  removeFromQueue(i) { this.upNext.splice(i, 1); this.nextPrep = null; this.emit('queue'); this.#persist(); }
  jumpToContext(orderPos) { this.pos = orderPos; return this.#start(this.ctx.tracks[this.order[orderPos]]); }
  playQueued(i) { const t = this.upNext.splice(i, 1)[0]; if (t) { this.upNext.unshift(t); return this.next(); } }
  upcoming(limit = 50) {
    const rest = [];
    for (let i = this.pos + 1; i < this.order.length && rest.length < limit; i++) rest.push({ track: this.ctx.tracks[this.order[i]], pos: i });
    return { queue: this.upNext, context: rest };
  }

  useCandidate(c) {
    if (!this.current) return;
    this.current.alternatives = (this.current.alternatives || []).filter(a => a.ref !== c.ref);
    const at = c.source === this.current.choice?.source ? this.position : 0;
    return this.#playChoice(c, { at });
  }

  // Prepara la siguiente pista antes de que acabe la actual: resolución siempre, y precarga
  // del audio si la actual y la siguiente son fuentes directas (permite crossfade/sin cortes).
  async #prepareNext() {
    const n = this.#peekNext();
    if (!n || n.kind === 'same') return;
    if (this.nextPrep?.track.id === n.track.id) return;
    const prep = this.nextPrep = { track: n.track, item: null, r: null };
    try {
      const r = await this.resolve(n.track);
      if (this.nextPrep !== prep) return;
      prep.r = { ...r, alternatives: r.alternatives.slice() };
      if (!r.choice || r.choice.source === 'youtube' || this.backend !== 'web') return;
      prep.item = await this.#itemFor({ ...n.track, ...(r.result.track || {}) }, r.choice, r.result);
      if (this.nextPrep === prep) this.engine.preload(prep.item);
    } catch { if (this.nextPrep === prep) this.nextPrep = null; }
  }

  #wire() {
    const e = this.engine;
    e.addEventListener('time', ({ detail: { t, d } }) => {
      if (this.backend !== 'web') return;
      this.emit('time', { t, d });
      if (!d || !isFinite(d) || this.loading) return;
      const remaining = d - t;
      const xf = this.engine.ctx ? Math.min(this.settings.crossfade ?? 0, 12) : 0;
      if (remaining < Math.max(30, xf + 15)) this.#prepareNext();
      const prep = this.nextPrep;
      const ready = prep?.item && prep.track.id === this.#peekNext()?.track.id;
      if (!ready || this._transitioning || !this.engine.ctx) return; // en modo sencillo: al terminar
      if (xf > 0 && remaining <= xf && d > xf * 3) {
        this._transitioning = true;
        this.next({ auto: true, fade: Math.max(0.5, remaining) }).finally(() => { this._transitioning = false; });
      } else if (xf === 0 && remaining < 0.4) {
        this._transitioning = true; // transición sin hueco
        setTimeout(() => this.next({ auto: true }).finally(() => { this._transitioning = false; }), Math.max(0, remaining * 1000 - 25));
      }
    });
    e.addEventListener('ended', () => { if (this.backend === 'web' && !this._transitioning) this.next({ auto: true }); });
    e.addEventListener('state', ({ detail }) => { if (this.backend === 'web') { this.emit('state', detail); this.#persist(); } });
    e.addEventListener('buffering', ({ detail }) => {
      if (this.backend !== 'web') return;
      this.emit('buffering', detail);
      clearTimeout(this._stall);
      if (detail && this.engine.playing) this._stall = setTimeout(() => this.#recover('el stream se ha detenido'), 15_000);
    });
    e.addEventListener('deckerror', ({ detail }) => {
      if (detail.active && this.backend === 'web') this.#recover(detail.message);
      else if (this.nextPrep?.item?.url === detail.deck.item?.url) { this.resolveCache.delete(this.nextPrep.track.id); this.nextPrep = null; }
    });

    const y = this.yt;
    y.addEventListener('state', ({ detail }) => {
      if (this.backend !== 'youtube') return;
      if (detail.playing) this.loading = false;
      this.emit('state', { playing: detail.playing });
      this.emit('buffering', detail.buffering);
      this.#persist();
    });
    y.addEventListener('ended', () => { if (this.backend === 'youtube') this.next({ auto: true }); });
    y.addEventListener('error', ({ detail }) => { if (this.backend === 'youtube') this.#recover(detail.message); });
    y.addEventListener('ad', ({ detail }) => { this.ad = detail; this.emit('ad', detail); });
    y.addEventListener('needstap', () => { if (this.backend === 'youtube') { this.loading = false; this.emit('state', { playing: false }); this.emit('needstap'); } });
  }

  #mediaSession() {
    if (!('mediaSession' in navigator) || !this.current) return;
    const t = this.current.track;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album || '', artwork: t.cover && !t.cover.startsWith('local-cover:') ? [{ src: t.cover, sizes: '1000x1000', type: 'image/jpeg' }] : [] });
    } catch {}
    const h = { play: () => this.toggle(), pause: () => this.toggle(), nexttrack: () => this.next(), previoustrack: () => this.prev(), seekto: d => this.seek(d.seekTime) };
    for (const [k, f] of Object.entries(h)) try { navigator.mediaSession.setActionHandler(k, f); } catch {}
  }

  #persist() {
    clearTimeout(this._persistT);
    this._persistT = setTimeout(() => {
      try {
        localStorage.setItem('sonora.session', JSON.stringify({
          ctx: { ...this.ctx, tracks: this.ctx.tracks.slice(0, 500) }, order: this.order, pos: this.pos, upNext: this.upNext.slice(0, 200),
          shuffle: this.shuffle, repeat: this.repeat, current: this.current?.track || null, at: this.position,
        }));
      } catch {}
    }, 500);
  }

  // Restaura la sesión anterior en pausa (no suena hasta que el usuario pulse ▶)
  #restore() {
    try {
      const s = JSON.parse(localStorage.getItem('sonora.session') || 'null');
      if (!s?.current) return;
      Object.assign(this, { ctx: s.ctx, order: s.order, pos: s.pos, upNext: s.upNext || [], shuffle: !!s.shuffle, repeat: s.repeat || 'off' });
      this._restoreAt = s.at || 0;
      this.current = { track: s.current, result: null, choice: null, alternatives: [], item: null };
      queueMicrotask(() => { this.emit('track', this.current); this.emit('queue'); this.emit('time', { t: this._restoreAt, d: s.current.duration }); });
      this.resolve(s.current).then(r => {
        if (this.current?.track.id !== s.current.id || this.current.started) return;
        Object.assign(this.current, { result: r.result, choice: r.choice, alternatives: r.alternatives });
        this.emit('track', this.current);
        this.emit('time', { t: this._restoreAt, d: s.current.duration });
      }).catch(() => {});
    } catch {}
  }
}
