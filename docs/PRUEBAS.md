# Pruebas — resultados reales

Fecha: 16-12-2026. Navegador: Chromium (Playwright) emulando un iPhone 13, contra las APIs reales.
Todavía **no se ha probado en un iPhone físico**: eso lo confirmará el primer uso real.

## Pruebas automáticas (`npm test`)

9/9 correctas: ISRC exacto, rechazo de remix/directo/instrumental/cover, «Artista - Título»,
tolerancia de duración, limpieza de títulos, preferencia de canal «Topic»/oficial en YouTube y
rechazo de subidas no oficiales.

## Velocidad: desde que tocas la canción hasta que suena

| Caso | Tiempo | Detalle |
|---|---|---|
| YouTube (búsqueda ya en caché) | **0,9 s** | reproductor oficial precargado al abrir la app |
| Tu archivo FLAC 24 bit / 96 kHz | **0,5 s** | no consulta ninguna fuente remota |
| Audius, primera vez | 1,5–2,0 s | buscar 0,5 s + descarga 1,1 s (3 redirecciones: API → nodo → almacenamiento) |
| Audius, repetida | 1,5 s | búsqueda 0 ms (caché); el resto es la descarga |
| Vista previa 30 s | 1,3 s | |
| YouTube roto → siguiente canción | 1,1–1,5 s | |
| YouTube roto → vista previa | 0,6 s | |
| Importar 4 archivos (63 MB) | 0,1 s | etiquetas, portada y calidad leídas del archivo |

**YouTube real (17-12-2026, con la clave incluida en la web publicada):** encontrar el vídeo tarda
~0,7 s (búsqueda 0,55 s + detalles 0,2 s, en paralelo con Audius y Archive). Sin anuncio, suena en
~1,7 s. **Con anuncio, tarda lo que dure el anuncio** (medido: dos anuncios de ~6 s → 14–15 s). Los
anuncios los pone YouTube y no se pueden quitar ni saltar desde la app sin incumplir sus normas; la
app los detecta, lo indica («Anuncio de YouTube») y deja el vídeo visible para tocar «Saltar».

La búsqueda de la API no devuelve los audios «Topic» de las discográficas: suele elegir vídeos con
letra de la grabación original (misma duración) y descarta directos, covers y versiones distintas.

Mejoras aplicadas: el reproductor de YouTube se carga al abrir la app, se abre conexión por
adelantado con todos los servidores de audio (`preconnect`), los resultados se guardan en el
iPhone, la siguiente canción se busca mientras suena la actual y los archivos propios no esperan
a ninguna fuente remota.

## Funciones comprobadas

* Búsqueda, inicio con listas de éxitos, artista, álbum.
* Reproducir, pausa, avance, siguiente, cola, favoritos, historial; tras recargar se conservan
  favoritos y la sesión (queda en pausa).
* Letras de LRCLIB (incluida la marca de instrumental).
* Archivos propios: FLAC 24/96, WAV, MP3 320 y AAC; calidad **medida** del archivo; un tema del
  catálogo se empareja con tu archivo por ISRC idéntico.
* Audius: calidad medida MP3 320 kbps.
* YouTube: el reproductor oficial suena y se coloca sobre la portada en el reproductor a pantalla
  completa.
* Recuperación: vídeo inválido → siguiente alternativa (vista previa) → siguiente canción.

## Fallos y limitaciones encontradas (tal cual)

* **YouTube no aparecía en la primera ejecución de la prueba.** Causa: la prueba escribía la clave
  en el almacenamiento y la app la sobrescribía al recargar. Era un fallo del script de prueba,
  no de la app; corregido guardando la clave desde la propia app.
* **Búsqueda real en YouTube sin probar** (falta clave real, ver arriba).
* **Bloqueo de pantalla en iPhone** sin probar: un emulador no lo reproduce. Esperado: archivos
  propios, Audius y Archive siguen sonando (modo simple); YouTube puede pausarse (limitación de iOS).
* Un bitrate de MP3 VBR leído de la cabecera daba 8 kbps (falso): ahora se muestra sin cifra.
* Internet Archive y Audius devolvían copias no autorizadas de discos comerciales: se limitaron a
  colecciones curadas y cuentas verificadas.
* **Odesli / song.link** (para obtener el vídeo de YouTube sin gastar cuota de búsqueda): probado
  el 16-12-2026, responde `401 PUBLIC_API_ACCESS_DEPRECATED`. Ya no es una opción.
* **YouTube en modo nocookie** (17-12-2026): el iframe se carga desde
  `https://www.youtube-nocookie.com/embed/`. El script `https://www.youtube-nocookie.com/iframe_api`
  **no existe (404)**, así que la API se carga desde youtube.com con `host` = nocookie. Reproducción
  (0,5–0,8 s), pausa, seek, fin y error funcionan igual (un ID inválido da el código 150 en vez de 2).
  **Los anuncios siguen apareciendo** en modo nocookie (medido: 2 anuncios antes de Queen).

## Anuncios de YouTube: ¿se pueden omitir? (17-12-2026)

iPhone 13 emulado (Chromium), web publicada, vídeos `fJ9rUzIMcZQ` y `kJQP7kiw5Fk`.

Desde la propia app (API oficial del reproductor, durante el anuncio):

| Técnica | Resultado |
|---|---|
| Sin hacer nada | anuncio, la canción empieza a los 14–15 s |
| `mute()` | funciona: el anuncio suena en silencio (no lo acorta) |
| `seekTo(30)` | no salta el anuncio; el avance se aplica después |
| Recargar el vídeo | otro anuncio: 18 s |
| `seekTo(final)` | 7 s, pero la canción empieza en su final: inútil |
| `seekTo(final)` + volver a 0 | 1 de 5 intentos arrancó (17 s); 3 se quedaron atascados: descartado |

Bloqueador en todo el navegador (@ghostery/adblocker con listas EasyList + uBlock Origin):

| Escenario | Peticiones bloqueadas | ¿Anuncio? | Tiempo hasta la canción |
|---|---|---|---|
| A. Sin bloqueador | 0 | 1 de 2 vídeos | 1,5 s / 14 s |
| B. Sólo direcciones (como un bloqueador básico de Safari) | 7–14 | **sí** (2 de 2) | 8–14,5 s |
| C. Completo (filtros + scripts de uBO) | 14 | **sí** (2 de 2) | 8–14 s |

Conclusión: ni la app ni un bloqueador con estas listas consiguieron que no apareciera el anuncio.
Una página web no puede actuar dentro del reproductor de YouTube (otro dominio). Lo único que
funciona desde la app es silenciarlo y taparlo. No se ha probado ningún bloqueador real del iPhone.
