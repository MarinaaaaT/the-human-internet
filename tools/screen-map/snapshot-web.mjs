// Screenshots every page in a built screen-map.json from a running site.
//
//   node tools/screen-map/snapshot-web.mjs <screen-map.json> <out dir> [--base https://the-human-internet.com]
//
// Writes <id>.png (phone width, the first screen, 2x) and <id>.desktop.jpg
// (desktop width, the whole page). A route with a [param] uses the page's
// `shot_path` note (the real example photo for /[photoId]); one without is
// skipped with a warning. Reduced motion is on, so reveal animations don't
// leave text half-faded.

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [mapPath, outDir] = process.argv.slice(2);
const bi = process.argv.indexOf('--base');
const base = (bi > 0 ? process.argv[bi + 1] : 'https://the-human-internet.com').replace(/\/$/, '');
if (!mapPath || !outDir) {
  console.error('usage: snapshot-web.mjs <screen-map.json> <out dir> [--base URL]');
  process.exit(1);
}
const map = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch();
const phone = await browser.newContext({
  viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
});
const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });

let failed = 0;
for (const s of map.screens) {
  if (s.kind !== 'page' || s.no_screenshot) continue;
  const p = s.shot_path || s.route;
  if (!p || p.includes('[')) {
    console.warn(`skip ${s.id}: ${s.route} needs a shot_path note`);
    continue;
  }
  const url = base + p;
  for (const [ctx, file, opts] of [[phone, `${s.id}.png`, {}], [desktop, `${s.id}.desktop.jpg`, { fullPage: true, type: 'jpeg', quality: 80 }]]) {
    const page = await ctx.newPage();
    try {
      const res = await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
      if (!res || res.status() >= 400) throw new Error(`HTTP ${res ? res.status() : 'no response'}`);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(600);
      await page.screenshot({ path: path.join(outDir, file), ...opts });
      console.log(`ok   ${file}  ${url}`);
    } catch (e) {
      failed++;
      console.error(`fail ${file}  ${url}: ${e.message}`);
    } finally {
      await page.close();
    }
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
