/**
 * Pure projection selectors. Kept DOM-free so headless tests and the UI share
 * exactly one definition of "which card is on screen" and "which frame does a
 * card land on".
 */

import type { ProjectedLyric } from './types.ts';
import { frameAtMs } from './frames.ts';

/**
 * Index of the card on screen at `songMs`: the last projected card whose
 * landing instant is at or before the cursor, or -1 before the first card.
 * `lyrics` must be the engine's canonical (ms, encore, line) order.
 */
export function activeLyricIndex(
  lyrics: readonly ProjectedLyric[],
  songMs: number,
): number {
  let lo = 0;
  let hi = lyrics.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lyrics[mid].ms <= songMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** Index of the card displayed on `frame` (0-based), or -1 before the first. */
export function activeLyricIndexAtFrame(
  lyrics: readonly ProjectedLyric[],
  frame: number,
): number {
  let lo = 0;
  let hi = lyrics.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lyrics[mid].frame <= frame) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** Frame sequence in which subtitles trigger, in playback order. */
export function frameSequence(
  lyrics: readonly ProjectedLyric[],
): number[] {
  return lyrics.map((l) => l.frame);
}

/** Frame a card pinned to `tick` would land on, computed independently. */
export function frameOfMs(ms: number, framesPerSecond: number): number {
  return frameAtMs(ms, framesPerSecond);
}
