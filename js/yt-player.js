// Motor de reproducción YouTube: reproductor oficial IFrame (https://www.youtube.com/iframe_api).
// Interfaz común con el motor de audio: play(id, at), pause(), resume(), seek(s),
// setVolume(v), position() y eventos 'state', 'ended', 'error', 'needstap', 'ad'.
// El reproductor se muestra siempre (mínimo 200×200 px, como piden las normas de YouTube).

const ERRORS = {
  2: 'identificador de vídeo no válido', 5: 'error del reproductor HTML5',
  100: 'vídeo eliminado o privado', 101: 'el propietario no permite reproducirlo fuera de YouTube',
  150: 'el propietario no permite reproducirlo fuera de YouTube', 153: 'falta el origen de la página',
};

export class YouTubePlayer extends EventTarget {
  constructor(hostId) {
    super();
    this.hostId = hostId;
    this.player = null; this.ready = null;
    this.videoId = null; this.playing = false; this.wantPlay = false;
    this.unlocked = false; // en iOS la primera reproducción puede requerir tocar el vídeo
  }

  load() {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const make = () => {
        this.player = new window.YT.Player(this.hostId, {
          width: '100%', height: '100%',
          // Modo de privacidad mejorada oficial: el iframe se carga desde
          // https://www.youtube-nocookie.com/embed/ID (el script de la API sólo existe en youtube.com)
          host: 'https://www.youtube-nocookie.com',
          playerVars: { playsinline: 1, rel: 0, modestbranding: 1, iv_load_policy: 3, origin: location.origin, enablejsapi: 1, widgetid: 1 },
          events: {
            onReady: () => resolve(this.player),
            onStateChange: e => this.#state(e.data),
            onError: e => this.dispatchEvent(new CustomEvent('error', { detail: { code: e.data, message: ERRORS[e.data] || `error ${e.data}` } })),
          },
        });
      };
      if (window.YT?.Player) return make();
      const prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => { prev?.(); make(); };
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { this.ready = null; reject(new Error('no se pudo cargar el reproductor de YouTube')); };
      document.head.appendChild(s);
      setTimeout(() => reject(new Error('el reproductor de YouTube no responde')), 15000);
    });
    return this.ready;
  }

  #state(s) {
    // -1 sin empezar, 0 terminado, 1 reproduciendo, 2 pausa, 3 cargando, 5 en cola
    if (s === 1) { this.playing = true; this.unlocked = true; clearTimeout(this._tapT); this.#watch(false); }
    if (s === 2 || s === 0 || s === -1 || s === 5) this.playing = false;
    this.dispatchEvent(new CustomEvent('state', { detail: { playing: this.playing, buffering: s === 3, raw: s } }));
    if (s === 0) this.dispatchEvent(new Event('ended'));
  }

  async play(videoId, at = 0) {
    const p = await this.load();
    this.videoId = videoId; this.wantPlay = true;
    p.loadVideoById({ videoId, startSeconds: Math.max(0, at || 0) });
    this.#watch(true);
    // Si Safari bloquea el arranque automático, se pide un toque sobre el vídeo.
    // Si lo que pasa es que YouTube está poniendo un anuncio (el tiempo avanza), no se pide nada.
    clearTimeout(this._tapT);
    this._tapT = setTimeout(() => {
      const st = p.getPlayerState?.();
      if (this.wantPlay && !this.ad && st !== 1 && st !== 3) this.dispatchEvent(new Event('needstap'));
    }, 2500);
  }

  // Anuncios: antes de empezar, el reproductor sigue en estado -1/3 pero el tiempo avanza.
  // Sólo se detecta para avisar en pantalla; el anuncio se muestra entero, como manda YouTube.
  #watch(on) {
    clearInterval(this._adT);
    if (!on) { this.#setAd(false); return; }
    this.#setAd(false);
    let last = null;
    this._adT = setInterval(() => {
      const p = this.player; if (!p?.getPlayerState) return;
      const st = p.getPlayerState(), t = p.getCurrentTime?.() || 0;
      if (st === 1) return this.#watch(false);
      if (last !== null && t !== last && st !== 2) this.#setAd(true);
      last = t;
    }, 500);
  }
  #setAd(v) {
    if (this.ad === v) return;
    this.ad = v; this.dispatchEvent(new CustomEvent('ad', { detail: v }));
  }
  pause() { this.wantPlay = false; this.player?.pauseVideo?.(); }
  resume() { this.wantPlay = true; this.player?.playVideo?.(); }
  stop() { this.wantPlay = false; clearTimeout(this._tapT); this.#watch(false); this.player?.stopVideo?.(); this.videoId = null; this.playing = false; }
  seek(t) { this.player?.seekTo?.(Math.max(0, t), true); }
  setVolume(v) { this.player?.setVolume?.(Math.round(v * v * 100)); }
  position() {
    const p = this.player;
    if (!p?.getCurrentTime) return null;
    if (this.ad) return { t: 0, d: p.getDuration() || 0, paused: false };
    return { t: p.getCurrentTime() || 0, d: p.getDuration() || 0, paused: !this.playing };
  }
}
