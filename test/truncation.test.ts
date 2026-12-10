import test from 'node:test';
import assert from 'node:assert/strict';
import { StreamStand, readWhole } from '../src/stream.ts';

/** Cut the stream right in the middle of a specific record's bytes. */
function cutInside(score: string, needle: string, offset: number): SnapshotPair {
  const at = score.indexOf(needle);
  assert.ok(at >= 0, `needle ${needle} present`);
  const cut = at + offset;
  const bytes = new TextEncoder().encode(score);
  const partial = new StreamStand();
  partial.pushBytes(bytes.subarray(0, cut));
  return { cut, partial };
}

interface SnapshotPair {
  cut: number;
  partial: StreamStand;
}

test('cut inside a tempo declaration leaves settled ticks untouched', () => {
  const base = '{"kind":"tempo","id":1,"tick":0,"bpm":120}\n{"kind":"hit","id":1,"tick":5}\n';
  const full = '{"kind":"tempo","id":2,"tick":10,"bpm":200}\n';
  const score = base + full;
  const whole = readWhole(score);
  // Every cut through the second tempo record: the first tempo and the hit
  // must already be final and identical to the whole-score reading.
  for (let off = 0; off < full.length; off++) {
    const { cut, partial } = cutInside(score, full, off);
    const snap = partial.snapshot();
    assert.deepEqual(snap.points, [whole.points[0]], `cut ${cut}`);
    assert.equal(snap.points[0].startMs, 0, `cut ${cut}`);
  }
  const e1 = new StreamStand();
  e1.pushBytes(new TextEncoder().encode(base));
  e1.end();
  assert.deepEqual(e1.snapshot().points, [whole.points[0]]);
});

test('cut inside cumulative tick does not start a new segment', () => {
  const score =
    '{"kind":"tempo","id":1,"tick":0,"bpm":120}\n' +
    '{"kind":"tempo","id":2,"tick":10,"bpm":200}\n' +
    '{"kind":"hit","id":7,"tick":14}\n';
  const needle = '{"kind":"tempo","id":2';
  for (let off = 0; off < needle.length + 21; off++) {
    const at = score.indexOf(needle) + off;
    const partial = new StreamStand();
    partial.pushBytes(new TextEncoder().encode(score).subarray(0, at));
    const snap = partial.snapshot();
    assert.equal(snap.points.length, 1, `off ${off}`);
  }
});

test('cut inside a same-beat event id never drops the concurrent event', () => {
  const score =
    '{"kind":"tempo","id":1,"tick":0,"bpm":120}\n' +
    '{"kind":"hit","id":41,"tick":3}\n' +
    '{"kind":"hit","id":42,"tick":3}\n';
  const whole = readWhole(score);
  const needle = '{"kind":"hit","id":42';
  const hit2Start = score.indexOf(needle);
  const hit2End = hit2Start + needle.length + ',"tick":3}'.length;
  // Before the second record starts, hit 41 is complete but not yet final
  // (the grid has only reached tick 0), so nothing is exposed yet.
  const before = new StreamStand();
  before.pushBytes(new TextEncoder().encode(score).subarray(0, hit2Start));
  assert.deepEqual(before.snapshot().hits, []);
  assert.equal(before.snapshot().hitCount, 1);
  // Through the second record: nothing may appear before a newline, and once
  // the whole record lands the reading matches the whole-score one exactly.
  for (let at = hit2Start + 1; at < hit2End; at++) {
    const partial = new StreamStand();
    partial.pushBytes(new TextEncoder().encode(score).subarray(0, at));
    assert.deepEqual(partial.snapshot().hits, [], `cut ${at}`);
  }
  const complete = new StreamStand();
  complete.pushBytes(new TextEncoder().encode(score).subarray(0, score.length));
  assert.deepEqual(complete.snapshot().hits, []); // still not finalized
  complete.end();
  assert.deepEqual(complete.snapshot().hits, whole.hits);
  const resumed = new StreamStand();
  const bytes = new TextEncoder().encode(score);
  const cut = score.indexOf(needle) + 9;
  resumed.pushBytes(bytes.subarray(0, cut));
  resumed.pushBytes(bytes.subarray(cut));
  resumed.end();
  assert.deepEqual(resumed.snapshot().hits, whole.hits);
});

test('equal-tick tempo declarations are ordered by arrival', () => {
  const snap = readWhole(
    '{"kind":"tempo","id":1,"tick":0,"bpm":120}\n' +
      '{"kind":"tempo","id":2,"tick":8,"bpm":100}\n' +
      '{"kind":"tempo","id":3,"tick":8,"bpm":140}\n' +
      '{"kind":"hit","id":9,"tick":12}\n',
  );
  assert.deepEqual(snap.points.map((p) => p.id), [1, 2, 3]);
  assert.equal(snap.points[1].startMs, snap.points[2].startMs);
  // The last same-tick declaration governs the following segment.
  assert.equal(snap.hits[0].ms, 4000 + (4 * 60_000) / 140);
});

test('invalid UTF-8 is rejected rather than silently skipped', () => {
  const stand = new StreamStand();
  assert.throws(() => stand.pushBytes(new Uint8Array([0xff, 0xfe])));
});
