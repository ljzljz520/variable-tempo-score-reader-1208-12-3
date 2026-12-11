import test from 'node:test';
import assert from 'node:assert/strict';
import { StreamStand, readWhole } from '../src/stream.ts';
import { TempoEngine } from '../src/engine.ts';
import {
  BEAT_BOARD,
  ENCORE_LAYOUT,
  HIT_TICKS,
  LATE_TEMPO,
  LYRIC_TEXT,
  PARTIAL_TEMPOS,
  REHEARSAL_FPS,
  SIGNED_TEMPOS,
  buildSignedScore,
  encoreEvents,
  expectedHandoff,
  hitEvents,
  hitIdFor,
  referenceFrame,
  referenceTimeAtTick,
} from '../fixtures/rehearsal.ts';
import type { ScoreEvent } from '../src/types.ts';

const SCORE = buildSignedScore();

function text(events: ScoreEvent[]): string {
  return events.map((e) => JSON.stringify(e)).join('\n') + '\n';
}

function feed(events: ScoreEvent[], fps = REHEARSAL_FPS): TempoEngine {
  const e = new TempoEngine({ framesPerSecond: fps });
  e.apply(events);
  e.end();
  return e;
}

function open(events: ScoreEvent[], fps = REHEARSAL_FPS): TempoEngine {
  const e = new TempoEngine({ framesPerSecond: fps });
  e.apply(events);
  return e;
}

test('signed script projects every card onto the beat-board frames', () => {
  const snap = readWhole(SCORE, { framesPerSecond: REHEARSAL_FPS });
  const byHit = new Map(snap.lyrics.map((l) => [l.hitId, l]));
  for (const moment of BEAT_BOARD) {
    const card = byHit.get(moment.hitId);
    assert.ok(card, `hit ${moment.hitId} projected`);
    assert.ok(Math.abs(card.frame - moment.frame) <= 1);
  }
});

test('a tempo that arrives only at encore 2 moves only its own cards', () => {
  // The director signed a version *without* the final tempo (tick 52, 60 bpm),
  // then the show jumps into encore 2 and the tempo arrives.
  const frontier = PARTIAL_TEMPOS[PARTIAL_TEMPOS.length - 1].tick; // 36
  const partial = open([...PARTIAL_TEMPOS, ...hitEvents(), ...encoreEvents()]);
  const partialSnap = partial.snapshot(0);
  const projectedBeforeLate = new Set(partialSnap.lyrics.map((l) => l.hitId));

  for (const h of hitEvents()) {
    if (h.kind !== 'hit') continue;
    if (h.tick <= frontier) {
      assert.ok(projectedBeforeLate.has(h.id), `settled hit ${h.id}`);
    } else {
      assert.ok(!projectedBeforeLate.has(h.id), `late hit ${h.id} must wait`);
    }
  }

  // Now the late tempo lands, then the stream closes.
  const late = new TempoEngine({ framesPerSecond: REHEARSAL_FPS });
  late.apply([...PARTIAL_TEMPOS, ...hitEvents(), ...encoreEvents(), LATE_TEMPO]);
  late.end();
  const lateLyrics = late.snapshot(0).lyrics;

  // Every card already on screen when the tempo arrived keeps its exact frame.
  const partialFrames = new Map(partialSnap.lyrics.map((l) => [l.hitId, l.frame]));
  for (const l of lateLyrics) {
    if (l.tick <= frontier) {
      assert.equal(l.frame, partialFrames.get(l.hitId), `hit ${l.hitId} unchanged`);
    }
  }
  // Cards before the frontier (incl. all of encore 1) never re-flow.
  const encore1 = lateLyrics.filter((l) => l.encoreNumber === 1);
  assert.ok(encore1.length > 0);
  for (const l of encore1) assert.ok(l.tick <= frontier);
});

test('late tempo before the pinned hit still matches the full-read frame sheet', () => {
  const whole = readWhole(SCORE, { framesPerSecond: REHEARSAL_FPS });
  // Rebuild the same score but stream the final tempo *after* the encores,
  // simulating "it arrives only when the show jumps to encore 2".
  const reordered: ScoreEvent[] = [
    ...PARTIAL_TEMPOS,
    ...hitEvents(),
    ...encoreEvents(),
    LATE_TEMPO,
  ];
  const late = feed(reordered);
  assert.deepEqual(late.snapshot(0).lyrics, whole.lyrics);
});

test('an identical-text card in another encore is never moved by a late tempo', () => {
  // Encore 1's cards end at tick 27, all well before the late tempo at 52.
  const whole = readWhole(SCORE, { framesPerSecond: REHEARSAL_FPS });
  const encore1 = whole.encores.find((e) => e.number === 1)!;
  for (const card of encore1.cards) {
    assert.equal(card.text, LYRIC_TEXT);
    const expected = referenceFrame(referenceTimeAtTick(card.tick!));
    assert.ok(Math.abs(card.frame! - expected) <= 1, `encore1 #${card.index}`);
    assert.ok(card.tick! < LATE_TEMPO.tick, 'encore 1 precedes the late tempo');
  }
});

test('missing tempo pauses only affected cards; nothing re-flows to an old card', () => {
  // Feed everything except the final tempo, and do not close the stream.
  const engine = new TempoEngine({ framesPerSecond: REHEARSAL_FPS });
  engine.apply([...PARTIAL_TEMPOS, ...hitEvents(), ...encoreEvents()]);
  const snap = engine.snapshot(0);

  const frontier = PARTIAL_TEMPOS[PARTIAL_TEMPOS.length - 1].tick; // 36
  const affected = new Set(
    hitEvents()
      .filter((h): h is Extract<ScoreEvent, { kind: 'hit' }> => h.kind === 'hit')
      .filter((h) => h.tick > frontier)
      .map((h) => h.id),
  );
  assert.ok(affected.size > 0);

  const projectedHits = new Set(snap.lyrics.map((l) => l.hitId));
  for (const l of snap.lyrics) {
    assert.ok(!affected.has(l.hitId), `affected hit ${l.hitId} must not project`);
    assert.ok(Math.abs(l.frame - referenceFrame(referenceTimeAtTick(l.tick))) <= 1);
  }
  for (const p of snap.pendingLyrics) {
    assert.ok(affected.has(p.hitId), `pending ${p.hitId} is an affected card`);
    assert.equal(p.state, 'awaiting-tempo');
  }
  assert.equal(
    snap.lyrics.length + snap.pendingLyrics.length,
    40,
    'no card lost or duplicated',
  );

  // The handoff list still lists every card, paused ones included.
  let handoffCards = 0;
  let paused = 0;
  for (const e of snap.encores) {
    handoffCards += e.cardCount;
    paused += e.pendingCount;
    assert.equal(e.cardCount, e.cards.length);
    for (const c of e.cards) {
      if (c.state !== 'projected') {
        assert.equal(c.frame, undefined);
        assert.ok(affected.has(c.hitId));
      } else {
        assert.ok(!affected.has(c.hitId));
      }
    }
  }
  assert.equal(handoffCards, 40);
  assert.equal(paused, affected.size);
  assert.equal(snap.lyricCount, 40);
  // Already-projected cards never re-project onto a stale card later.
  assert.equal(projectedHits.size, 40 - affected.size);
});

test('handoff encores match the independent ground-truth list', () => {
  const snap = readWhole(SCORE, { framesPerSecond: REHEARSAL_FPS });
  const expected = expectedHandoff();
  assert.deepEqual(
    snap.encores.map((e) => ({ number: e.number, cardCount: e.cardCount })),
    expected.map((e) => ({ number: e.number, cardCount: e.cardCount })),
  );
  for (const e of snap.encores) {
    const truth = expected.find((x) => x.number === e.number)!;
    const frames = e.cards.map((c) => c.frame!);
    assert.deepEqual(
      frames,
      truth.frames,
      `encore ${e.number} frames vs ground truth`,
    );
  }
});

test('enncore numbers may be declared out of order but hand off sorted', () => {
  const snap = readWhole(SCORE, { framesPerSecond: REHEARSAL_FPS });
  // Fixture declares encore 2 first, then 1, then 3.
  assert.deepEqual(
    ENCORE_LAYOUT.map((e) => e.number),
    [2, 1, 3],
  );
  assert.deepEqual(
    snap.encores.map((e) => e.number),
    [1, 2, 3],
  );
});

test('missing-hit card is paused in the handoff list, never projected', () => {
  const e = new TempoEngine({ framesPerSecond: REHEARSAL_FPS });
  e.apply([
    ...SIGNED_TEMPOS,
    { kind: 'hit', id: 1, tick: 2 },
    {
      kind: 'encore',
      id: 99,
      number: 1,
      lyrics: [
        { text: LYRIC_TEXT, hitId: 1 },
        { text: LYRIC_TEXT, hitId: 777 },
      ],
    },
  ]);
  e.end();
  const snap = e.snapshot(0);
  assert.equal(snap.lyrics.length, 1);
  assert.equal(snap.pendingLyrics.length, 1);
  assert.equal(snap.pendingLyrics[0].state, 'missing-hit');
  const handoff = snap.encores[0];
  assert.equal(handoff.cardCount, 2);
  assert.deepEqual(
    handoff.cards.map((c) => c.state),
    ['projected', 'missing-hit'],
  );
});

test('a card declared before its hit still projects when the hit arrives', () => {
  const e = new TempoEngine({ framesPerSecond: REHEARSAL_FPS });
  // Encore before any hits: every card starts "awaiting-hit".
  e.apply([
    ...SIGNED_TEMPOS,
    {
      kind: 'encore',
      id: 7,
      number: 1,
      lyrics: [
        { text: LYRIC_TEXT, hitId: hitIdFor(0) },
        { text: LYRIC_TEXT, hitId: hitIdFor(1) },
      ],
    },
    ...hitEvents(),
  ]);
  const open = e.snapshot(0);
  // Hits 1 and 3 are at/before the last tempo tick? No: all hits settle only as
  // the grid passes them, so at this point only early ones may project.
  assert.ok(open.lyrics.length > 0);
  for (const l of open.lyrics) {
    assert.ok(Math.abs(l.frame - referenceFrame(referenceTimeAtTick(l.tick))) <= 1);
  }
  e.end();
  assert.equal(e.snapshot(0).lyrics.length, 2);
});

test('the 40 beat-board ticks are all covered exactly once', () => {
  const seen = new Map<number, number>();
  for (const moment of BEAT_BOARD) seen.set(moment.hitId, (seen.get(moment.hitId) ?? 0) + 1);
  assert.equal(seen.size, 40);
  for (const [, count] of seen) assert.equal(count, 1);
  assert.deepEqual(
    BEAT_BOARD.map((m) => m.tick),
    HIT_TICKS.slice().sort((a, b) => a - b),
  );
});

test('streamed and whole reads produce identical handoff lists', () => {
  const whole = readWhole(SCORE, { framesPerSecond: REHEARSAL_FPS });
  const bytes = new TextEncoder().encode(SCORE);
  for (const size of [1, 7, 31, 100]) {
    const stand = new StreamStand({ framesPerSecond: REHEARSAL_FPS });
    for (let i = 0; i < bytes.length; i += size) {
      stand.pushBytes(bytes.subarray(i, i + size));
    }
    stand.end();
    assert.deepEqual(stand.snapshot().encores, whole.encores, `chunk ${size}`);
  }
});
