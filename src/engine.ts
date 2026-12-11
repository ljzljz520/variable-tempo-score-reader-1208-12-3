/**
 * Streaming tempo engine with projection subtitles.
 *
 * Domain invariants:
 *  - Tempo declarations become effective in non-decreasing tick order.
 *  - Equal-tick declarations keep document order; each creates a zero-length
 *    segment, so the last one governs the following segment.
 *  - A point's `startMs` is fixed the moment the complete record is applied.
 *    Incomplete records never reach this class (see NdjsonStream).
 *  - A lyric card is projected to an immutable frame exactly when its pinned
 *    hit settles. Later tempo declarations can never move it, even when the
 *    card text is identical to another encore's.
 */

import { frameAtMs, assertFrameRate, DEFAULT_FPS } from './frames.ts';
import type {
  EncoreEvent,
  EncoreHandoff,
  HandoffCard,
  HitEvent,
  LyricState,
  PendingLyric,
  ProjectedLyric,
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

  /** Snapshot of the ids still pending (used only when lyric tracking starts). */
  pendingIds(): number[] {
    return this.a.map((h) => h.id);
  }
}

function less(x: PendingHit, y: PendingHit): boolean {
  return x.tick < y.tick || (x.tick === y.tick && x.seq < y.seq);
}

/** Mutable internal lyric card. Projection fields are written exactly once. */
interface LyricCard {
  encoreId: number;
  encoreNumber: number;
  index: number;
  text: string;
  hitId: number;
  state: LyricState;
  tick?: number;
  ms?: number;
  frame?: number;
}

interface EncoreMeta {
  id: number;
  number: number;
  cards: LyricCard[];
}

export interface EngineOptions {
  /** Tempo assumed before the first declaration; defaults to 120 qpm. */
  initialBpm?: number;
  /** Display frame rate used to place lyric cards; defaults to 24 fps. */
  framesPerSecond?: number;
}

export class TempoEngine {
  private readonly initialBpm: number;
  private readonly fps: number;
  private points: TempoPoint[] = [];
  private lastTempoTick = 0;
  private lastBpm: number;
  private lastMs = 0;

  private hits = new HitHeap();
  private resolved: ResolvedRecord[] = [];
  private hitSeq = 0;
  private settledTick = Number.NEGATIVE_INFINITY;

  private done = false;

  // --- Projection subtitles -------------------------------------------------
  private cards: LyricCard[] = [];
  private readonly encores: EncoreMeta[] = [];
  private readonly cardsByHitId = new Map<number, LyricCard[]>();

  /**
   * Hit-id bookkeeping is activated by the first encore record. Scores without
   * lyrics (e.g. the 1.2M-event throughput benchmark) pay nothing for it.
   */
  private hitIndexActive = false;
  private readonly settledHitById = new Map<number, { tick: number; ms: number }>();
  private readonly declaredHitIds = new Set<number>();

  private lyricsView: readonly ProjectedLyric[] | null = null;
  private pendingView: readonly PendingLyric[] | null = null;
  private encoresView: readonly EncoreHandoff[] | null = null;
  private cardsDirty = false;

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
    this.fps = assertFrameRate(opts.framesPerSecond ?? DEFAULT_FPS);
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

  get framesPerSecond(): number {
    return this.fps;
  }

  /** Apply already-complete score records. */
  apply(events: readonly ScoreEvent[]): void {
    for (let i = 0; i < events.length; i++) this.applyOne(events[i]);
  }

  private applyOne(ev: ScoreEvent): void {
    if (this.done) throw new Error('cannot apply events after end()');
    if (ev.kind === 'tempo') {
      this.addTempo(ev);
    } else if (ev.kind === 'hit') {
      this.addHit(ev);
    } else {
      this.addEncore(ev);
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
    if (this.hitIndexActive) {
      this.declaredHitIds.add(ev.id);
      const waiting = this.cardsByHitId.get(ev.id);
      if (waiting) {
        for (const card of waiting) {
          if (card.state === 'awaiting-hit') card.state = 'awaiting-tempo';
        }
        this.cardsDirty = true;
      }
    }
    this.settleResolvable();
  }

  private addEncore(ev: EncoreEvent): void {
    if (this.encores.some((e) => e.id === ev.id)) {
      throw new Error(`duplicate encore id ${ev.id}`);
    }
    this.ensureHitIndex();
    const meta: EncoreMeta = { id: ev.id, number: ev.number, cards: [] };
    ev.lyrics.forEach((spec, index) => {
      const card: LyricCard = {
        encoreId: ev.id,
        encoreNumber: ev.number,
        index,
        text: spec.text,
        hitId: spec.hitId,
        state: 'awaiting-hit',
      };
      const settled = this.settledHitById.get(spec.hitId);
      if (settled) {
        this.projectCard(card, settled.tick, settled.ms);
      } else {
        // A declared-but-unsettled hit is waiting for the tempo grid to reach
        // its tick; an undeclared hit has not arrived yet.
        card.state = this.declaredHitIds.has(spec.hitId)
          ? 'awaiting-tempo'
          : 'awaiting-hit';
        let list = this.cardsByHitId.get(spec.hitId);
        if (!list) {
          list = [];
          this.cardsByHitId.set(spec.hitId, list);
        }
        list.push(card);
      }
      meta.cards.push(card);
      this.cards.push(card);
    });
    this.encores.push(meta);
    this.cardsDirty = true;
  }

  /** Lazily build the id → hit maps the first time an encore is applied. */
  private ensureHitIndex(): void {
    if (this.hitIndexActive) return;
    this.hitIndexActive = true;
    for (const r of this.resolved) {
      this.settledHitById.set(r.id, { tick: r.tick, ms: r.ms });
      this.declaredHitIds.add(r.id);
    }
    for (const id of this.hits.pendingIds()) this.declaredHitIds.add(id);
  }

  private projectCard(card: LyricCard, tick: number, ms: number): void {
    card.state = 'projected';
    card.tick = tick;
    card.ms = ms;
    card.frame = frameAtMs(ms, this.fps);
    this.cardsDirty = true;
  }

  private projectCardsFor(hitId: number, tick: number, ms: number): void {
    const list = this.cardsByHitId.get(hitId);
    if (!list) return;
    for (const card of list) {
      if (card.state !== 'projected') this.projectCard(card, tick, ms);
    }
    this.cardsByHitId.delete(hitId);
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
      const ms = this.timeAtTick(top.tick);
      this.resolved.push({ seq: top.seq, id: top.id, tick: top.tick, ms });
      this.hitsDirty = true;
      if (this.hitIndexActive) {
        this.settledHitById.set(top.id, { tick: top.tick, ms });
        this.projectCardsFor(top.id, top.tick, ms);
      }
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
    // Any card whose hit never appeared is permanently missing; it stays in
    // the handoff list as paused rather than being silently dropped.
    for (const card of this.cards) {
      if (card.state === 'projected') continue;
      const settled = this.settledHitById.get(card.hitId);
      if (settled) this.projectCard(card, settled.tick, settled.ms);
      else card.state = 'missing-hit';
    }
    this.cardsDirty = true;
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

  /** Projected subtitle cards in playback order: (ms, encore, line). */
  projectedLyrics(): readonly ProjectedLyric[] {
    if (this.lyricsView === null || this.cardsDirty) {
      const out: ProjectedLyric[] = [];
      for (const c of this.cards) {
        if (c.state !== 'projected') continue;
        out.push({
          encoreId: c.encoreId,
          encoreNumber: c.encoreNumber,
          index: c.index,
          text: c.text,
          hitId: c.hitId,
          tick: c.tick!,
          ms: c.ms!,
          frame: c.frame!,
        });
      }
      out.sort(
        (a, b) =>
          a.ms - b.ms ||
          a.encoreNumber - b.encoreNumber ||
          a.index - b.index ||
          a.encoreId - b.encoreId,
      );
      this.lyricsView = Object.freeze(out);
      this.pendingView = null;
      this.encoresView = null;
      this.cardsDirty = false;
    }
    return this.lyricsView;
  }

  /** Cards paused behind a missing tempo or missing hit, in encore order. */
  pendingLyrics(): readonly PendingLyric[] {
    this.projectedLyrics();
    if (this.pendingView === null) {
      const out: PendingLyric[] = [];
      for (const e of this.sortedEncores()) {
        for (const c of e.cards) {
          if (c.state === 'projected') continue;
          out.push({
            encoreId: c.encoreId,
            encoreNumber: c.encoreNumber,
            index: c.index,
            text: c.text,
            hitId: c.hitId,
            state: c.state as Exclude<LyricState, 'projected'>,
          });
        }
      }
      this.pendingView = Object.freeze(out);
    }
    return this.pendingView;
  }

  /** Handoff-able encore list: every card, projected or paused, in order. */
  handoffEncores(): readonly EncoreHandoff[] {
    this.projectedLyrics();
    if (this.encoresView === null) {
      const out: EncoreHandoff[] = this.sortedEncores().map((e) => {
        let projectedCount = 0;
        const cards: HandoffCard[] = e.cards.map((c) => {
          const base: HandoffCard = {
            index: c.index,
            text: c.text,
            hitId: c.hitId,
            state: c.state,
          };
          if (c.state === 'projected') {
            projectedCount++;
            base.tick = c.tick;
            base.ms = c.ms;
            base.frame = c.frame;
          }
          return base;
        });
        return {
          encoreId: e.id,
          number: e.number,
          cardCount: e.cards.length,
          projectedCount,
          pendingCount: e.cards.length - projectedCount,
          cards,
        };
      });
      this.encoresView = Object.freeze(out);
    }
    return this.encoresView;
  }

  /** Encore records ordered by encore number, ties broken by arrival. */
  private sortedEncores(): EncoreMeta[] {
    // Array.prototype.sort is stable; a copy keeps arrival order on ties.
    return this.encores.slice().sort((a, b) => a.number - b.number);
  }

  snapshot(bytesConsumed: number): Snapshot {
    const lyrics = this.projectedLyrics();
    const pendingLyrics = this.pendingLyrics();
    return {
      points: this.tempoPoints(),
      hits: this.resolvedHits(),
      lyrics,
      pendingLyrics,
      encores: this.handoffEncores(),
      done: this.done,
      bytesConsumed,
      tempoCount: this.points.length,
      hitCount: this.hitSeq,
      lyricCount: this.cards.length,
      pendingLyricCount: pendingLyrics.length,
      framesPerSecond: this.fps,
    };
  }
}
