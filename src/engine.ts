/**
 * Streaming tempo engine.
 *
 * Domain invariants:
 *  - Tempo declarations become effective in non-decreasing tick order.
 *  - Equal-tick declarations keep document order; each creates a zero-length
 *    segment, so the last one governs the following segment.
 *  - A point's `startMs` is fixed the moment the complete record is applied.
 *    Incomplete records never reach this class (see NdjsonStream).
 */

import type {
  HitEvent,
  ResolvedHit,
  ScoreEvent,
  Snapshot,
  TempoEvent,
  TempoPoint,
} from './types.ts';

const MS_PER_MINUTE = 60_000;

interface PendingHit {
  tick: number;
  seq: number;
  id: number;
}

interface ResolvedRecord extends ResolvedHit {
  seq: number;
}

/** Binary min-heap ordered by (tick, seq). */
class HitHeap {
  private a: PendingHit[] = [];

  get size(): number {
    return this.a.length;
  }

  push(h: PendingHit): void {
    const a = this.a;
    a.push(h);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (less(a[p], a[i])) break;
      const t = a[p];
      a[p] = a[i];
      a[i] = t;
      i = p;
    }
  }

  peek(): PendingHit | undefined {
    return this.a[0];
  }

  pop(): PendingHit | undefined {
    const a = this.a;
    if (a.length === 0) return undefined;
    const top = a[0];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && less(a[l], a[m])) m = l;
        if (r < a.length && less(a[r], a[m])) m = r;
        if (m === i) break;
        const t = a[m];
        a[m] = a[i];
        a[i] = t;
        i = m;
      }
    }
    return top;
  }
}

function less(x: PendingHit, y: PendingHit): boolean {
  return x.tick < y.tick || (x.tick === y.tick && x.seq < y.seq);
}

export interface EngineOptions {
  /** Tempo assumed before the first declaration; defaults to 120 qpm. */
  initialBpm?: number;
}

export class TempoEngine {
  private readonly initialBpm: number;
  private points: TempoPoint[] = [];
  private lastTempoTick = 0;
  private lastBpm: number;
  private lastMs = 0;

  private hits = new HitHeap();
  private resolved: ResolvedRecord[] = [];
  private hitSeq = 0;
  private settledTick = Number.NEGATIVE_INFINITY;

  private done = false;

  /** Cached snapshots; invalidated only when their shape changes. */
  private pointsView: readonly TempoPoint[] | null = null;
  private hitsView: readonly ResolvedHit[] | null = null;
  private hitsDirty = false;

  constructor(opts: EngineOptions = {}) {
    const bpm = opts.initialBpm ?? 120;
    if (!(bpm > 0) || !Number.isFinite(bpm)) {
      throw new Error('initialBpm must be a positive finite number');
    }
    this.initialBpm = bpm;
    this.lastBpm = bpm;
  }

  get tempoCount(): number {
    return this.points.length;
  }

  get hitCount(): number {
    return this.hitSeq;
  }

  get settledThrough(): number {
    return this.settledTick;
  }

  get isDone(): boolean {
    return this.done;
  }

  /** Apply already-complete score records. */
  apply(events: readonly ScoreEvent[]): void {
    for (let i = 0; i < events.length; i++) this.applyOne(events[i]);
  }

  private applyOne(ev: ScoreEvent): void {
    if (this.done) throw new Error('cannot apply events after end()');
    if (ev.kind === 'tempo') {
      this.addTempo(ev);
    } else {
      this.addHit(ev);
    }
  }

  private addTempo(ev: TempoEvent): void {
    const tick = ev.tick;
    if (tick < this.lastTempoTick) {
      throw new Error(
        `tempo tick ${tick} precedes already-effective tick ${this.lastTempoTick}`,
      );
    }
    const delta = tick - this.lastTempoTick;
    if (delta > 0) {
      this.lastMs += (delta * MS_PER_MINUTE) / this.lastBpm;
      this.lastTempoTick = tick;
      this.lastBpm = ev.bpm;
    } else {
      // Equal tick: same instant, the newest declaration governs what follows.
      this.lastBpm = ev.bpm;
    }
    const point: TempoPoint = {
      id: ev.id,
      tick,
      bpm: ev.bpm,
      startMs: this.lastMs,
      beat: tick,
    };
    this.points.push(point);
    this.pointsView = null;
    this.settledTick = tick;
    this.settleResolvable();
  }

  private addHit(ev: HitEvent): void {
    // Deferral is required: a later tempo declaration may start before this
    // hit's tick, so its time is not final until the grid has advanced past
    // it (or the stream ends).
    this.hits.push({ tick: ev.tick, seq: this.hitSeq, id: ev.id });
    this.hitSeq++;
    this.settleResolvable();
  }

  /**
   * Settle hits whose time is now final: the grid has reached their tick, so
   * no future tempo declaration can start before them.
   */
  private settleResolvable(): void {
    while (this.hits.size > 0) {
      const top = this.hits.peek()!;
      if (top.tick > this.settledTick) break;
      this.hits.pop();
      this.resolved.push({
        seq: top.seq,
        id: top.id,
        tick: top.tick,
        ms: this.timeAtTick(top.tick),
      });
      this.hitsDirty = true;
    }
  }

  /** Close the stream: settle all outstanding hits and freeze the grid. */
  end(): void {
    if (this.done) return;
    this.done = true;
    this.settledTick = Number.POSITIVE_INFINITY;
    this.settleResolvable();
    // Canonicalize regardless of input hit ordering so segmented and
    // whole-score reads compare item-for-item.
    this.resolved.sort((a, b) =>
      a.tick !== b.tick ? a.tick - b.tick : a.seq - b.seq,
    );
    this.hitsDirty = true;
  }

  /** Real time (ms) of a tick under the tempo grid known so far. */
  timeAtTick(tick: number): number {
    if (!(tick >= 0)) throw new Error('tick must be non-negative');
    const pts = this.points;
    if (pts.length === 0 || tick < pts[0].tick) {
      return (tick * MS_PER_MINUTE) / this.initialBpm;
    }
    // Last point whose tick <= the query tick (upper bound, equal-tick aware).
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pts[mid].tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    const p = pts[lo];
    return p.startMs + ((tick - p.tick) * MS_PER_MINUTE) / p.bpm;
  }

  /** Inverse mapping: song time (ms) → fractional tick. */
  tickAtTime(ms: number): number {
    if (!(ms >= 0)) throw new Error('ms must be non-negative');
    const pts = this.points;
    if (pts.length === 0 || ms < pts[0].startMs) {
      return (ms * this.initialBpm) / MS_PER_MINUTE;
    }
    // Last point whose startMs <= ms (upper bound; equal-tick aware).
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pts[mid].startMs <= ms) lo = mid;
      else hi = mid - 1;
    }
    const p = pts[lo];
    return p.tick + ((ms - p.startMs) * p.bpm) / MS_PER_MINUTE;
  }

  /** Immutable view of the finalized tempo points. */
  tempoPoints(): readonly TempoPoint[] {
    if (this.pointsView === null) {
      this.pointsView = Object.freeze(this.points.slice());
    }
    return this.pointsView;
  }

  /** Immutable view of resolved hits in canonical (tick, doc-order) order. */
  resolvedHits(): readonly ResolvedHit[] {
    if (this.hitsView === null || this.hitsDirty) {
      this.hitsView = Object.freeze(
        this.resolved.map((r) => ({ id: r.id, tick: r.tick, ms: r.ms })),
      );
      this.hitsDirty = false;
    }
    return this.hitsView;
  }

  pendingHitCount(): number {
    return this.hits.size;
  }

  snapshot(bytesConsumed: number): Snapshot {
    return {
      points: this.tempoPoints(),
      hits: this.resolvedHits(),
      done: this.done,
      bytesConsumed,
      tempoCount: this.points.length,
      hitCount: this.hitSeq,
    };
  }
}
