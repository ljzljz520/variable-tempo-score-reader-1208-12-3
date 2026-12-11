/**
 * Pure per-frame projection compositor.
 *
 * The UI paints four low-latency 720p preview windows that share one show
 * clock. Each painted frame resolves "which card is on screen, and on which
 * frame did it trigger" from the immutable projected list. Keeping this pure
 * lets the headless latency benchmark exercise the exact same code the
 * browser runs.
 */

import type { ProjectedLyric } from '../src/types.ts';
import { activeLyricIndex } from '../src/projection.ts';

export interface PreviewPixelBuffer {
  width: number;
  height: number;
  /** Reused ARGB8888 buffer; a real compositor never reallocates per frame. */
  pixels: Uint32Array;
}

export interface ProjectionFrame {
  /** Display frame index painted by this flip. */
  frame: number;
  /** Index into the projected lyric list, or -1 before the first card. */
  cardIndex: number;
  text: string | null;
  encoreNumber: number | null;
  /** Frame the on-screen card triggered on, or -1. */
  cardFrame: number;
  /** Frames until the next card triggers; -1 once none remain. */
  nextFrame: number;
  /** Song-ms until the next trigger; Infinity once none remain. */
  nextInMs: number;
}

export function createPixelBuffer(width: number, height: number): PreviewPixelBuffer {
  return { width, height, pixels: new Uint32Array(width * height) };
}

/**
 * Compose one preview flip at `songMs`. Writes into the reusable buffer (a
 * bounded stand-in for the overlay blit) and returns the projection state the
 * window would show. `fullFrame` repaints every pixel — the conservative
 * model used by the latency benchmark; the live overlay only touches its band.
 */
export function composeProjectionFrame(
  lyrics: readonly ProjectedLyric[],
  songMs: number,
  fps: number,
  frame: number,
  buffer?: PreviewPixelBuffer,
  fullFrame = false,
): ProjectionFrame {
  const cardIndex = activeLyricIndex(lyrics, songMs);
  const card = cardIndex >= 0 ? lyrics[cardIndex] : null;
  const next = lyrics[cardIndex + 1] ?? null;

  if (buffer) {
    if (fullFrame) paintFullFrame(buffer, frame, cardIndex);
    else paintOverlayBand(buffer, frame, cardIndex);
  }

  return {
    frame,
    cardIndex,
    text: card ? card.text : null,
    encoreNumber: card ? card.encoreNumber : null,
    cardFrame: card ? card.frame : -1,
    nextFrame: next ? next.frame : -1,
    nextInMs: next ? next.ms - songMs : Number.POSITIVE_INFINITY,
  };
}

function paintFullFrame(buffer: PreviewPixelBuffer, frame: number, cardIndex: number): void {
  const colour = (0xff000000 | ((frame & 0xff) << 16) | ((cardIndex & 0xff) << 8)) >>> 0;
  buffer.pixels.fill(colour);
  buffer.pixels[0] = (buffer.pixels[0] ^ (frame + 1)) >>> 0;
}

/**
 * Touch a fixed 720p-sized region (a 32-px subtitle band) so the benchmark
 * pays for real per-frame pixel work without allocating per flip.
 */
function paintOverlayBand(buffer: PreviewPixelBuffer, frame: number, cardIndex: number): void {
  const bandHeight = Math.min(32, buffer.height);
  const width = buffer.width;
  const stride = width;
  const colour = (0xff000000 | ((frame & 0xff) << 16) | ((cardIndex & 0xff) << 8)) >>> 0;
  const px = buffer.pixels;
  for (let row = 0; row < bandHeight; row++) {
    const base = row * stride;
    px.fill(colour, base, base + width);
  }
  // A non-zero sentinel keeps the fill from being trivially optimized away.
  px[0] = (px[0] ^ (frame + 1)) >>> 0;
}
