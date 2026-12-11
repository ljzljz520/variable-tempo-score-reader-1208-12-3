// End-to-end UI check. Starts the dev server, drives Chromium, verifies the
// three read paths agree and that pause freezes both cursor and input.
//
// Usage: node scripts/e2e.mjs
// Requires a Chromium that Playwright can launch. On minimal images set
// PLAYWRIGHT_LIB_DIR to the directory holding the browser's shared libs.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('playwright is not installed; run `npm i -D playwright` first');
  process.exit(2);
}

const PORT = 5199;
const server = spawn(
  process.execPath,
  ['--no-warnings', new URL('./serve.mjs', import.meta.url).pathname, '--port', String(PORT)],
  { stdio: ['ignore', 'pipe', 'inherit'] },
);
await once(server.stdout, 'data');

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const failures = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => failures.push(`pageerror: ${e.message}`));
  const base = `http://127.0.0.1:${PORT}/`;
  await page.goto(base, { waitUntil: 'load' });

  const rows = (tb) =>
    page.$$eval(`${tb} tr`, (rs) =>
      rs.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent).join(' | ')),
    );
  const waitDone = () =>
    page.waitForFunction(
      () =>
        document.querySelector('#state-pill').textContent === 'playing' &&
        document.querySelectorAll('#hit-body tr').length === 9,
      undefined,
      { timeout: 15_000 },
    );

  await page.click('#btn-fast');
  await waitDone();
  const wholeTempo = await rows('#tempo-body');
  const wholeHits = await rows('#hit-body');

  await page.fill('#chunk-size', '17');
  await page.click('#btn-start');
  await waitDone();
  const chunkTempo = await rows('#tempo-body');
  const chunkHits = await rows('#hit-body');
  const chunkLyrics = await rows('#lyric-body');

  await page.click('#btn-cut');
  await waitDone();
  const cutTempo = await rows('#tempo-body');
  const cutHits = await rows('#hit-body');
  const cutLyrics = await rows('#lyric-body');

  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (!eq(wholeTempo, chunkTempo)) failures.push('tempo rows differ: whole vs chunked');
  if (!eq(wholeTempo, cutTempo)) failures.push('tempo rows differ: whole vs cut/resume');
  if (!eq(wholeHits, chunkHits)) failures.push('hit rows differ: whole vs chunked');
  if (!eq(wholeHits, cutHits)) failures.push('hit rows differ: whole vs cut/resume');

  const concurrent = wholeHits.filter((h) => h.includes('#901') || h.includes('#902'));
  if (concurrent.length !== 2) failures.push('concurrent same-beat pair missing');
  if (concurrent[0]?.split('|')[1]?.trim() !== concurrent[1]?.split('|')[1]?.trim()) {
    failures.push('concurrent pair resolve to different times');
  }

  // Projection: the four 720p preview windows share one show clock. Each lyric
  // row is (返场 | 词序 | 词卡 | 拍号 | 落帧 | 真实时刻). Whole vs chunked vs
  // cut/resume must agree on every landing frame.
  const wholeLyrics = await rows('#lyric-body');
  if (wholeLyrics.length === 0) failures.push('no lyric rows painted');
  const frameOf = (r) => r.split('|')[4]?.trim();
  const keyOf = (r) => `${r.split('|')[0]?.trim()}#${r.split('|')[1]?.trim()}`;
  const framesOf = (rs) => rs.map((r) => `${keyOf(r)}=${frameOf(r)}`);
  if (!eq(framesOf(wholeLyrics), framesOf(chunkLyrics))) {
    failures.push('subtitle frames differ: whole vs chunked');
  }
  if (!eq(framesOf(wholeLyrics), framesOf(cutLyrics))) {
    failures.push('subtitle frames differ: whole vs cut/resume');
  }
  // Handoff list: three encores in number order, all cards present.
  const handoff = await rows('#handoff-body');
  const handoffNumbers = [
    ...new Set(
      handoff
        .map((r) => r.split('|')[0]?.trim())
        .filter((v) => v && v.startsWith('返')),
    ),
  ];
  if (!eq(handoffNumbers, ['返 1', '返 2', '返 3'])) {
    failures.push(`handoff encores not in number order: ${handoffNumbers.join(',')}`);
  }

  // Rehearsal: jump into encore 2 with the late tempo missing, then stream it.
  await page.click('#btn-jump-encore2');
  await page.waitForFunction(
    () => document.querySelector('#state-pill').textContent === 'paused',
    undefined,
    { timeout: 10_000 },
  );
  const blocked = await page.$$eval('#handoff-body tr.encore-blocked', (rs) => rs.length);
  const pendingBefore = Number(await page.textContent('#metric-pending'));
  if (blocked === 0) failures.push('jump to encore 2 did not block any encore');
  if (!(pendingBefore > 0)) failures.push('jump to encore 2 did not pause any card');

  // Capture already-projected frames; the late tempo must not move them.
  const beforeFrames = framesOf(await rows('#lyric-body'));
  await page.click('#btn-drop-tempo');
  await page.waitForFunction(
    () => Number(document.querySelector('#metric-pending').textContent) === 0,
    undefined,
    { timeout: 10_000 },
  );
  const afterFrames = framesOf(await rows('#lyric-body'));
  const beforeSet = new Set(beforeFrames);
  const moved = afterFrames.filter((f) => {
    const key = f.split('=')[0];
    const old = beforeFrames.find((b) => b.split('=')[0] === key);
    return old !== undefined && old !== f && beforeSet.has(old);
  });
  if (moved.length > 0) {
    failures.push(`late tempo moved already-projected cards: ${moved[0]}`);
  }
  const allRows = await rows('#lyric-body');
  if (allRows.length !== 9) {
    failures.push(`expected 9 projected lyric rows after late tempo, got ${allRows.length}`);
  }

  // Pause must freeze both the cursor and the input feed.
  await page.fill('#chunk-size', '8');
  await page.click('#btn-start');
  await page.waitForTimeout(80);
  await page.click('#btn-pause');
  const frozenBytes = await page.textContent('#metric-bytes');
  const frozenSong = await page.textContent('#badge-time');
  await page.waitForTimeout(700);
  if ((await page.textContent('#metric-bytes')) !== frozenBytes) {
    failures.push('input advanced while paused');
  }
  if ((await page.textContent('#badge-time')) !== frozenSong) {
    failures.push('cursor advanced while paused');
  }

  if (failures.length === 0) {
    console.log('E2E OK: whole / chunked / cut-resume agree; pause freezes cursor+input');
  }
} finally {
  await browser.close();
  server.kill();
}
if (failures.length > 0) {
  for (const f of failures) console.error('FAIL ' + f);
  process.exit(1);
}
