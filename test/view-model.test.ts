import test from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackClock } from '../src/clock.ts';
import { TempoEngine } from '../src/engine.ts';
import { readWhole } from '../src/stream.ts';
import { buildView, formatMs, lastPointAtOrBefore, type ClockLike } from '../ui/view-model.ts';
import { buildFixtureScore, TEMPO_SEGMENTS } from '../fixtures/score.ts';
import { readWhole as readRehearsal } from '../src/stream.ts';
import {
  buildSignedScore,
  BEAT_BOARD,
  REHEARSAL_FPS,
} from '../fixtures/rehearsal.ts';

const score = buildFixtureScore();
const snap = readWhole(score);

function engineFromFixture(): TempoEngine {
  const e = new TempoEngine({ initialBpm: 120 });
  e.apply(TEMPO_SEGMENTS.map((t) => ({ kind: 'tempo', id: t.id, tick: t.tick, bpm: t.bpm })));
  e.end();
  return e;
}

function frozenEngineClock(engine: TempoEngine, songMs = 0): PlaybackClock {
  // A fixed hardware time keeps these view assertions deterministic.
  return new PlaybackClock(engine, songMs, { now: () => 0, startHwMs: 0 });
}

test('formatMs renders HH:MM:SS.mmm consistently', () => {
  assert.equal(formatMs(0), '00:00:00.000');
  assert.equal(formatMs(1500), '00:00:01.500');
  assert.equal(formatMs(24_000), '00:00:24.000');
  assert.equal(formatMs(3_600_000 + 60_000 + 7_000 + 42), '01:01:07.042');
});

test('view pairs cursor beat with cursor real time', () => {
  const clock = frozenEngineClock(engineFromFixture(), 0);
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
  const clock = frozenEngineClock(engineFromFixture(), 0);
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

const rehearsalSnap = readRehearsal(buildSignedScore(), { framesPerSecond: REHEARSAL_FPS });

function rehearsalClock(songMs: number): ClockLike {
  return { songMs, tick: 0 };
}

test('projection view shows the card actually on screen at each landing', () => {
  for (const moment of BEAT_BOARD) {
    const v = buildView(rehearsalSnap, rehearsalClock(moment.ms), 'playing', 0);
    assert.ok(v.active, `hit ${moment.hitId} visible`);
    assert.equal(v.active!.encoreNumber, moment.encoreNumber);
    assert.equal(v.active!.frameLabel, `F${moment.frame}`);
    assert.equal(v.active!.text, '返场 · 同一句歌词');
    assert.equal(v.active!.active, true);
  }
});

test('projection view reports the next card and frames remaining', () => {
  const moments = BEAT_BOARD.slice().sort((a, b) => a.ms - b.ms);
  const first = moments[0];
  const probeMs = Math.max(0, first.ms - 1);
  const v = buildView(rehearsalSnap, rehearsalClock(probeMs), 'playing', 0);
  assert.equal(v.active, null);
  assert.ok(v.next);
  assert.equal(v.next!.frameLabel, `F${first.frame}`);
  const cursorFrame = Math.floor((probeMs * REHEARSAL_FPS) / 1000);
  assert.equal(v.cursorFrameNumber, cursorFrame);
  assert.equal(v.nextInFrames, first.frame - cursorFrame);
  assert.ok(v.nextInFrames! >= 0);
});

test('lyric and handoff rows keep repeated text distinct by (encore, line)', () => {
  const v = buildView(rehearsalSnap, rehearsalClock(0), 'playing', 0);
  assert.equal(v.lyrics.length, 40);
  assert.equal(new Set(v.lyrics.map((r) => r.key)).size, 40);
  assert.equal(new Set(v.lyrics.map((r) => r.text)).size, 1);
  assert.deepEqual(
    v.handoff.map((e) => e.number),
    [1, 2, 3],
  );
  for (const e of v.handoff) {
    assert.equal(e.ready, true);
    assert.equal(e.cards.length, e.cardCount);
    for (const c of e.cards) assert.match(c.frameLabel, /^F\d+$/);
  }
});

test('pending cards surface in the view when the tempo is missing', () => {
  // Same show with the last tempo absent and the stream left open: cards past
  // the last tempo tick must be visible as awaiting-tempo, not dropped.
  const partial = buildSignedScore()
    .split('\n')
    .filter((l) => l.length === 0 || !l.includes('"bpm":60'))
    .join('\n');
  const e = new TempoEngine({ framesPerSecond: REHEARSAL_FPS });
  e.apply(
    partial
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l)),
  );
  const snapPartial = e.snapshot(0);
  const v = buildView(snapPartial, rehearsalClock(0), 'paused', 0);
  assert.ok(v.pendingCount > 0);
  assert.equal(v.pending.length, v.pendingCount);
  assert.ok(v.pending.every((p) => p.state === 'awaiting-tempo'));
  const blocked = v.handoff.filter((h) => !h.ready);
  assert.ok(blocked.length >= 1);
  for (const b of blocked) {
    assert.ok(b.cards.some((c) => c.state === 'awaiting-tempo' && c.frameLabel === '—'));
  }
});

