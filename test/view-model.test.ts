import test from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackClock } from '../src/clock.ts';
import { TempoEngine } from '../src/engine.ts';
import { readWhole } from '../src/stream.ts';
import { buildView, formatMs, lastPointAtOrBefore } from '../ui/view-model.ts';
import { buildFixtureScore, TEMPO_SEGMENTS } from '../fixtures/score.ts';

const score = buildFixtureScore();
const snap = readWhole(score);

function engineFromFixture(): TempoEngine {
  const e = new TempoEngine({ initialBpm: 120 });
  e.apply(TEMPO_SEGMENTS.map((t) => ({ kind: 'tempo', id: t.id, tick: t.tick, bpm: t.bpm })));
  e.end();
  return e;
}

test('formatMs renders HH:MM:SS.mmm consistently', () => {
  assert.equal(formatMs(0), '00:00:00.000');
  assert.equal(formatMs(1500), '00:00:01.500');
  assert.equal(formatMs(24_000), '00:00:24.000');
  assert.equal(formatMs(3_600_000 + 60_000 + 7_000 + 42), '01:01:07.042');
});

test('view pairs cursor beat with cursor real time', () => {
  const clock = new PlaybackClock(engineFromFixture(), 0);
  const v = buildView(snap, clock, 'playing', 0);
  assert.equal(v.cursorBeat, '0');
  assert.equal(v.cursorTime, '00:00:00.000');
  assert.equal(v.positionBadge, '拍 0 @ 00:00:00.000');
  assert.equal(v.tempos.length, 4);
  assert.equal(v.tempos[0].active, true);
  assert.equal(v.tempos[0].timeLabel, '00:00:00.000');
  assert.equal(v.tempos[1].timeLabel, '00:00:06.000');
  assert.equal(v.tempos[3].timeLabel, '00:00:24.000');
});

test('cursor badge tracks the clock and highlights the active tempo', () => {
  const clock = new PlaybackClock(engineFromFixture(), 0);
  clock.seekSong(9_000); // inside the 90 bpm segment, which starts at 6 s
  const v = buildView(snap, clock, 'paused', 0);
  assert.equal(v.tempos[1].active, true);
  assert.equal(v.tempos[0].active, false);
  assert.equal(v.positionBadge, '拍 16.5 @ 00:00:09.000');
});

test('lastPointAtOrBefore handles exact and boundary times', () => {
  const pts = snap.points;
  assert.equal(lastPointAtOrBefore(pts, 0), 0);
  assert.equal(lastPointAtOrBefore(pts, 5_999), 0);
  assert.equal(lastPointAtOrBefore(pts, 6_000), 1);
  assert.equal(lastPointAtOrBefore(pts, 23_999), 2);
  assert.equal(lastPointAtOrBefore(pts, 24_000), 3);
  assert.equal(lastPointAtOrBefore(pts, 1_000_000), 3);
});
