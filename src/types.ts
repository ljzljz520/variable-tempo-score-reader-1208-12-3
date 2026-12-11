/** Domain types for the streaming tempo-spectrum stand. */

export type EventKind = 'tempo' | 'hit' | 'encore';

export interface TempoEvent {
  kind: 'tempo';
  /** Id of the tempo command (unique per score). */
  id: number;
  /** Absolute tick (cumulative beat count) where this tempo takes effect. */
  tick: number;
  /** Quarter-notes per minute. */
  bpm: number;
}

export interface HitEvent {
  kind: 'hit';
  /** Hit id (unique per score, may collide with tempo ids). */
  id: number;
  tick: number;
}

/** One lyric card, pinned to the landing instant of a specific hit. */
export interface LyricSpec {
  text: string;
  /** Hit id whose resolved landing instant this card is pinned to. */
  hitId: number;
}

/**
 * A whole encore (返场) command. The record is atomic: until its terminating
 * newline arrives, none of its lyric cards exist for the projector.
 */
export interface EncoreEvent {
  kind: 'encore';
  /** Encore id (unique per score, independent of tempo/hit id spaces). */
  id: number;
  /** Encore number (返场号); unique and orders the handoff list. */
  number: number;
  lyrics: readonly LyricSpec[];
}

export type ScoreEvent = TempoEvent | HitEvent | EncoreEvent;

/** Raw byte chunk as delivered by a transport. */
export interface Chunk {
  seq: number;
  text: string;
}

/** A fully resolved tempo point on the playback timeline. */
export interface TempoPoint {
  id: number;
  /** Absolute tick where this tempo takes effect (plain cumulative beats). */
  tick: number;
  bpm: number;
  /** Real (wall-clock) time in ms at which this tempo starts. */
  startMs: number;
  /** Fractional beat domain: position in beats relative to score start. */
  beat: number;
}

/** A hit resolved against the finalized tempo grid. */
export interface ResolvedHit {
  id: number;
  tick: number;
  ms: number;
}

/**
 * A subtitle card resolved to the frame it actually lands on.
 *
 * `frame` is fixed the moment the pinned hit is settled. Later tempo
 * declarations can never revise it: the hit's time is already final.
 */
export interface ProjectedLyric {
  /** Encore id; with `index` this is the card's identity (never its text). */
  encoreId: number;
  /** Encore number (返场号). */
  encoreNumber: number;
  /** Line index within the encore; stable even when lyrics repeat verbatim. */
  index: number;
  text: string;
  hitId: number;
  tick: number;
  /** Final real playback instant of the pinned hit, in ms. */
  ms: number;
  /** 0-based display frame containing `ms`. */
  frame: number;
}

export type LyricState =
  | 'projected'
  | 'awaiting-hit'
  | 'awaiting-tempo'
  | 'missing-hit';

/** A card whose pinned hit has not settled yet. */
export interface PendingLyric {
  encoreId: number;
  encoreNumber: number;
  index: number;
  text: string;
  hitId: number;
  state: Exclude<LyricState, 'projected'>;
}

/** One line of the handoff-able encore list. */
export interface HandoffCard {
  index: number;
  text: string;
  hitId: number;
  state: LyricState;
  tick?: number;
  ms?: number;
  frame?: number;
}

/**
 * A self-contained encore entry the director can hand off: card order is
 * exactly the score's line order, including cards still paused.
 */
export interface EncoreHandoff {
  encoreId: number;
  number: number;
  cardCount: number;
  projectedCount: number;
  pendingCount: number;
  cards: readonly HandoffCard[];
}

/** Snapshots produced by the streaming engine; arrays never mutate. */
export interface TempoSnapshot {
  points: readonly TempoPoint[];
  hits: readonly ResolvedHit[];
}

/** Anything may be unsettled only at the stream tail. */
export interface Snapshot extends TempoSnapshot {
  /** Projected cards in playback order: (ms, encore number, line index). */
  lyrics: readonly ProjectedLyric[];
  /** Cards paused behind a missing tempo or missing hit. */
  pendingLyrics: readonly PendingLyric[];
  /** Handoff-able encore list, ordered by encore number. */
  encores: readonly EncoreHandoff[];
  /** Front-of-stream metrics for the stand UI. */
  done: boolean;
  bytesConsumed: number;
  tempoCount: number;
  hitCount: number;
  lyricCount: number;
  pendingLyricCount: number;
  framesPerSecond: number;
}
