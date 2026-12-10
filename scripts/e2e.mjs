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

  await page.click('#btn-cut');
  await waitDone();
  const cutTempo = await rows('#tempo-body');
  const cutHits = await rows('#hit-body');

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
