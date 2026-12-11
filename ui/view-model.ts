/**
 * Pure view-model for the stand. Converts engine snapshots + clock state into
 * the rows the UI paints. Kept DOM-free so it can be unit tested headlessly.
 */

import type {
  EncoreHandoff,
  PendingLyric,
  ProjectedLyric,
  Snapshot,
  TempoPoint,
} from '../src/types.ts';
import { activeLyricIndex } from '../src/projection.ts';
import { frameAtMs } from '../src/frames.ts';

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

export interface LyricRow {
  /** Stable identity: (encore number, line index), never the repeated text. */
  key: string;
  encoreNumber: number;
  index: number;
  text: string;
  hitId: number;
  beatLabel: string;
  timeLabel: string;
  /** 0-based display frame the subtitle actually triggers on, e.g. "F392". */
  frameLabel: string;
  /** Highlighted when this card is the one on screen at the cursor. */
  active: boolean;
}

export interface HandoffCardRow {
  index: number;
  text: string;
  hitId: number;
  state: string;
  frameLabel: string;
  timeLabel: string;
}

export interface HandoffEncoreRow {
  number: number;
  cardCount: number;
  projectedCount: number;
  pendingCount: number;
  ready: boolean;
  cards: HandoffCardRow[];
}

export interface ProjectionView {
  /** Card on screen at the cursor, or null before the first card. */
  active: LyricRow | null;
  /** Next card to trigger, or null. */
  next: LyricRow | null;
  /** Current display frame at the cursor, e.g. "F392". */
  cursorFrame: string;
  /** Numeric current display frame. */
  cursorFrameNumber: number;
  /** Flips until the next card triggers; null once none remain. */
  nextInFrames: number | null;
  lyrics: LyricRow[];
  pending: readonly PendingLyric[];
  handoff: HandoffEncoreRow[];
  lyricCount: number;
  pendingCount: number;
}

export interface StandView extends ProjectionView {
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
  framesPerSecond: number;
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

function fmtFrame(frame: number): string {
  return `F${frame}`;
}

function lyricKey(encoreNumber: number, index: number): string {
  return `${encoreNumber}:${index}`;
}

export function buildView(
  snapshot: Snapshot,
  clock: ClockLike,
  stateLabel: string,
  bufferedBytes: number,
): StandView {
  const songMs = clock.songMs;
  const cursorTick = clock.tick;
  const fps = snapshot.framesPerSecond;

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

  const lyrics = buildLyricRows(snapshot.lyrics);
  const onScreen = activeLyricIndex(snapshot.lyrics, songMs);
  if (onScreen >= 0) lyrics[onScreen].active = true;
  const activeLyric = onScreen >= 0 ? lyrics[onScreen] : null;
  const nextLyric = onScreen + 1 < lyrics.length ? lyrics[onScreen + 1] : null;
  const cursorFrameNumber = frameAtMs(songMs, fps);
  const nextInFrames =
    onScreen + 1 < snapshot.lyrics.length
      ? Math.max(0, snapshot.lyrics[onScreen + 1].frame - cursorFrameNumber)
      : null;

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
    framesPerSecond: fps,
    active: activeLyric,
    next: nextLyric,
    cursorFrame: fmtFrame(cursorFrameNumber),
    cursorFrameNumber,
    nextInFrames,
    lyrics,
    pending: snapshot.pendingLyrics,
    handoff: buildHandoffRows(snapshot.encores),
    lyricCount: snapshot.lyricCount,
    pendingCount: snapshot.pendingLyricCount,
  };
}

function buildLyricRows(lyrics: readonly ProjectedLyric[]): LyricRow[] {
  return lyrics.map((l) => ({
    key: lyricKey(l.encoreNumber, l.index),
    encoreNumber: l.encoreNumber,
    index: l.index,
    text: l.text,
    hitId: l.hitId,
    beatLabel: fmtBeat(l.tick),
    timeLabel: formatMs(l.ms),
    frameLabel: fmtFrame(l.frame),
    active: false,
  }));
}

function buildHandoffRows(encores: readonly EncoreHandoff[]): HandoffEncoreRow[] {
  return encores.map((e) => ({
    number: e.number,
    cardCount: e.cardCount,
    projectedCount: e.projectedCount,
    pendingCount: e.pendingCount,
    ready: e.pendingCount === 0,
    cards: e.cards.map((c) => ({
      index: c.index,
      text: c.text,
      hitId: c.hitId,
      state: c.state,
      frameLabel: c.frame === undefined ? '—' : fmtFrame(c.frame),
      timeLabel: c.ms === undefined ? '—' : formatMs(c.ms),
    })),
  }));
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
