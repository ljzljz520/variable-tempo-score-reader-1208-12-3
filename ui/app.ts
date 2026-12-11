/// <reference lib="dom" />
/**
 * Browser entry for the streaming stand. Reading logic lives in ../src and
 * ../ui/view-model; this file wires transport, the AudioContext clock, and DOM.
 */
import { StreamStand } from '../src/stream.ts';
import { PlaybackClock } from '../src/clock.ts';
import { buildView, type StandView, type ClockLike } from './view-model.ts';

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
};
const refs = {
  tempoBody: el<HTMLTableSectionElement>('tempo-body'),
  hitBody: el<HTMLTableSectionElement>('hit-body'),
  lyricBody: el<HTMLTableSectionElement>('lyric-body'),
  handoffBody: el<HTMLTableSectionElement>('handoff-body'),
  badge: el('position-badge'),
  badgeBeat: el('badge-beat'),
  badgeTime: el('badge-time'),
  badgeFrame: el('badge-frame'),
  projText: el('proj-text'),
  projMeta: el('proj-meta'),
  projFrame: el('proj-frame'),
  projNextText: el('proj-next-text'),
  projNextMeta: el('proj-next-meta'),
  state: el('state-pill'),
  bytes: el('metric-bytes'),
  tempos: el('metric-tempos'),
  hits: el('metric-hits'),
  lyrics: el('metric-lyrics'),
  pending: el('metric-pending'),
  buffered: el('metric-buffered'),
  score: el<HTMLTextAreaElement>('score-input'),
  chunkBytes: el('metric-chunk'),
  scrub: el<HTMLInputElement>('scrub'),
};

type UiState = 'idle' | 'streaming' | 'playing' | 'paused' | 'done' | 'cut';

const FPS = 24;

let stand = new StreamStand({ initialBpm: 120, framesPerSecond: FPS });
let clock: PlaybackClock | null = null;
let audio: AudioContext | null = null;
let state: UiState = 'idle';
let queue: Uint8Array | null = null;
let cursor = 0;
let chunkSize = 65536;
let feeding = false;
let raf = 0;

const SAMPLE_SCORE = [
  '{"kind":"tempo","id":1,"tick":0,"bpm":120}',
  '{"kind":"tempo","id":2,"tick":12,"bpm":90}',
  '{"kind":"tempo","id":3,"tick":30,"bpm":180}',
  '{"kind":"tempo","id":4,"tick":48,"bpm":60}',
  '{"kind":"hit","id":101,"tick":6}',
  '{"kind":"hit","id":102,"tick":12}',
  '{"kind":"hit","id":103,"tick":21}',
  '{"kind":"hit","id":901,"tick":24}',
  '{"kind":"hit","id":902,"tick":24}',
  '{"kind":"hit","id":104,"tick":33}',
  '{"kind":"hit","id":105,"tick":42}',
  '{"kind":"hit","id":106,"tick":48}',
  '{"kind":"hit","id":107,"tick":57}',
  '{"kind":"encore","id":601,"number":1,"lyrics":[{"text":"返场 · 同一句歌词","hitId":101},{"text":"返场 · 同一句歌词","hitId":102},{"text":"返场 · 同一句歌词","hitId":103}]}',
  '{"kind":"encore","id":602,"number":2,"lyrics":[{"text":"返场 · 同一句歌词","hitId":901},{"text":"返场 · 同一句歌词","hitId":104},{"text":"返场 · 同一句歌词","hitId":105},{"text":"返场 · 同一句歌词","hitId":106}]}',
  '{"kind":"encore","id":603,"number":3,"lyrics":[{"text":"返场 · 同一句歌词","hitId":902},{"text":"返场 · 同一句歌词","hitId":107}]}',
].join('\n') + '\n';

const LATE_TEMPO_LINE = '{"kind":"tempo","id":4,"tick":48,"bpm":60}';

/**
 * The signed show minus the final tempo. The director jumps into encore 2 with
 * this body and keeps the stream open; the late tempo is streamed in later.
 */
const PARTIAL_SCORE = SAMPLE_SCORE.split('\n')
  .filter((l) => l.length > 0 && !l.includes('"kind":"tempo","id":4'))
  .join('\n') + '\n';

const frozenClock: ClockLike = { songMs: 0, tick: 0 };
let rehearsalOpen = false;

function audioMs(): number {
  // Wall-clock is the transport timeline; the AudioContext only carries
  // sound. This keeps pause/resume exact even while the context is suspended.
  return performance.now();
}

function ensureAudio(): AudioContext | null {
  try {
    if (!audio) audio = new AudioContext();
    return audio;
  } catch {
    return null;
  }
}

function resetAll(): void {
  stand = new StreamStand({ initialBpm: 120, framesPerSecond: FPS });
  clock = null;
  queue = null;
  cursor = 0;
  feeding = false;
  rehearsalOpen = false;
  state = 'idle';
  if (audio) void audio.close();
  audio = null;
  refs.scrub.value = '0';
  render();
}

function beginStream(bytes: Uint8Array, size: number): void {
  queue = bytes;
  cursor = 0;
  chunkSize = Math.max(1, size);
  state = 'streaming';
  feeding = true;
  render();
  feedMore();
}

function feedMore(): void {
  if (!feeding || !queue) return;
  if (state === 'paused') return; // paused input must not advance
  const end = Math.min(queue.length, cursor + chunkSize);
  stand.pushBytes(queue.subarray(cursor, end));
  cursor = end;
  render();
  if (cursor < queue.length) {
    setTimeout(feedMore, 12);
  } else {
    stand.end();
    feeding = false;
    clock = new PlaybackClock(stand.engine, 0, { now: audioMs });
    state = 'playing';
    render();
  }
}

function playPause(): void {
  if (state === 'streaming' || state === 'playing') {
    if (state === 'playing' && clock) {
      clock.pause(audioMs());
      if (audio) void audio.suspend();
    }
    state = 'paused';
  } else if (state === 'paused') {
    if (clock) {
      clock.resume(audioMs());
      if (audio) void audio.resume();
    }
    state = feeding ? 'streaming' : 'playing';
    if (feeding) feedMore();
  }
  render();
}

function startFromInput(size: number, body = refs.score.value): void {
  ensureAudio();
  if (audio && audio.state === 'suspended') void audio.resume();
  resetAll();
  const bytes = new TextEncoder().encode(body);
  beginStream(bytes, size);
}

/** Demonstrates recovery: cut the byte stream, render it, then resume. */
function cutAndResumeAt(fraction: number): void {
  ensureAudio();
  resetAll();
  const bytes = new TextEncoder().encode(refs.score.value);
  const cut = Math.max(0, Math.min(bytes.length, Math.floor(bytes.length * fraction)));
  stand.pushBytes(bytes.subarray(0, cut));
  state = 'cut';
  render();
  // Resume the remaining bytes on the next frame.
  setTimeout(() => {
    stand.pushBytes(bytes.subarray(cut));
    stand.end();
    clock = new PlaybackClock(stand.engine, 0, { now: audioMs });
    state = 'playing';
    render();
  }, 250);
}

/**
 * Rehearsal: jump straight into the second encore with the late tempo missing.
 * The stream stays OPEN (not ended), so hits past the last received tempo are
 * still unsettled and their cards stay paused instead of resolving early.
 */
function jumpToEncore2(): void {
  ensureAudio();
  if (audio && audio.state === 'suspended') void audio.resume();
  resetAll();
  rehearsalOpen = true;
  refs.score.value = PARTIAL_SCORE;
  stand.pushBytes(new TextEncoder().encode(PARTIAL_SCORE));
  cursor = PARTIAL_SCORE.length;
  const snap = stand.snapshot();
  const encore2 = snap.lyrics.find((l) => l.encoreNumber === 2);
  clock = new PlaybackClock(stand.engine, encore2 ? encore2.ms : 0, { now: audioMs });
  clock.pause(audioMs());
  state = 'paused';
  render();
}

/**
 * The late tempo arrives mid-show. Streaming one more complete record on the
 * still-open stream unlocks ONLY the cards whose hits had not yet settled;
 * already-projected cards keep their frames. Then the show is closed.
 */
function dropLateTempo(): void {
  if (!rehearsalOpen) return;
  rehearsalOpen = false;
  stand.pushBytes(new TextEncoder().encode(LATE_TEMPO_LINE + '\n'));
  stand.end();
  refs.score.value = SAMPLE_SCORE;
  cursor = SAMPLE_SCORE.length;
  const songMs = clock ? clock.songMs : 0;
  clock = new PlaybackClock(stand.engine, songMs, { now: audioMs });
  if (state === 'paused' || state === 'cut') clock.pause(audioMs());
  else state = 'playing';
  render();
}

function render(): void {
  const snap = stand.snapshot();
  const view: StandView = buildView(snap, clock ?? frozenClock, state, stand.bufferedBytes);
  refs.badgeBeat.textContent = `拍 ${view.cursorBeat}`;
  refs.badgeTime.textContent = view.cursorTime;
  refs.badgeFrame.textContent = view.cursorFrame;
  refs.badge.dataset['state'] = state;
  refs.state.textContent = state;
  refs.state.dataset['state'] = state;
  refs.bytes.textContent = String(snap.bytesConsumed);
  refs.tempos.textContent = String(view.tempoCount);
  refs.hits.textContent = String(view.hitCount);
  refs.lyrics.textContent = String(view.lyricCount);
  refs.pending.textContent = String(view.pendingCount);
  refs.buffered.textContent = String(view.bufferedBytes);
  refs.chunkBytes.textContent = String(cursor);

  if (view.active) {
    refs.projText.textContent = view.active.text;
    refs.projMeta.textContent =
      `第 ${view.active.encoreNumber} 次返场 · 词序 ${view.active.index + 1} · ` +
      `落帧 ${view.active.frameLabel} · 拍 ${view.active.beatLabel}`;
  } else {
    refs.projText.textContent = '—';
    refs.projMeta.textContent = '尚未到第一张词卡';
  }
  refs.projFrame.textContent = view.cursorFrame;
  if (view.next) {
    const delta = view.nextInFrames ?? 0;
    refs.projNextText.textContent = view.next.text;
    refs.projNextMeta.textContent =
      `${view.next.frameLabel} · ${view.next.timeLabel} · 还有 ${delta} 帧`;
  } else {
    refs.projNextText.textContent = '—';
    refs.projNextMeta.textContent = '已无后续词卡';
  }

  paintRows(refs.tempoBody, view.tempos, (r) => [
    [`拍 ${r.beatLabel}`, true],
    [r.timeLabel, true],
    [r.bpmLabel, false],
  ]);
  paintRows(refs.hitBody, view.hits, (r) => [
    [`拍 ${r.beatLabel}`, true],
    [r.timeLabel, true],
    [`#${r.id}`, false],
  ]);
  paintRows(
    refs.lyricBody,
    view.lyrics,
    (r) => [
      [`返 ${r.encoreNumber}`, false],
      [`${r.index + 1}`, true],
      [r.text, false],
      [`拍 ${r.beatLabel}`, true],
      [r.frameLabel, true],
      [r.timeLabel, true],
    ],
    (r) => r.active,
  );
  paintHandoff(view);
}

/** [text, numeric] per cell; rendered with textContent (no HTML injection). */
type Cell = [string, boolean];

function paintRows<T extends object>(
  body: HTMLTableSectionElement,
  rows: T[],
  cells: (r: T) => Cell[],
  isActive: (r: T) => boolean = () => false,
): void {
  const frag = document.createDocumentFragment();
  for (const r of rows) {
    const tr = document.createElement('tr');
    if (isActive(r)) tr.className = 'active';
    for (const [text, numeric] of cells(r)) {
      const td = document.createElement('td');
      if (numeric) td.className = 'num';
      td.textContent = text;
      tr.append(td);
    }
    frag.append(tr);
  }
  body.replaceChildren(frag);
}

function paintHandoff(view: StandView): void {
  const frag = document.createDocumentFragment();
  for (const e of view.handoff) {
    const header = document.createElement('tr');
    header.className = e.ready ? 'encore-ready' : 'encore-blocked';
    const cells: Cell[] = [
      [`返 ${e.number}`, false],
      [`${e.projectedCount}/${e.cardCount}`, true],
      [e.ready ? '可交接' : `暂停 ${e.pendingCount} 张`, false],
    ];
    for (const [text, numeric] of cells) {
      const td = document.createElement('td');
      if (numeric) td.className = 'num';
      td.textContent = text;
      header.append(td);
    }
    frag.append(header);
    for (const c of e.cards) {
      const tr = document.createElement('tr');
      const order = document.createElement('td');
      order.textContent = `${e.number}.${c.index + 1}`;
      const text = document.createElement('td');
      text.textContent = c.text;
      const frame = document.createElement('td');
      frame.className = 'num';
      frame.textContent = c.frameLabel;
      const time = document.createElement('td');
      time.textContent = c.timeLabel;
      const st = document.createElement('td');
      st.textContent = c.state;
      st.className = `state-${c.state}`;
      tr.append(order, text, frame, time, st);
      frag.append(tr);
    }
  }
  refs.handoffBody.replaceChildren(frag);
}

function loop(): void {
  if (state === 'playing') render();
  raf = requestAnimationFrame(loop);
}

refs.scrub.addEventListener('input', () => {
  if (!clock) return;
  const fraction = Number(refs.scrub.value) / 1000;
  if (state === 'playing') {
    clock.pause(audioMs());
    if (audio) void audio.suspend();
    state = 'paused';
  }
  clock.seekSong(Math.max(0, clock.songMs * fraction));
  render();
});

el('btn-start').addEventListener('click', () =>
  startFromInput(Number(el<HTMLInputElement>('chunk-size').value)),
);
el('btn-fast').addEventListener('click', () => startFromInput(1_000_000));
el('btn-pause').addEventListener('click', playPause);
el('btn-reset').addEventListener('click', resetAll);
el('btn-cut').addEventListener('click', () => {
  const frac = Number(el<HTMLInputElement>('cut-fraction').value) / 100;
  cutAndResumeAt(frac);
});
el('btn-jump-encore2').addEventListener('click', jumpToEncore2);
el('btn-drop-tempo').addEventListener('click', dropLateTempo);
refs.scrub.value = '0';
refs.score.value = SAMPLE_SCORE;
render();
raf = requestAnimationFrame(loop);
