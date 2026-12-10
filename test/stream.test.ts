import test from 'node:test';
import assert from 'node:assert/strict';
import { StreamStand, readWhole } from '../src/stream.ts';
import type { Snapshot } from '../src/types.ts';

const SCORE = [
  '{"kind":"tempo","id":1,"tick":0,"bpm":120}',
  '{"kind":"tempo","id":2,"tick":8,"bpm":180}',
  '{"kind":"tempo","id":3,"tick":20,"bpm":90}',
  '{"kind":"hit","id":31,"tick":4}',
  '{"kind":"hit","id":32,"tick":12}',
  '{"kind":"hit","id":33,"tick":16}',
  '{"kind":"hit","id":34,"tick":24}',
].join('\n') + '\n';

function split(bytes: Uint8Array, cuts: number[]): Uint8Array[] {
  const out: Uint8Array[] = [];
  let prev = 0;
  for (const c of cuts) {
    out.push(bytes.subarray(prev, c));
    prev = c;
  }
  out.push(bytes.subarray(prev));
  return out;
}

function segmented(score: string, cuts: number[]): Snapshot {
  const bytes = new TextEncoder().encode(score);
  const stand = new StreamStand();
  for (const part of split(bytes, cuts)) stand.pushBytes(part);
  stand.end();
  return stand.snapshot();
}

function assertSameReading(a: Snapshot, b: Snapshot): void {
  assert.equal(a.points.length, b.points.length);
  for (let i = 0; i < a.points.length; i++) {
    assert.deepEqual(a.points[i], b.points[i], `point ${i}`);
  }
  assert.equal(a.hits.length, b.hits.length);
  for (let i = 0; i < a.hits.length; i++) {
    assert.deepEqual(a.hits[i], b.hits[i], `hit ${i}`);
  }
}

test('segmented reads match the whole-score read at every byte offset', () => {
  const whole = readWhole(SCORE);
  const bytes = new TextEncoder().encode(SCORE);
  for (let cut = 0; cut <= bytes.length; cut++) {
    assertSameReading(segmented(SCORE, [cut]), whole);
  }
});

test('an unfinished tempo record never moves a settled beat', () => {
  const bytes = new TextEncoder().encode(SCORE);
  const secondTempoAt = SCORE.indexOf('{"kind":"tempo","id":2');
  assert.ok(secondTempoAt > 0);
  const stand = new StreamStand();
  // Feed everything up to the start of tempo 2's record.
  stand.pushBytes(bytes.subarray(0, secondTempoAt));
  const before = stand.snapshot();
  assert.equal(before.points.length, 1);
  assert.equal(before.points[0].tick, 0);
  // Cut through every byte of tempo 2's record: no point may appear and no
  // already-settled time may move.
  const endOfTempo2 = SCORE.indexOf('\n', secondTempoAt);
  for (let cut = secondTempoAt; cut <= endOfTempo2; cut++) {
    const partial = new StreamStand();
    partial.pushBytes(bytes.subarray(0, cut));
    const snap = partial.snapshot();
    assert.deepEqual(snap.points, before.points, `cut ${cut}`);
    assert.equal(snap.points.length, 1, `cut ${cut}`);
  }
});

test('hit before the first tempo resolves against the initial tempo', () => {
  const s = readWhole('{"kind":"hit","id":5,"tick":2}\n');
  assert.equal(s.hits.length, 1);
  assert.equal(s.hits[0].ms, 1000); // 120 bpm default
});
