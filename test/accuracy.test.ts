import test from 'node:test';
import assert from 'node:assert/strict';
import { StreamStand, readWhole } from '../src/stream.ts';
import {
  buildFixtureScore,
  REAL_BEATS,
  CONCURRENT_TICK,
  CONCURRENT_IDS,
  TEMPO_SEGMENTS,
} from '../fixtures/score.ts';
import type { Snapshot } from '../src/types.ts';

const SCORE = buildFixtureScore();
const BYTES = new TextEncoder().encode(SCORE);

function compare(a: Snapshot, b: Snapshot, label: string): void {
  assert.deepEqual(a.points, b.points, `${label}: points`);
  assert.deepEqual(a.hits, b.hits, `${label}: hits`);
}

test('60 real beat landings agree within 1 ms', () => {
  const snap = readWhole(SCORE);
  const stand = new StreamStand();
  stand.pushBytes(BYTES);
  stand.end();
  for (const beat of REAL_BEATS) {
    const actual = stand.engine.timeAtTick(beat.tick);
    const err = Math.abs(actual - beat.ms);
    assert.ok(
      err <= 1,
      `tick ${beat.tick}: expected ${beat.ms} ms, got ${actual}, err ${err}`,
    );
  }
  assert.equal(snap.points.length, TEMPO_SEGMENTS.length);
});

test('tempo points keep declaration order with ascending effect', () => {
  const snap = readWhole(SCORE);
  assert.deepEqual(
    snap.points.map((p) => [p.tick, p.bpm]),
    TEMPO_SEGMENTS.map((t) => [t.tick, t.bpm]),
  );
  for (let i = 1; i < snap.points.length; i++) {
    assert.ok(snap.points[i].tick > snap.points[i - 1].tick);
    assert.ok(snap.points[i].startMs >= snap.points[i - 1].startMs);
  }
});

test('two concurrent events on the same beat both resolve', () => {
  const snap = readWhole(SCORE);
  const pair = snap.hits.filter((h) => h.tick === CONCURRENT_TICK);
  assert.equal(pair.length, 2);
  assert.deepEqual(pair.map((h) => h.id), [...CONCURRENT_IDS]);
  assert.equal(pair[0].ms, pair[1].ms);
});

test('every byte offset: segmented read equals whole-score read', () => {
  const whole = readWhole(SCORE);
  for (let cut = 0; cut <= BYTES.length; cut++) {
    const stand = new StreamStand();
    stand.pushBytes(BYTES.subarray(0, cut));
    stand.pushBytes(BYTES.subarray(cut));
    stand.end();
    compare(stand.snapshot(), whole, `cut ${cut}`);
  }
});

test('even-chunk reads equal whole-score read', () => {
  const whole = readWhole(SCORE);
  for (const size of [1, 2, 3, 5, 7, 13, 17, 31, 64]) {
    const stand = new StreamStand();
    for (let i = 0; i < BYTES.length; i += size) {
      stand.pushBytes(BYTES.subarray(i, i + size));
    }
    stand.end();
    compare(stand.snapshot(), whole, `chunk ${size}`);
  }
});
