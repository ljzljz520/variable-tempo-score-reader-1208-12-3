import test from 'node:test';
import assert from 'node:assert/strict';
import { PlaybackClock } from '../src/clock.ts';
import { TempoEngine } from '../src/engine.ts';

function grid(): TempoEngine {
  const e = new TempoEngine({ initialBpm: 120 });
  e.apply([
    { kind: 'tempo', id: 1, tick: 0, bpm: 120 },
    { kind: 'tempo', id: 2, tick: 12, bpm: 90 },
  ]);
  return e;
}

test('song time advances with the injected clock while playing', () => {
  let t = 0;
  const clock = new PlaybackClock(grid(), 0, { now: () => t, startHwMs: 0 });
  t = 2_000;
  assert.equal(clock.songMs, 2_000);
  assert.equal(clock.tick, 4);
});

test('cursor never advances while paused, at any hardware time', () => {
  const e = grid();
  const clock = new PlaybackClock(e, 0, { startHwMs: 0 });
  clock.pause(10_000);
  const frozen = clock.tick;
  // 0..6000 ms @120, then 4000 ms @90 → 18 beats at 10 s.
  assert.equal(frozen, 18);
  for (const hw of [10_001, 15_000, 60_000, 3_600_000]) {
    assert.equal(clock.tickAt(hw), frozen, `hw ${hw}`);
    assert.equal(clock.songAt(hw), 10_000, `hw ${hw}`);
  }
});

test('repeated pause/resume keeps song time continuous', () => {
  const e = grid();
  const clock = new PlaybackClock(e, 0, { startHwMs: 0 });
  // Play 5 s.
  assert.equal(clock.tickAt(5_000), 10);
  // Pause for 3 s.
  clock.pause(5_000);
  assert.equal(clock.tick, 10);
  assert.equal(clock.tickAt(8_000), 10);
  // Resume.
  clock.resume(8_000);
  assert.equal(clock.tickAt(8_500), 11);
  // Pause again for 2 s, then resume.
  clock.pause(8_500);
  assert.equal(clock.tick, 11);
  clock.resume(10_500);
  assert.equal(clock.tickAt(11_000), 12);
});

test('pause is idempotent and stop freezes the cursor', () => {
  const e = grid();
  const clock = new PlaybackClock(e, 0, { startHwMs: 0 });
  clock.pause(4_000);
  clock.pause(9_000); // no-op
  assert.equal(clock.tick, 8);
  clock.resume(9_000);
  assert.equal(clock.tickAt(9_200), 8.4);
  clock.stop(9_200);
  assert.equal(clock.tickAt(20_000), 8.4);
});
