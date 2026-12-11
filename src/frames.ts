/**
 * Frame math for projection subtitles.
 *
 * A "frame" is a 0-based film/display frame index. Frame `k` covers song time
 * [k/fps, (k+1)/fps). A lyric lands on the frame that contains its final
 * playback instant; comparisons elsewhere allow a ±1 frame tolerance, but the
 * floor gives a single canonical answer.
 */

export const DEFAULT_FPS = 24;

export function assertFrameRate(fps: number): number {
  if (typeof fps !== 'number' || !Number.isFinite(fps) || fps <= 0) {
    throw new Error('framesPerSecond must be a positive finite number');
  }
  return fps;
}

/** 0-based frame containing `ms`. */
export function frameAtMs(ms: number, fps: number = DEFAULT_FPS): number {
  if (!(ms >= 0)) throw new Error('ms must be non-negative');
  return Math.floor((ms * assertFrameRate(fps)) / 1000);
}

/** Wall-clock start (ms) of frame `frame`. */
export function msAtFrame(frame: number, fps: number = DEFAULT_FPS): number {
  if (!Number.isSafeInteger(frame) || frame < 0) {
    throw new Error('frame must be a non-negative safe integer');
  }
  return (frame * 1000) / assertFrameRate(fps);
}
