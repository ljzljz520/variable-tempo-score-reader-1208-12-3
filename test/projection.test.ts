import test from 'node:test';
import assert from 'node:assert/strict';
import { StreamStand, readWhole } from '../src/stream.ts';
import { TempoEngine } from '../src/engine.ts';
import { frameAtMs } from '../src/frames.ts';
import { frameSequence } from '../src/projection.ts';
import {
  buildSignedScore,
  buildSignedEvents,
  hitEvents,
  encoreEvents,
  BEAT_BOARD,
  REHEARSAL_FPS,
  LYRIC_TEXT,
  HIT_TICKS,
  type BeatBoardMoment,
} from '../fixtures/rehearsal.ts';
import type { Snapshot } from '../src/types.ts';

const SCORE = buildSignedScore();
const BYTES = new TextEncoder().encode(SCORE);

function readSegmented(cuts: number[]): Snapshot {
  const stand = new StreamStand({ framesPerSecond: REHEARSAL_FPS });
  let prev = 0;
  for (const c of cuts) {
    stand.pushBytes(BYTES.subarray(prev, c));
    prev = c;
  }
  stand.pushBytes(BYTES.subarray(prev));
  stand.end();
  return stand.snapshot();
}

function readPrefix(cut: number): Snapshot {
  const stand = new StreamStand({ framesPerSecond: REHEARSAL_FPS });
  stand.pushBytes(BYTES.subarray(0, cut));
  return stand.snapshot();
}

function assertSameFrames(a: Snapshot, b: Snapshot, label: string): void {
  assert.deepEqual(frameSequence(a.lyrics), frameSequence(b.lyrics), `${label}: frames`);
  assert.deepEqual(
    a.lyrics.map((l) => [l.encoreId, l.index]),
    b.lyrics.map((l) => [l.encoreId, l.index]),
    `${label}: card identity`,
  );
}

const whole = readWhole(SCORE, { framesPerSecond: REHEARSAL_FPS });

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

test('every byte offset: subtitle frame sequence equals the whole-score read', () => {
  for (let cut = 0; cut <= BYTES.length; cut++) {
    assertSameFrames(readSegmented([cut]), whole, `cut ${cut}`);
  }
});

test('random multi-cut partitions agree with the whole-score read', () => {
  let seed = 0x1234_5678;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  for (let trial = 0; trial < 200; trial++) {
    const n = 2 + Math.floor(rand() * 12);
    const cuts = new Set<number>();
    for (let i = 0; i < n; i++) cuts.add(Math.floor(rand() * (BYTES.length + 1)));
    assertSameFrames(
      readSegmented([...cuts].sort((a, b) => a - b)),
      whole,
      `trial ${trial}`,
    );
  }
});

test('even-chunk reads agree with the whole-score read', () => {
  for (const size of [1, 2, 3, 5, 7, 13, 17, 31, 64, 97]) {
    const cuts: number[] = [];
    for (let i = size; i < BYTES.length; i += size) cuts.push(i);
    assertSameFrames(readSegmented(cuts), whole, `chunk ${size}`);
  }
});

test('an encore cut mid-record never projects its cards early', () => {
  const encoreId = encoreEvents()[0].id;
  const encBytes = new TextEncoder().encode(JSON.stringify(encoreEvents()[0]));
  const start = indexOfBytes(BYTES, encBytes);
  assert.ok(start >= 0);
  const end = start + encBytes.length;
  for (let cut = start; cut < end; cut++) {
    const snap = readPrefix(cut);
    const early = snap.lyrics.filter((l) => l.encoreId === encoreId);
    assert.deepEqual(early, [], `cut ${cut} inside encore`);
    assert.ok(!snap.encores.some((e) => e.encoreId === encoreId), `cut ${cut}`);
  }
  // The closing newline is what releases the record.
  assert.equal(BYTES[end], 0x0a, 'record is newline-terminated');
  assert.deepEqual(
    readPrefix(end).lyrics.filter((l) => l.encoreId === encoreId),
    [],
    'still held without the newline',
  );
  assert.ok(readPrefix(end + 1).lyrics.some((l) => l.encoreId === encoreId));
});

test('all 40 cards land within 1 frame of the beat-board ground truth', () => {
  const projected = whole.lyrics;
  assert.equal(projected.length, 40);
  assert.equal(BEAT_BOARD.length, 40);
  for (const moment of BEAT_BOARD) {
    const card = projected.find((l) => l.hitId === moment.hitId);
    assert.ok(card, `card for hit ${moment.hitId}`);
    assert.ok(
      Math.abs(card.frame - moment.frame) <= 1,
      `hit ${moment.hitId}: frame ${card.frame} vs ${moment.frame}`,
    );
    assert.ok(Math.abs(card.ms - moment.ms) <= 1, `hit ${moment.hitId}: ms`);
  }
});

test('three encores with identical lyrics trigger as 40 separate cards', () => {
  assert.equal(whole.lyrics.length, 40);
  assert.equal(new Set(whole.lyrics.map((l) => l.text)).size, 1);
  assert.equal(whole.lyrics[0].text, LYRIC_TEXT);
  // Identity is (encore, index), never the repeated text.
  const identities = new Set(whole.lyrics.map((l) => `${l.encoreId}:${l.index}`));
  assert.equal(identities.size, 40);
  const perEncore = new Map<number, number>();
  for (const l of whole.lyrics) perEncore.set(l.encoreNumber, (perEncore.get(l.encoreNumber) ?? 0) + 1);
  assert.deepEqual([...perEncore.keys()].sort(), [1, 2, 3]);
  for (const n of [1, 2, 3]) assert.ok(perEncore.get(n)! > 0);
});

test('projected cards are canonical in (ms, encore, line) order', () => {
  for (let i = 1; i < whole.lyrics.length; i++) {
    const a = whole.lyrics[i - 1];
    const b = whole.lyrics[i];
    assert.ok(
      a.ms < b.ms ||
        (a.ms === b.ms &&
          (a.encoreNumber < b.encoreNumber ||
            (a.encoreNumber === b.encoreNumber && a.index <= b.index))),
      `cards ${i - 1},${i}`,
    );
  }
  // Each frame is the plain floor of the resolved instant.
  for (const l of whole.lyrics) {
    assert.equal(l.frame, frameAtMs(l.ms, REHEARSAL_FPS));
  }
});

test('handoff list carries every card in encore-number order', () => {
  assert.deepEqual(
    whole.encores.map((e) => e.number),
    [1, 2, 3],
  );
  let total = 0;
  for (const e of whole.encores) {
    assert.equal(e.cardCount, e.cards.length);
    assert.equal(e.projectedCount, e.cardCount);
    assert.equal(e.pendingCount, 0);
    assert.deepEqual(
      e.cards.map((c) => c.index),
      e.cards.map((_, i) => i),
    );
    for (const c of e.cards) {
      assert.equal(c.state, 'projected');
      assert.ok(c.frame !== undefined && c.ms !== undefined && c.tick !== undefined);
    }
    total += e.cardCount;
  }
  assert.equal(total, 40);
});

test('mid-piece active card lookup agrees with the ground-truth beat board', () => {
  const moments = BEAT_BOARD.slice().sort((a, b) => a.ms - b.ms);
  for (let i = 0; i < moments.length; i++) {
    const m = moments[i];
    // Exactly on the landing instant.
    const at = whole.lyrics.filter((l) => l.ms <= m.ms);
    assert.ok(at.some((l) => l.hitId === m.hitId));
    // Half a frame before the next landing: the current card is still up.
    const next = moments[i + 1];
    const probe = next ? (m.ms + next.ms) / 2 : m.ms + 1;
    const visible = whole.lyrics.filter((l) => l.ms <= probe);
    assert.ok(visible.some((l) => l.hitId === m.hitId), `hit ${m.hitId} visible`);
  }
});

test('jumping mid-show to encore 2 lands on the same card as full playback', () => {
  // The projection frame of a card never depends on where playback started.
  const encore2 = whole.encores.find((e) => e.number === 2)!;
  const firstMs = encore2.cards[0].ms!;
  const atResume = whole.lyrics.filter((l) => l.ms <= firstMs);
  const last = atResume[atResume.length - 1];
  assert.equal(last.encoreNumber, 2);
  assert.equal(last.index, 0);
  assert.equal(last.frame, encore2.cards[0].frame);
  // Every encore-2 card is already fully projected at the jump-in instant.
  for (const c of encore2.cards) {
    const card = whole.lyrics.find(
      (l) => l.encoreNumber === 2 && l.index === c.index,
    )!;
    assert.equal(card.frame, c.frame);
    assert.equal(card.ms, c.ms);
  }
});

test('streamed read equals direct engine application of the same records', () => {
  const direct = new TempoEngine({
    framesPerSecond: REHEARSAL_FPS,
    initialBpm: 120,
  });
  direct.apply(buildSignedEvents());
  direct.end();

  assert.deepEqual(direct.snapshot(0).lyrics, whole.lyrics);
  assert.deepEqual(
    direct.snapshot(0).encores,
    whole.encores,
  );
  assert.equal(buildSignedEvents().length, 4 + hitEvents().length + 3);
  assert.equal(whole.points.length, 4);
  assert.equal(whole.hits.length, HIT_TICKS.length);
});
