/**
 * Playback clock over an engine's tempo grid.
 *
 * Pause semantics: while paused the cursor must not advance. On pause we
 * freeze song time; on resume we re-anchor the audio clock at the frozen
 * position. Each tick reads `now()` exactly once.
 */

import type { TempoEngine } from './engine.ts';

export type ClockState = 'playing' | 'paused' | 'stopped';

export interface ClockOptions {
  /** Timeline source in ms; defaults to performance.now(). */
  now?: () => number;
  /** Value of `now` taken as the play anchor; defaults to now(). */
  startHwMs?: number;
}

export class PlaybackClock {
  private engine: TempoEngine;
  private state: ClockState = 'playing';
  private readonly now: () => number;

  /** Audio-clock read at the last anchor. */
  private anchorHw: number;
  /** Song time (ms) at the last anchor. */
  private anchorSong: number;
  /** Song position visible while paused or stopped. */
  private frozenSong: number;

  constructor(engine: TempoEngine, startSongMs = 0, opts: ClockOptions = {}) {
    if (!(startSongMs >= 0)) throw new Error('startSongMs must be non-negative');
    this.engine = engine;
    this.now = opts.now ?? (() => performance.now());
    this.anchorSong = startSongMs;
    this.frozenSong = startSongMs;
    this.anchorHw = opts.startHwMs ?? this.now();
  }

  get currentState(): ClockState {
    return this.state;
  }

  /** Tick position at a hardware (audio) timestamp. */
  tickAt(hardwareMs: number): number {
    return this.engine.tickAtTime(this.songAt(hardwareMs));
  }

  /** Song time (ms) at a hardware timestamp. */
  songAt(hardwareMs: number): number {
    if (this.state !== 'playing') return this.frozenSong;
    return this.anchorSong + (hardwareMs - this.anchorHw);
  }

  /** Song time (ms) right now, advancing while playing. */
  get songMs(): number {
    return this.state === 'playing' ? this.songAt(this.now()) : this.frozenSong;
  }

  get tick(): number {
    return this.engine.tickAtTime(this.songMs);
  }

  pause(hardwareMs: number): void {
    if (this.state !== 'playing') return;
    this.frozenSong = this.anchorSong + (hardwareMs - this.anchorHw);
    this.state = 'paused';
  }

  resume(hardwareMs: number): void {
    if (this.state !== 'paused') return;
    this.anchorHw = hardwareMs;
    this.anchorSong = this.frozenSong;
    this.state = 'playing';
  }

  stop(hardwareMs: number): void {
    if (this.state === 'stopped') return;
    if (this.state === 'playing') {
      this.frozenSong = this.anchorSong + (hardwareMs - this.anchorHw);
    }
    this.state = 'stopped';
  }

  seekSong(ms: number): void {
    if (!(ms >= 0)) throw new Error('seekSong requires ms >= 0');
    this.frozenSong = ms;
    this.anchorSong = ms;
  }
}
