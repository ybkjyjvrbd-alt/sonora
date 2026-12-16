import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreMatch, versionFlags, cleanTitle, MATCH_THRESHOLD } from '../public/js/match.js';
import { scoreVideo } from '../public/js/sources/youtube.js';

const want = { title: 'One More Time', artist: 'Daft Punk', duration: 320, isrc: 'GBDUW0000053' };

test('ISRC idéntico = coincidencia total', () => {
  assert.equal(scoreMatch(want, { title: 'x', artist: 'y', isrc: 'GBDUW0000053' }).score, 1);
});
test('rechaza remixes, directos, instrumentales y versiones aceleradas', () => {
  for (const t of ['One More Time (Sury Have Dubz Remix)', 'One More Time (Live)', 'One More Time (Instrumental)', 'One More Time (Sped Up)', 'One More Time - Karaoke Version'])
    assert.equal(scoreMatch(want, { title: t, artist: 'Daft Punk', duration: 320 }).reject, true, t);
});
test('acepta la versión pedida cuando se pide en directo', () => {
  const w = { title: 'Loser (Live at Cornell)', artist: 'Grateful Dead', duration: 480 };
  assert.ok(scoreMatch(w, { title: 'Loser (live)', artist: 'Grateful Dead', duration: 482 }).score >= MATCH_THRESHOLD);
});
test('subida "Artista - Título" en fuentes abiertas', () => {
  assert.ok(scoreMatch(want, { title: 'Daft Punk - One More Time', artist: 'algún usuario', duration: 321 }).score >= MATCH_THRESHOLD);
});
test('duración muy distinta = otra grabación', () => {
  assert.equal(scoreMatch(want, { title: 'One More Time', artist: 'Daft Punk', duration: 235 }).reject, true);
});
test('remaster y feat no cambian la grabación', () => {
  assert.equal(cleanTitle('Something (Remastered 2009)'), 'Something');
  assert.equal(cleanTitle('Song (feat. X)'), 'Song');
  assert.deepEqual(versionFlags('Song - 2011 Remaster'), []);
});

const bb = { title: 'Tití Me Preguntó', artist: 'Bad Bunny', duration: 243 };
test('YouTube: canal Topic oficial gana', () => {
  const topic = scoreVideo(bb, { title: 'Tití Me Preguntó', channel: 'Bad Bunny - Topic', duration: 244 });
  const vevo = scoreVideo(bb, { title: 'Bad Bunny - Tití Me Preguntó (Video Oficial)', channel: 'Bad Bunny', duration: 275 });
  assert.ok(topic.score >= MATCH_THRESHOLD, JSON.stringify(topic));
  assert.ok(vevo.score >= MATCH_THRESHOLD, JSON.stringify(vevo));
  assert.ok(topic.score > vevo.score);
});
test('YouTube: rechaza covers, remixes, letras aceleradas y canales ajenos con otra duración', () => {
  assert.equal(scoreVideo(bb, { title: 'Bad Bunny - Tití Me Preguntó (Cover)', channel: 'Fan', duration: 243 }).reject, true);
  assert.equal(scoreVideo(bb, { title: 'Tití Me Preguntó (Remix)', channel: 'DJ X', duration: 243 }).reject, true);
  assert.equal(scoreVideo(bb, { title: 'Tití Me Preguntó (sped up)', channel: 'lyrics', duration: 200 }).reject, true);
  assert.equal(scoreVideo(bb, { title: 'Bad Bunny - Tití Me Preguntó', channel: 'Random Uploads', duration: 300 }).reject, true);
});
test('YouTube: VEVO y nombres pegados', () => {
  const w = { title: 'Blinding Lights', artist: 'The Weeknd', duration: 200 };
  assert.ok(scoreVideo(w, { title: 'The Weeknd - Blinding Lights (Official Video)', channel: 'TheWeekndVEVO', duration: 263 }).score >= MATCH_THRESHOLD);
});
