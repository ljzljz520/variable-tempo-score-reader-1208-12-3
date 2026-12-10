/** Domain types for the streaming tempo-spectrum stand. */

export type EventKind = 'tempo' | 'hit';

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

export type ScoreEvent = TempoEvent | HitEvent;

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
}

/** A hit resolved against the finalized tempo grid. */
export interface ResolvedHit {
  id: number;
  tick: number;
  ms: number;
}

/** Snapshots produced by the streaming engine; arrays never mutate. */
export interface TempoSnapshot {
  points: readonly TempoPoint[];
  hits: readonly ResolvedHit[];
}

/** Anything may be unsettled only at the stream tail. */
export interface Snapshot extends TempoSnapshot {
  /** Front-of-stream metrics for the stand UI. */
  done: boolean;
  bytesConsumed: number;
  tempoCount: number;
  hitCount: number;
}
