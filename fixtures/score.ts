/**
 * Fixture score: three consecutive tempo segments plus two events that land
 * on the same beat. Also produces 60 independently recomputed "real" beat
 * times for the 1 ms accuracy check.
 */

import type { ScoreEvent } from '../src/types.ts';

export const INITIAL_BPM = 120;

/** Tempo declarations; ticks are the exclusive start of each segment. */
export const TEMPO_SEGMENTS = [
  { id: 1, tick: 0, bpm: 120 },
  { id: 2, tick: 12, bpm: 90 },
  { id: 3, tick: 30, bpm: 180 },
  { id: 4, tick: 48, bpm: 60 },
] as const;

/** Two concurrent events sharing this beat. */
export const CONCURRENT_TICK = 24;
export const CONCURRENT_IDS = [901, 902] as const;

export const HIT_TICKS: readonly number[] = [
  3, 6, 9, 12, 15, 18, 21, CONCURRENT_TICK, CONCURRENT_TICK, 27, 30, 33, 36, 39,
  42, 45, 48, 51, 54, 57,
];

export function fixtureEvents(): ScoreEvent[] {
  const events: ScoreEvent[] = [];
  for (const t of TEMPO_SEGMENTS) {
    events.push({ kind: 'tempo', id: t.id, tick: t.tick, bpm: t.bpm });
  }
  let concurrentSeen = 0;
  HIT_TICKS.forEach((tick, i) => {
    let id = 100 + i;
    if (tick === CONCURRENT_TICK) {
      id = CONCURRENT_IDS[concurrentSeen] ?? 900 + concurrentSeen;
      concurrentSeen++;
    }
    events.push({ kind: 'hit', id, tick });
  });
  return events;
}

export function buildFixtureScore(): string {
  return fixtureEvents().map((e) => JSON.stringify(e)).join('\n') + '\n';
}

/**
 * Independently recompute the real time of a tick using the tempo segments,
 * without touching the library's engine. Used as ground truth.
 */
export function referenceTimeAtTick(tick: number): number {
  let ms = 0;
  let cur = 0;
  let bpm: number = INITIAL_BPM;
  for (const seg of TEMPO_SEGMENTS) {
    if (tick <= seg.tick) break;
    ms += ((seg.tick - cur) * 60_000) / bpm;
    cur = seg.tick;
    bpm = seg.bpm;
  }
  ms += ((tick - cur) * 60_000) / bpm;
  return ms;
}

/** 60 ground-truth beat landings spread across every segment. */
export const REAL_BEATS: readonly { tick: number; ms: number }[] = (() => {
  const ticks: number[] = [];
  for (let i = 0; i < 60; i++) ticks.push(i);
  return ticks.map((tick) => ({ tick, ms: referenceTimeAtTick(tick) }));
})();
