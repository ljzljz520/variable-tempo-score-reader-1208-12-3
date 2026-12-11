import test from 'node:test';
import assert from 'node:assert/strict';
import { readWhole } from '../src/stream.ts';
import {
  composeProjectionFrame,
  createPixelBuffer,
  type PreviewPixelBuffer,
} from '../ui/projection-renderer.ts';
import { buildSignedScore, REHEARSAL_FPS } from '../fixtures/rehearsal.ts';

/**
 * Four simultaneous 720p preview windows.
 *
 * Target: 4 × 720p, 20 flips per second, display P95 latency ≤ 42 ms.
 *
 * The benchmark models a conservative full-frame repaint per window: each flip
 * fills all 921,600 pixels of every reused 720p buffer and runs the production
 * projection fast path (which card is on screen, which frame it triggered on).
 * The live overlay only repaints a 32-row subtitle band, so this is a strictly
 * harsher stand-in for the real flip cost.
 *
 * The production target allows four cores (one preview per core); we run all
 * four windows on a single core here, which is the stricter case.
 */

const WINDOWS = 4;
const WIDTH = 1280;
const HEIGHT = 720;
const FLIPS_PER_SEC = 20;
const BUDGET_MS = 42;
const WARMUP = 200;

const SCORE = buildSignedScore();
const snap = readWhole(SCORE, { framesPerSecond: REHEARSAL_FPS });
const lyrics = snap.lyrics;
assert.ok(lyrics.length === 40, 'fixture projects 40 cards');

/** A shared show clock advanced one display frame per flip. */
function runFlips(frames: number, buffers: PreviewPixelBuffer[]): number[] {
  const latencies: number[] = [];
  const msPerFlip = 1000 / FLIPS_PER_SEC;
  for (let f = 0; f < frames; f++) {
    const songMs = f * msPerFlip;
    const t0 = performance.now();
    for (let w = 0; w < WINDOWS; w++) {
      composeProjectionFrame(lyrics, songMs, REHEARSAL_FPS, f, buffers[w], true);
    }
    latencies.push(performance.now() - t0);
  }
  return latencies;
}

function p95(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.ceil(sorted.length * 0.95) - 1;
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))];
}

test('4×720p previews at 20 fps keep display P95 under 42 ms', () => {
  const buffers = Array.from({ length: WINDOWS }, () => createPixelBuffer(WIDTH, HEIGHT));
  // Warm up the JIT and settle the lyric binary search before measuring.
  runFlips(WARMUP, buffers);

  // Measure across the whole 40-card encore program at 20 flips/s.
  const programMs = lyrics[lyrics.length - 1].ms + 2_000;
  const frames = Math.ceil((programMs / 1000) * FLIPS_PER_SEC);
  const latencies = runFlips(frames, buffers);

  const p = p95(latencies);
  const max = Math.max(...latencies);
  assert.ok(
    p <= BUDGET_MS,
    `P95 ${p.toFixed(2)} ms over ${WINDOWS}×${WIDTH}x${HEIGHT} @ ${FLIPS_PER_SEC} fps ` +
      `(budget ${BUDGET_MS} ms, max ${max.toFixed(2)} ms)`,
  );
});

test('each window shows the correct card at every flip', () => {
  const buffers = Array.from({ length: WINDOWS }, () => createPixelBuffer(WIDTH, HEIGHT));
  const msPerFlip = 1000 / FLIPS_PER_SEC;
  let lastIndex = -1;
  for (let f = 0; f < 400; f++) {
    const songMs = f * msPerFlip;
    const view = composeProjectionFrame(lyrics, songMs, REHEARSAL_FPS, f, buffers[0]);
    // Active index is monotonic non-decreasing as the show advances.
    assert.ok(view.cardIndex >= lastIndex, `flip ${f} index regressed`);
    lastIndex = view.cardIndex;
    if (view.cardIndex >= 0) {
      const card = lyrics[view.cardIndex];
      assert.equal(view.text, card.text);
      assert.ok(card.ms <= songMs, `card ${view.cardIndex} not yet due`);
      assert.ok(view.cardFrame >= 0);
    } else {
      assert.equal(view.text, null);
    }
  }
});

test('display quantization stays inside the 42 ms P95 target for every card', () => {
  // A card pinned to `ms` becomes visible on its floor frame, whose start is at
  // most one display frame before `ms`. At the rehearsal rate one frame is
  // 1000/fps ms; that bound must sit under the 42 ms display target.
  const frameMs = 1000 / REHEARSAL_FPS;
  assert.ok(frameMs <= BUDGET_MS, `one frame ${frameMs} ms must fit the budget`);
  for (const card of lyrics) {
    const frameStart = (card.frame * 1000) / REHEARSAL_FPS;
    // Floating-point can put `ms` a few ulps below the boundary; the frame is
    // still the floor of `ms`, so quantization is within one frame.
    const earlyMs = card.ms - frameStart;
    assert.ok(
      earlyMs >= -1e-6 && earlyMs < frameMs + 1e-6,
      `card ${card.hitId} quantization (${earlyMs} ms)`,
    );
    assert.ok(earlyMs <= BUDGET_MS + 1e-6, `card ${card.hitId} display latency`);
  }
});
