// Red: fetch con timeout/reintento, JSONP (para Deezer, que no envía CORS) y cachés.

export class TTLCache {
  constructor(ttlMs = 10 * 60_000, max = 1500) { this.ttl = ttlMs; this.max = max; this.map = new Map(); }
  get(k) { const e = this.map.get(k); if (!e) return undefined; if (Date.now() > e.exp) { this.map.delete(k); return undefined; } return e.v; }
  set(k, v, ttl = this.ttl) { if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value); this.map.set(k, { v, exp: Date.now() + ttl }); return v; }
  // Guarda también la promesa en curso: dos peticiones iguales comparten una sola llamada
  wrap(k, fn, ttl) {
    const hit = this.get(k);
    if (hit !== undefined) return Promise.resolve(hit);
    const p = Promise.resolve().then(fn).then(v => { this.set(k, v, ttl); return v; }, e => { this.map.delete(k); throw e; });
    this.set(k, p, 30_000);
    return p;
  }
}

// Caché persistente en localStorage (resoluciones, ids de YouTube…) para que repetir sea instantáneo
export class PersistentCache {
  constructor(key, max = 3000) { this.key = key; this.max = max; try { this.data = JSON.parse(localStorage.getItem(key) || '{}'); } catch { this.data = {}; } }
  get(k) { const e = this.data[k]; if (!e) return undefined; if (e.exp && Date.now() > e.exp) { delete this.data[k]; return undefined; } return e.v; }
  set(k, v, ttlMs = 30 * 864e5) {
    this.data[k] = { v, exp: Date.now() + ttlMs };
    const keys = Object.keys(this.data);
    if (keys.length > this.max) for (const x of keys.slice(0, keys.length - this.max)) delete this.data[x];
    clearTimeout(this.t); this.t = setTimeout(() => { try { localStorage.setItem(this.key, JSON.stringify(this.data)); } catch {} }, 300);
    return v;
  }
  delete(k) { delete this.data[k]; try { localStorage.setItem(this.key, JSON.stringify(this.data)); } catch {} }
}

export async function fetchJSON(url, { timeout = 10_000, retries = 1 } = {}) {
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
      if (res.status === 404) return null;
      const body = await res.json().catch(() => null);
      if (!res.ok) { const e = new Error(body?.error?.message || `HTTP ${res.status} (${new URL(url).host})`); e.status = res.status; e.body = body; throw e; }
      return body;
    } catch (e) {
      last = e;
      if (e.status && e.status < 500) break; // errores 4xx: no reintentar
      if (i < retries) await new Promise(r => setTimeout(r, 400 * (i + 1)));
    }
  }
  throw last;
}

let jsonpSeq = 0;
export function jsonp(url, { timeout = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const cb = `__jp${Date.now().toString(36)}${jsonpSeq++}`;
    const s = document.createElement('script');
    const done = () => { delete window[cb]; s.remove(); clearTimeout(t); };
    const t = setTimeout(() => { done(); reject(new Error('tiempo de espera agotado')); }, timeout);
    window[cb] = data => { done(); resolve(data); };
    s.onerror = () => { done(); reject(new Error('error de red')); };
    s.src = `${url}${url.includes('?') ? '&' : '?'}output=jsonp&callback=${cb}`;
    document.head.appendChild(s);
  });
}

// Corta una promesa lenta sin cancelarla (útil para no esperar a una fuente lenta)
export const withTimeout = (p, ms, fallback) => Promise.race([p, new Promise(r => setTimeout(() => r(fallback), ms))]);
