// Motor de audio (Web Audio API).
//
// Dos modos:
//  · Procesado (ordenador, o iPhone con la app en primer plano): grafo Web Audio completo.
//  · Sencillo (por defecto en iPhone): un <audio> sin Web Audio, que sigue sonando con la
//    pantalla bloqueada y se controla desde la pantalla de bloqueo. Sin EQ ni crossfade.
//
//  deck A ─ norm ─ fade ┐
//                        ├─ preamp ─ EQ ×10 ─ limitador ─ analizador ─ volumen ─ salida
//  deck B ─ norm ─ fade ┘
//
// · Los bytes llegan sin transcodificar; el navegador decodifica FLAC/WAV/AAC/MP3.
// · Dos decks permiten precargar la siguiente pista, crossfade y transiciones casi sin hueco.
// · "norm" aplica la normalización por pista (ReplayGain o LUFS medido).
// · El limitador evita el clipping que puede causar la normalización o el EQ.

export const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_PRESETS = {
  'Plano': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Graves+': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Agudos+': [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  'Loudness': [5, 4, 2, 0, -1, -1, 0, 2, 4, 5],
  'Vocal': [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1],
  'Rock': [4, 3, 2, 0, -1, -1, 1, 3, 4, 4],
  'Electrónica': [5, 4, 2, 0, -2, 0, 1, 2, 4, 5],
  'Acústico': [3, 2, 1, 1, 2, 2, 3, 3, 2, 1],
  'Clásica': [3, 2, 1, 0, 0, 0, -1, -1, 1, 2],
  'Hip-hop': [6, 5, 2, 3, -1, -1, 1, 0, 2, 3],
};

const dbToGain = db => Math.pow(10, db / 20);

class Deck {
  constructor(engine, name) {
    this.name = name;
    this.audio = new Audio();
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    this.engine = engine;
    this.item = null; // { track, source, url, ... }
  }
  connect(ctx, dest) {
    this.node = ctx.createMediaElementSource(this.audio);
    this.norm = ctx.createGain();
    this.fade = ctx.createGain();
    this.node.connect(this.norm).connect(this.fade).connect(dest);
  }
  load(item) {
    this.item = item;
    this.audio.src = item.url;
    this.audio.load();
  }
  clear() {
    this.item = null;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
  }
}

export class AudioEngine extends EventTarget {
  constructor() {
    super();
    this.decks = [new Deck(this, 'A'), new Deck(this, 'B')];
    this.active = 0;
    this.ctx = null;
    this.settings = { crossfade: 4, normalize: true, targetLufs: -14, limiter: true, eq: { enabled: false, preamp: 0, bands: EQ_PRESETS['Plano'].slice(), preset: 'Plano' } };
    this.volume = 0.8;
    this.fading = false;
    this.processing = true;
    for (const d of this.decks) this.#wire(d);
  }

  // Sólo puede elegirse antes de la primera reproducción (Web Audio no se puede desconectar)
  setProcessing(on) { if (!this.ctx) this.processing = !!on; }

  get deck() { return this.decks[this.active]; }
  get other() { return this.decks[1 - this.active]; }
  get audio() { return this.deck.audio; }
  get outputSampleRate() { return this.ctx?.sampleRate || null; }

  // El AudioContext sólo puede crearse tras un gesto del usuario.
  ensureContext() {
    if (!this.processing) return;
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const ctx = this.ctx = new AudioContext({ latencyHint: 'playback' });
    this.preamp = ctx.createGain();
    this.eq = EQ_FREQS.map((f, i) => {
      const b = ctx.createBiquadFilter();
      b.type = i === 0 ? 'lowshelf' : i === EQ_FREQS.length - 1 ? 'highshelf' : 'peaking';
      b.frequency.value = f; b.Q.value = 1.41; b.gain.value = 0;
      return b;
    });
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -1; this.limiter.knee.value = 0; this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.002; this.limiter.release.value = 0.12;
    this.bypassLimiter = ctx.createGain();
    this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 2048;
    this.master = ctx.createGain();
    this.mixIn = ctx.createGain();
    for (const d of this.decks) d.connect(ctx, this.mixIn);
    let n = this.mixIn.connect(this.preamp);
    for (const b of this.eq) n = n.connect(b);
    this.eqOut = n;
    this.#routeLimiter();
    this.analyser.connect(this.master).connect(ctx.destination);
    this.applySettings(this.settings);
    this.setVolume(this.volume);
    this.decks[this.active].fade.gain.value = 1;
    this.decks[1 - this.active].fade.gain.value = 0;
  }

  #routeLimiter() {
    try { this.eqOut.disconnect(); this.limiter.disconnect(); } catch {}
    if (this.settings.limiter) this.eqOut.connect(this.limiter).connect(this.analyser);
    else this.eqOut.connect(this.analyser);
  }

  #wire(d) {
    const a = d.audio;
    const isActive = () => this.decks[this.active] === d;
    const emit = (type, detail) => this.dispatchEvent(new CustomEvent(type, { detail }));
    a.addEventListener('timeupdate', () => isActive() && emit('time', { t: a.currentTime, d: a.duration }));
    a.addEventListener('playing', () => isActive() && emit('state', { playing: true }));
    a.addEventListener('pause', () => isActive() && !this.fading && emit('state', { playing: false }));
    a.addEventListener('waiting', () => isActive() && emit('buffering', true));
    a.addEventListener('canplay', () => isActive() && emit('buffering', false));
    a.addEventListener('ended', () => isActive() && emit('ended'));
    a.addEventListener('error', () => {
      if (!d.item) return;
      const code = a.error?.code;
      emit('deckerror', { deck: d, active: isActive(), code, message: ['', 'cancelado', 'red', 'decodificación', 'formato no soportado'][code] || 'desconocido' });
    });
    a.addEventListener('progress', () => {
      if (!isActive() || !a.buffered.length) return;
      emit('buffer', a.buffered.end(a.buffered.length - 1));
    });
  }

  // ---------- transporte ----------
  async play(item, { at = 0 } = {}) {
    this.ensureContext();
    if (!this.ctx) { // modo sencillo
      const d = this.deck;
      this.other.clear();
      d.load(item);
      d.audio.volume = this.volume * this.volume;
      if (at) d.audio.currentTime = at;
      return d.audio.play();
    }
    this.cancelFade();
    const d = this.deck;
    this.other.clear();
    d.load(item);
    this.setTrackGain(d, item.gainDb ?? 0, true);
    d.fade.gain.cancelScheduledValues(this.ctx.currentTime);
    d.fade.gain.value = 1;
    if (at) d.audio.currentTime = at;
    await d.audio.play();
  }

  preload(item) {
    if (this.fading || !this.processing) return;
    const o = this.other;
    if (o.item?.url === item.url) return;
    o.load(item);
    if (this.ctx) this.setTrackGain(o, item.gainDb ?? 0, true);
  }
  preloaded(url) { return this.other.item?.url === url ? this.other : null; }

  // Pasa a la pista precargada. Con fadeSec > 0 hace crossfade de igual potencia.
  async transition(item, fadeSec) {
    this.ensureContext();
    if (!this.ctx) return this.play(item);
    const from = this.deck;
    let to = this.other;
    if (to.item?.url !== item.url) to.load(item);
    this.setTrackGain(to, item.gainDb ?? 0, true);
    const now = this.ctx.currentTime;
    this.active = 1 - this.active;
    if (fadeSec > 0.05 && !from.audio.paused) {
      this.fading = true;
      const N = 64, inC = new Float32Array(N), outC = new Float32Array(N);
      for (let i = 0; i < N; i++) { const x = i / (N - 1); inC[i] = Math.sin(x * Math.PI / 2); outC[i] = Math.cos(x * Math.PI / 2); }
      to.fade.gain.cancelScheduledValues(now); from.fade.gain.cancelScheduledValues(now);
      to.fade.gain.setValueCurveAtTime(inC, now, fadeSec);
      from.fade.gain.setValueCurveAtTime(outC, now, fadeSec);
      this._fadeTimer = setTimeout(() => { this.fading = false; from.clear(); }, fadeSec * 1000 + 100);
    } else {
      to.fade.gain.cancelScheduledValues(now); to.fade.gain.value = 1;
      from.fade.gain.value = 0; from.clear();
    }
    await to.audio.play();
  }

  cancelFade() {
    if (!this.fading || !this.ctx) return;
    clearTimeout(this._fadeTimer);
    this.fading = false;
    const now = this.ctx.currentTime;
    this.other.fade.gain.cancelScheduledValues(now); this.other.fade.gain.value = 0; this.other.clear();
    this.deck.fade.gain.cancelScheduledValues(now); this.deck.fade.gain.value = 1;
  }

  pause() { this.cancelFade(); this.audio.pause(); }
  resume() { this.ensureContext(); if (this.audio.src) return this.audio.play(); }
  stop() { this.cancelFade(); for (const d of this.decks) d.clear(); }
  seek(t) { this.cancelFade(); if (isFinite(t)) this.audio.currentTime = Math.max(0, t); }
  get playing() { return !this.audio.paused; }
  get currentTime() { return this.audio.currentTime || 0; }
  get duration() { return this.audio.duration || 0; }

  // ---------- volumen / procesamiento ----------
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (!this.ctx) for (const d of this.decks) d.audio.volume = this.volume * this.volume; // iOS lo ignora: volumen por botones
    if (this.master) this.master.gain.setTargetAtTime(this.volume * this.volume, this.ctx.currentTime, 0.02); // curva perceptual
  }

  setTrackGain(deck, db, immediate = false) {
    if (!this.ctx) return;
    const g = this.settings.normalize ? dbToGain(db) : 1;
    const p = deck.norm.gain;
    p.cancelScheduledValues(this.ctx.currentTime);
    if (immediate) p.value = g; else p.setTargetAtTime(g, this.ctx.currentTime, 0.6);
  }

  applySettings(s) {
    this.settings = { ...this.settings, ...s, eq: { ...this.settings.eq, ...(s.eq || {}) } };
    if (!this.ctx) return;
    const { eq } = this.settings;
    const t = this.ctx.currentTime;
    // Preamp automático: resta el máximo realce para dejar margen y evitar clipping
    const maxBoost = eq.enabled ? Math.max(0, ...eq.bands) : 0;
    this.preamp.gain.setTargetAtTime(dbToGain((eq.enabled ? eq.preamp : 0) - maxBoost), t, 0.03);
    this.eq.forEach((b, i) => b.gain.setTargetAtTime(eq.enabled ? eq.bands[i] : 0, t, 0.03));
    this.#routeLimiter();
    for (const d of this.decks) if (d.item) this.setTrackGain(d, d.item.gainDb ?? 0);
  }

  // Lectura de picos para el indicador de clipping / visualizador
  meter() {
    if (!this.analyser) return { peak: 0, reduction: 0 };
    const buf = this._buf || (this._buf = new Float32Array(this.analyser.fftSize));
    this.analyser.getFloatTimeDomainData(buf);
    let peak = 0;
    for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > peak) peak = v; }
    return { peak, reduction: this.settings.limiter ? this.limiter.reduction : 0 };
  }

  spectrum(bins = 48) {
    if (!this.analyser) return null;
    const data = this._fft || (this._fft = new Uint8Array(this.analyser.frequencyBinCount));
    this.analyser.getByteFrequencyData(data);
    const out = new Array(bins).fill(0);
    const max = data.length;
    for (let i = 0; i < bins; i++) {
      const a = Math.floor(Math.pow(max, i / bins)), b = Math.max(a + 1, Math.floor(Math.pow(max, (i + 1) / bins)));
      let s = 0; for (let j = a; j < b; j++) s += data[j];
      out[i] = s / (b - a) / 255;
    }
    return out;
  }
}
