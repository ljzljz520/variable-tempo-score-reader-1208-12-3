/**
 * Rehearsal fixture: three encores whose lyric cards are all the same text,
 * pinned to 40 distinct beat-board hits, plus a "missing tempo" variant that
 * the director can complete mid-performance.
 *
 * Everything the tests compare against is recomputed here from the raw tempo
 * segments — never through the engine — so the engine cannot validate itself.
 */

import type { EncoreEvent, ScoreEvent, TempoEvent } from '../src/types.ts';

export const REHEARSAL_FPS = 24;
export const INITIAL_BPM = 120;

/** Tempos the director has already signed off. */
export const SIGNED_TEMPOS: readonly TempoEvent[] = [
  { kind: 'tempo', id: 1, tick: 0, bpm: 120 },
  { kind: 'tempo', id: 2, tick: 18, bpm: 90 },
  { kind: 'tempo', id: 3, tick: 36, bpm: 150 },
  { kind: 'tempo', id: 4, tick: 52, bpm: 60 },
];

/** The one tempo that only arrives when the show jumps to encore 2. */
export const LATE_TEMPO: TempoEvent = { kind: 'tempo', id: 4, tick: 52, bpm: 60 };

/** Tempos present in the "missing tempo" feed: everything except LATE_TEMPO. */
export const PARTIAL_TEMPOS = SIGNED_TEMPOS.filter((t) => t.id !== LATE_TEMPO.id);

/** 40 distinct beat-board hit ticks; odd numbers 1..79. */
export const HIT_TICKS: readonly number[] = Array.from(
  { length: 40 },
  (_, i) => 1 + i * 2,
);

export const HIT_ID_BASE = 2000;
export function hitIdFor(index: number): number {
  return HIT_ID_BASE + index;
}

/** One repeated line, deliberately identical for every card in every encore. */
export const LYRIC_TEXT = '返场 · 同一句歌词';

/** Card layout: encore number → the hit indices it pins to. */
export const ENCORE_LAYOUT: readonly { number: number; hitIndices: readonly number[] }[] = [
  { number: 2, hitIndices: range(14, 28) }, // arrived/defined second in file order
  { number: 1, hitIndices: range(0, 14) },
  { number: 3, hitIndices: range(28, 40) },
];

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i < to; i++) out.push(i);
  return out;
}

export function encoreEvents(): EncoreEvent[] {
  return ENCORE_LAYOUT.map((spec, i) => ({
    kind: 'encore',
    id: 600 + i,
    number: spec.number,
    lyrics: spec.hitIndices.map((h) => ({
      text: LYRIC_TEXT,
      hitId: hitIdFor(h),
    })),
  }));
}

export function hitEvents(): ScoreEvent[] {
  return HIT_TICKS.map((tick, i) => ({
    kind: 'hit',
    id: hitIdFor(i),
    tick,
  }));
}

/** Full signed score, ordered tempo → hit → encore (streaming still splits it). */
export function buildSignedEvents(): ScoreEvent[] {
  return [...SIGNED_TEMPOS, ...hitEvents(), ...encoreEvents()];
}

export function buildSignedScore(): string {
  return buildSignedEvents().map((e) => JSON.stringify(e)).join('\n') + '\n';
}

// --- Independent ground truth (no engine) ----------------------------------

/** Real time of a tick recomputed from tempo segments. */
export function referenceTimeAtTick(
  tick: number,
  tempos: readonly TempoEvent[] = SIGNED_TEMPOS,
): number {
  let ms = 0;
  let cur = 0;
  let bpm: number = INITIAL_BPM;
  for (const seg of tempos) {
    if (tick <= seg.tick) break;
    ms += ((seg.tick - cur) * 60_000) / bpm;
    cur = seg.tick;
    bpm = seg.bpm;
  }
  ms += ((tick - cur) * 60_000) / bpm;
  return ms;
}

export function referenceFrame(ms: number, fps = REHEARSAL_FPS): number {
  return Math.floor((ms * fps) / 1000);
}

export interface BeatBoardMoment {
  hitIndex: number;
  hitId: number;
  tick: number;
  ms: number;
  frame: number;
  /** Encore number this moment's card belongs to. */
  encoreNumber: number;
}

/** The "实演画格底稿": 40 beat-board landings with ground-truth frames. */
export const BEAT_BOARD: readonly BeatBoardMoment[] = (() => {
  const byHit = new Map<number, number>();
  for (const spec of ENCORE_LAYOUT) {
    for (const h of spec.hitIndices) byHit.set(h, spec.number);
  }
  const moments: BeatBoardMoment[] = [];
  HIT_TICKS.forEach((tick, i) => {
    const encoreNumber = byHit.get(i);
    if (encoreNumber === undefined) return;
    const ms = referenceTimeAtTick(tick);
    moments.push({
      hitIndex: i,
      hitId: hitIdFor(i),
      tick,
      ms,
      frame: referenceFrame(ms),
      encoreNumber,
    });
  });
  return moments;
})();

/** Ground-truth handoff list, ordered by encore number. */
export function expectedHandoff(): {
  number: number;
  cardCount: number;
  frames: number[];
}[] {
  return ENCORE_LAYOUT.slice()
    .sort((a, b) => a.number - b.number)
    .map((spec) => ({
      number: spec.number,
      cardCount: spec.hitIndices.length,
      frames: spec.hitIndices.map((h) =>
        referenceFrame(referenceTimeAtTick(HIT_TICKS[h])),
      ),
    }));
}
