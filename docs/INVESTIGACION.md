# Sonora — Investigación, comparativa y arquitectura

Fecha: 16-12-2026. Todas las APIs marcadas como "probada" se consultaron de verdad desde el
entorno de desarrollo (no son suposiciones). Resultados detallados en [PRUEBAS.md](PRUEBAS.md).

Objetivo: una web que se abre en Safari del iPhone, se guarda en la pantalla de inicio y funciona
como una app, **gratis, sin servidor** (alojada en GitHub Pages) y privada.

## 1. Análisis de fuentes musicales

No existe una fuente gratuita, legal y sin cuenta con el catálogo completo de Spotify en
calidad alta. Los proyectos que lo prometen descargan el audio de YouTube, usan clientes no
oficiales de Spotify o descifran streams con DRM. Todo eso queda fuera.

### Metadatos (la referencia)

| Fuente | Clave | ISRC | Portadas | Notas | Estado |
|---|---|---|---|---|---|
| **Deezer API pública** | No | Sí (en `/track/{id}`) | 1000×1000 | Búsqueda, artistas, álbumes, charts y `gain` (= loudness integrado en LUFS, comprobado con ffmpeg). No envía cabeceras CORS: se usa su modo JSONP oficial (`output=jsonp`) | **probada** |
| **LRCLIB** | No | — | — | Letras sincronizadas (LRC), CORS abierto | **probada** |
| Spotify Web API | Sí, y exige Premium al dueño de la app | Sí | 640×640 | No necesaria: el ISRC de Deezer es el mismo | descartada |
| MusicBrainz | No (1 req/s) | Sí | Variable | Demasiado lenta para búsqueda instantánea | no usada |

### Audio

| Fuente | Catálogo | Calidad real | Uso desde el navegador | Restricciones | Estado |
|---|---|---|---|---|---|
| **YouTube (IFrame Player API oficial)** | Prácticamente todo lo comercial | La decide YouTube (no se anuncia ninguna cifra) | Reproductor oficial incrustado, visible | Búsqueda con YouTube Data API v3: clave gratuita, 10 000 unidades/día ≈ 100 canciones nuevas/día (las repetidas salen de caché). Sin EQ, crossfade ni normalización (el audio no pasa por nuestra app). En iPhone puede pausarse al bloquear la pantalla | **probada** (reproducción, errores y salto) |
| **Tus archivos** (FLAC/WAV/ALAC/AAC/MP3) | El tuyo | Original, medida del archivo (hasta 24 bit/96 kHz probado) | Se copian sin modificar al almacenamiento del navegador (IndexedDB) | Ocupa espacio en el iPhone | **probada** |
| **Audius** | Independiente, DJs; sólo cuentas **verificadas** | MP3 320 kbps / 48 kHz (medido) | API abierta, CORS abierto | Se excluyen pistas con acceso restringido | **probada** |
| **Internet Archive** | Sólo Live Music Archive (`etree`) y `netlabels` | FLAC o MP3 según el ítem | API abierta, CORS abierto | Se excluyen otras colecciones porque contienen subidas no autorizadas (se encontraron copias falsas de discos comerciales). Los ítems `etree` son conciertos: se marcan como «en directo» | **probada** |
| Deezer, vista previa | Comercial | MP3, **30 s** | Directo | Sólo un fragmento; siempre marcado como «30 s» | **probada**, último recurso |
| Spotify Web Playback SDK | Comercial | — | — | No funciona en iPhone Safari, exige Premium y DRM | descartada |
| Apple MusicKit JS | Comercial | — | — | 99 $/año de cuenta de desarrollador + suscripción | descartada |
| Tidal / Qobuz | Hi-res | — | Sin API pública de reproducción | — | no viable |
| Descargar el audio de YouTube | — | — | Viola los términos de servicio | — | **descartada** |

### Conclusión de fuentes

1. **Catálogo comercial: YouTube** con su reproductor oficial. Es la única opción gratuita y legal
   que suena entera en un iPhone.
2. **Mejor calidad real: tus archivos**, luego Audius e Internet Archive. Si una de ellas tiene la
   canción correcta, tiene prioridad sobre YouTube porque pasa por el motor propio (EQ, crossfade,
   normalización).
3. Si nada encaja, la vista previa de 30 s, avisando.

## 2. Repositorios analizados

| Repo | Licencia | Cómo obtiene el audio | ¿Reutilizable? |
|---|---|---|---|
| Parachord/parachord | MIT | *Resolvers* por fuente con prioridad y puntuación | Ideas: modelo *resolver* y calidad «medida» frente a «declarada». No se copia código |
| Lelonio/Square | GPL-3.0 | Clientes no oficiales de Spotify y YouTube Music | No: incumple términos; GPL obligaría a relicenciar |
| zanniernils-sketch/Spotyfast | Sin licencia | Descarga de audio de YouTube + Audius | No: sin licencia y con un método descartado. Sí la idea: app simple, bonita, Audius como fuente libre |

## 3. Arquitectura (sin servidor)

```
GitHub Pages (archivos estáticos)          Servicios llamados desde el propio iPhone
┌─────────────────────────────────┐        ┌─────────────────────────────────────────┐
│ index.html + js/ + css/ (PWA)   │        │ Deezer (JSONP)  → catálogo, ISRC, gain  │
│ service worker: abre sin red    │ ─────▶ │ LRCLIB          → letras                │
└─────────────────────────────────┘        │ YouTube Data API → búsqueda (tu clave)  │
                                           │ YouTube IFrame   → reproducción          │
iPhone (todo ocurre aquí)                   │ Audius / Archive → audio directo         │
┌─────────────────────────────────────────┐ └─────────────────────────────────────────┘
│ resolver: tus archivos ▸ Audius ▸ Archive ▸ YouTube ▸ vista previa                 │
│   correspondencia por ISRC y metadatos; rechaza directo/remix/instrumental/cover    │
│ motor: modo simple (<audio>, sigue sonando con pantalla bloqueada) o                │
│        modo procesado (Web Audio: 2 decks, crossfade, EQ 10 bandas, limitador)      │
│ datos: localStorage (favoritos, listas, historial, ajustes) + IndexedDB (archivos)  │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

* La clave de YouTube sólo se guarda en el iPhone; las copias de seguridad la excluyen.
* Las búsquedas resueltas se guardan 7 días (YouTube 30 días): repetir una canción no gasta cuota
  y empieza antes.
* La siguiente canción de la cola se resuelve mientras suena la actual.

## 4. Limitaciones reales

* YouTube: sin EQ, crossfade ni normalización; el reproductor debe verse (se coloca sobre la
  portada); iOS puede pausarlo con la pantalla bloqueada; ~100 canciones nuevas al día con la
  cuota gratuita.
* iPhone: el modo procesado (Web Audio) se detiene al bloquear la pantalla, por eso el modo simple
  es el predeterminado. En modo simple iOS ignora el volumen de la app (se usan los botones).
* Hi-res: el navegador mezcla a la frecuencia de salida del dispositivo (normalmente 48 kHz). La
  app muestra la del archivo y no promete nada más.
* Audius e Internet Archive no tienen la mayoría del catálogo comercial.
