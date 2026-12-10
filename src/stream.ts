/**
 * Byte-level streaming stand: UTF-8 chunks → text → complete NDJSON
 * records → tempo engine.
 *
 * `pushBytes` may be called at ANY byte offset, including mid multi-byte
 * UTF-8 sequences and mid record. Bytes held in the tail never reach the
 * engine, so an unfinished tempo command cannot move a settled beat.
 */

import { NdjsonStream } from './ndjson.ts';
import { TempoEngine, type EngineOptions } from './engine.ts';
import type { ScoreEvent, Snapshot } from './types.ts';

export class StreamStand {
  readonly engine: TempoEngine;
  private readonly decoder: TextDecoder;
  private readonly nd = new NdjsonStream();
  private consumed = 0;
  private finished = false;

  constructor(opts: EngineOptions = {}) {
    this.engine = new TempoEngine(opts);
    this.decoder = new TextDecoder('utf-8', { fatal: true });
  }

  /** Feed an arbitrary byte slice. Safe at every offset. */
  pushBytes(bytes: Uint8Array): void {
    if (this.finished) throw new Error('pushBytes after end()');
    this.consumed += bytes.byteLength;
    let text: string;
    try {
      text = this.decoder.decode(bytes, { stream: true });
    } catch {
      throw new Error('stream contained invalid UTF-8');
    }
    this.applyRecords(this.nd.push(text));
  }

  /** Flush the decoder, the trailing record, then freeze the grid. */
  end(): void {
    if (this.finished) return;
    let tail: string;
    try {
      tail = this.decoder.decode();
    } catch {
      throw new Error('stream contained invalid UTF-8');
    }
    this.applyRecords(this.nd.push(tail));
    this.applyRecords(this.nd.end());
    this.engine.end();
    this.finished = true;
  }

  private applyRecords(events: ScoreEvent[]): void {
    if (events.length > 0) this.engine.apply(events);
  }

  get complete(): boolean {
    return this.finished;
  }

  /** Bytes held back in an incomplete record / partial UTF-8 sequence. */
  get bufferedBytes(): number {
    return this.nd.bufferedBytes;
  }

  snapshot(): Snapshot {
    return this.engine.snapshot(this.consumed);
  }
}

/** Whole-score path: identical engine, one byte slice, then end(). */
export function readWhole(score: string, opts: EngineOptions = {}): Snapshot {
  const stand = new StreamStand(opts);
  const bytes = new TextEncoder().encode(score);
  stand.pushBytes(bytes);
  stand.end();
  return stand.snapshot();
}
