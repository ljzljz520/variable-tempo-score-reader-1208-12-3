import test from 'node:test';
import assert from 'node:assert/strict';
import { StreamStand } from '../src/stream.ts';

/**
 * Build a 1.2M-event score: tempo declarations every 16 ticks plus hits.
 * The stream is fed in realistic 64 KiB chunks so the benchmark measures
 * tokenize + engine work, not one giant allocation.
 */
function buildLargeScore(eventCount: number): Uint8Array {
  const parts: string[] = [];
  let tick = 0;
  let bpmIndex = 0;
  const bpms = [120, 150, 90, 180, 60, 100];
  for (let i = 0; i < eventCount; i++) {
    tick += 1 + (i % 4);
    if (i % 16 === 0) {
      parts.push(
        `{"kind":"tempo","id":${i},"tick":${tick},"bpm":${bpms[bpmIndex++ % bpms.length]}}`,
      );
    } else {
      parts.push(`{"kind":"hit","id":${i},"tick":${tick}}`);
    }
  }
  return new TextEncoder().encode(parts.join('\n') + '\n');
}

test('1.2M events stream in under 10 s on one core', () => {
  const bytes = buildLargeScore(1_200_000);
  const chunk = 64 * 1024;
  const stand = new StreamStand({ initialBpm: 120 });
  const t0 = performance.now();
  for (let i = 0; i < bytes.length; i += chunk) {
    stand.pushBytes(bytes.subarray(i, i + chunk));
  }
  stand.end();
  const elapsed = performance.now() - t0;
  const snap = stand.snapshot();
  const expectedTempos = Math.ceil(1_200_000 / 16);
  assert.equal(snap.tempoCount, expectedTempos);
  assert.equal(snap.hitCount, 1_200_000 - expectedTempos);
  assert.ok(
    elapsed < 10_000,
    `streamed 1.2M events in ${elapsed.toFixed(1)} ms (limit 10000 ms)`,
  );
  // Sanity: the grid stays monotonic after all that input.
  for (let i = 1; i < snap.points.length; i++) {
    assert.ok(snap.points[i].tick > snap.points[i - 1].tick);
  }
});
