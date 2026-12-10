/**
 * Pure view-model for the stand. Converts engine snapshots + clock state into
 * the rows the UI paints. Kept DOM-free so it can be unit tested headlessly.
 */

import type { Snapshot, TempoPoint } from '../src/types.ts';

/** Minimal clock surface the view needs (real clock or a frozen stand-in). */
export interface ClockLike {
  readonly songMs: number;
  readonly tick: number;
}

export interface TempoRow {
  id: number;
  /** Human拍号 tick, e.g. "12". */
  beatLabel: string;
  bpmLabel: string;
  /** Real playback instant as HH:MM:SS.mmm. */
  timeLabel: string;
  startMs: number;
  /** True for the declaration currently governing the cursor. */
  active: boolean;
}

export interface HitRow {
  id: number;
  beatLabel: string;
  timeLabel: string;
  /** Highlighted when this hit is the next one at/after the cursor. */
  active: boolean;
}

export interface StandView {
  state: string;
  cursorBeat: string;
  cursorTime: string;
  /** Combined "拍号 @ 时刻" badge for the current position. */
  positionBadge: string;
  tempos: TempoRow[];
  hits: HitRow[];
  tempoCount: number;
  hitCount: number;
  done: boolean;
  bufferedBytes: number;
}

export function formatMs(ms: number): string {
  const rounded = Math.round(ms);
  const h = Math.floor(rounded / 3_600_000);
  const m = Math.floor((rounded % 3_600_000) / 60_000);
  const s = Math.floor((rounded % 60_000) / 1000);
  const millis = rounded % 1000;
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}.${String(millis).padStart(3, '0')}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function fmtBeat(tick: number): string {
  return Number.isInteger(tick) ? String(tick) : tick.toFixed(2).replace(/\.?0+$/, '');
}

export function buildView(
  snapshot: Snapshot,
  clock: ClockLike,
  stateLabel: string,
  bufferedBytes: number,
): StandView {
  const songMs = clock.songMs;
  const cursorTick = clock.tick;

  const activeIndex = lastPointAtOrBefore(snapshot.points, songMs);

  const tempos: TempoRow[] = snapshot.points.map((p: TempoPoint, i) => ({
    id: p.id,
    beatLabel: fmtBeat(p.tick),
    bpmLabel: `${p.bpm} ♩/min`,
    timeLabel: formatMs(p.startMs),
    startMs: p.startMs,
    active: i === activeIndex,
  }));

  let nextHitIndex = -1;
  for (let i = 0; i < snapshot.hits.length; i++) {
    if (snapshot.hits[i].tick >= cursorTick) {
      nextHitIndex = i;
      break;
    }
  }

  const hits: HitRow[] = snapshot.hits.map((h, i) => ({
    id: h.id,
    beatLabel: fmtBeat(h.tick),
    timeLabel: formatMs(h.ms),
    active: i === nextHitIndex,
  }));

  const cursorTime = songMs;
  return {
    state: stateLabel,
    cursorBeat: fmtBeat(cursorTick),
    cursorTime: formatMs(cursorTime),
    positionBadge: `拍 ${fmtBeat(cursorTick)} @ ${formatMs(cursorTime)}`,
    tempos,
    hits,
    tempoCount: snapshot.tempoCount,
    hitCount: snapshot.hitCount,
    done: snapshot.done,
    bufferedBytes,
  };
}

/** Index of the last tempo point with startMs <= ms, or -1. */
export function lastPointAtOrBefore(
  points: readonly TempoPoint[],
  ms: number,
): number {
  let lo = 0;
  let hi = points.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].startMs <= ms) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}
