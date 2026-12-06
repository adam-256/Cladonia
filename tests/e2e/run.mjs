// Headless smoke test: boots the app in a real WebGL2 context (SwiftShader),
// takes snapshots through deep time, and saves screenshots + stats.
//   node tests/e2e/run.mjs [--snaps 3] [--deep 6] [--seed 7] [--full] [--mobile] [--url http://...]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const arg = (k, d) => {
  const i = process.argv.indexOf('--' + k);
  return i < 0 ? d : process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true;
};
const SNAPS = +arg('snaps', 3);
const DEEP = +arg('deep', 6);
const SEED = +arg('seed', 7);
const FULL = !!arg('full', false);
const MOBILE = !!arg('mobile', false);
const OUT = new URL('./out/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

let server = null;
let base = arg('url', null);
if (!base) {
  const port = 5100 + Math.floor(Math.random() * 800);
  const root = new URL('../../', import.meta.url).pathname;
  server = spawn(process.execPath, [root + 'node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  process.on('exit', () => server.kill());
  let log = '';
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('vite did not start:\n' + log)), 60000);
    const on = (d) => {
      log += String(d);
      if (log.includes('Local')) {
        clearTimeout(t);
        res();
      }
    };
    server.stdout.on('data', on);
    server.stderr.on('data', on);
  });
  base = `http://localhost:${port}/`;
}

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = MOBILE ? await browser.newContext({ ...devices['Pixel 7'] }) : await browser.newContext({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => {
  const t = m.text();
  if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${t}`);
  else if (process.env.VERBOSE) console.log('[page]', t);
});
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));

const q = `${FULL ? '' : 'test=1&'}seed=${SEED}&deep=${DEEP}&autostart=1`;
const t0 = Date.now();
await page.goto(base + '?' + q);
const fatal = await page.evaluate(() => !document.getElementById('fatal').hidden && document.getElementById('fatalMsg').textContent);
if (fatal) {
  console.log('FATAL:', fatal);
  console.log(errors.join('\n'));
  await browser.close();
  server?.kill();
  process.exit(1);
}
const waitIdle = async (minSnaps) => {
  await page.waitForFunction((n) => window.__gl && window.__gl.app.snapshots.length >= n && !window.__gl.app.busy && !window.__gl.app.carving, minSnaps, { timeout: 600000, polling: 250 });
};
const report = async (label) => {
  await page.waitForTimeout(1800);
  const s = await page.evaluate(() => {
    const a = window.__gl.app;
    const st = a.lastStats;
    return {
      epoch: a.world.epoch,
      alive: st.alive,
      byVerb: st.byVerb,
      births: st.births,
      deaths: st.deaths,
      recurred: st.recurred,
      splits: st.splits,
      merges: st.merges,
      relics: st.relics,
      entries: st.entries,
      names: st.names,
      dots: a.pointCount(),
      status: document.getElementById('status').textContent,
      frameMs: a.frameMs,
    };
  });
  console.log(`--- ${label} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  console.log(JSON.stringify(s));
  await page.screenshot({ path: `${OUT}${label}.png` });
};

await waitIdle(1);
await report('snap0');
for (let k = 1; k < SNAPS; k++) {
  await page.evaluate(() => window.__gl.scan());
  await waitIdle(k + 1);
  await report('snap' + k);
}
// Orbit and zoom a little, then a close-up scan.
await page.evaluate(() => {
  const c = window.__gl.app.cam;
  c.yaw += 0.9;
  c.pitch = 0.45;
  c.dist *= 0.35;
});
await page.waitForTimeout(500);
await page.screenshot({ path: `${OUT}orbit.png` });
await page.evaluate(() => window.__gl.app.snapshot(0));
await waitIdle(1);
await report('closeup');
// Long-press inspect at centre.
const box = await page.locator('#view').boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.down();
await page.waitForTimeout(700);
await page.mouse.up();
await page.waitForTimeout(300);
const insp = await page.evaluate(() => ({ hidden: document.getElementById('inspector').hidden, title: document.getElementById('inspTitle').textContent, sub: document.getElementById('inspSub').textContent, facts: document.getElementById('inspList').innerText }));
console.log('inspector:', JSON.stringify(insp));
await page.screenshot({ path: `${OUT}inspect.png` });
writeFileSync(`${OUT}errors.txt`, errors.join('\n'));
console.log(errors.length ? `${errors.length} console errors/warnings:\n` + errors.slice(0, 20).join('\n') : 'no console errors');
await browser.close();
server?.kill();
