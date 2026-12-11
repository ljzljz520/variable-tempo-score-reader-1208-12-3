/**
 * Incremental NDJSON reader. A record is applied only once its terminating
 * newline has been received, so a cut through the middle of a tempo command
 * (tempo declaration, cumulative tick, same-beat event id, or an encore's
 * lyric card) yields nothing until the remaining bytes arrive.
 */

import type { EncoreEvent, LyricSpec, ScoreEvent } from './types.ts';

export class NdjsonStream {
  private tail = '';
  private records = 0;

  /** Feed an arbitrary text chunk; returns every record completed by it. */
  push(chunk: string): ScoreEvent[] {
    this.tail += chunk;
    const out: ScoreEvent[] = [];
    let start = 0;
    for (;;) {
      const nl = this.tail.indexOf('\n', start);
      if (nl === -1) break;
      const line = this.tail.slice(start, nl).trim();
      if (line.length > 0) {
        out.push(parseScoreLine(line));
        this.records++;
      }
      start = nl + 1;
    }
    if (start > 0) this.tail = this.tail.slice(start);
    return out;
  }

  /** Close the stream; parses a trailing record without a final newline. */
  end(): ScoreEvent[] {
    const out: ScoreEvent[] = [];
    const line = this.tail.trim();
    if (line.length > 0) {
      out.push(parseScoreLine(line));
      this.records++;
    }
    this.tail = '';
    return out;
  }

  /** Bytes (code units) currently held back from an incomplete record. */
  get bufferedBytes(): number {
    return this.tail.length;
  }

  get completeRecords(): number {
    return this.records;
  }
}

/** Parse and validate one complete score record. */
export function parseScoreLine(line: string): ScoreEvent {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch (err) {
    throw new Error(`malformed score record: ${(err as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('score record must be a JSON object');
  }
  const o = raw as Record<string, unknown>;
  const kind = o['kind'];
  if (kind === 'tempo') {
    return {
      kind: 'tempo',
      id: intField(o, 'id', 'tempo'),
      tick: tickField(o),
      bpm: bpmField(o),
    };
  }
  if (kind === 'hit') {
    return {
      kind: 'hit',
      id: intField(o, 'id', 'hit'),
      tick: tickField(o),
    };
  }
  if (kind === 'encore') {
    return parseEncore(o);
  }
  throw new Error(`unknown score record kind: ${String(kind)}`);
}

function parseEncore(o: Record<string, unknown>): EncoreEvent {
  const id = intField(o, 'id', 'encore');
  const number = intField(o, 'number', 'encore');
  if (number < 1) throw new Error('encore.number must be >= 1');
  const rawLyrics = o['lyrics'];
  if (!Array.isArray(rawLyrics)) {
    throw new Error('encore.lyrics must be an array');
  }
  const lyrics: LyricSpec[] = rawLyrics.map((item, i) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`encore.lyrics[${i}] must be a JSON object`);
    }
    const l = item as Record<string, unknown>;
    const text = l['text'];
    if (typeof text !== 'string') {
      throw new Error(`encore.lyrics[${i}].text must be a string`);
    }
    return { text, hitId: intField(l, 'hitId', `encore.lyrics[${i}]`) };
  });
  return { kind: 'encore', id, number, lyrics };
}

function intField(o: Record<string, unknown>, name: string, kind: string): number {
  const v = o[name];
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) {
    throw new Error(`${kind}.${name} must be a safe integer`);
  }
  return v;
}

function tickField(o: Record<string, unknown>): number {
  const v = intField(o, 'tick', String(o['kind']));
  if (v < 0) throw new Error('tick must be non-negative');
  return v;
}

function bpmField(o: Record<string, unknown>): number {
  const v = o['bpm'];
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new Error('tempo.bpm must be a positive finite number');
  }
  return v;
}
