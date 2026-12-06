// Long deep-time run with real GPU flux scans, then close-up portraits of the
// biggest sprites of each verb.
//   node tests/e2e/evolve.mjs [--epochs 60] [--seed 7] [--every 10] [--test]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const arg = (k, d) => {
  const i = process.argv.indexOf('--' + k);
  return i < 0 ? d : process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true;
};
const EPOCHS = +arg('epochs', 60);
const SEED = +arg('seed', 7);
const EVERY = +arg('every', 10);
const TEST = !!arg('test', false);
const TAG = arg('tag', 'evo');
const OUT = new URL('./out/', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const root = new URL('../../', import.meta.url).pathname;
const port = 5100 + Math.floor(Math.random() * 800);
const server = spawn(process.execPath, [root + 'node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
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

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 1 })).newPage();
const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
  else if (process.env.VERBOSE) console.log('[page]', m.text());
});
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
const t0 = Date.now();
await page.goto(`http://localhost:${port}/?${TEST ? 'test=1&' : ''}seed=${SEED}&deep=0&autostart=1`);
const idle = () => page.waitForFunction(() => window.__gl && window.__gl.app.snapshots.length >= 1 && !window.__gl.app.busy, null, { timeout: 600000, polling: 250 });
await idle();

for (let e = 0; e < EPOCHS; e += EVERY) {
  const st = await page.evaluate((k) => {
    const a = window.__gl.app;
    let st;
    let b = 0, d = 0, rc = 0, sp = 0, mg = 0;
    for (let i = 0; i < k; i++) {
      st = a.epochStep();
      b += st.births; d += st.deaths; rc += st.recurred; sp += st.splits; mg += st.merges;
    }
    const w = a.world;
    const live = w.sprites.filter((s) => s.alive);
    const gens = live.map((s) => s.gen);
    const hosts = live.filter((s) => s.host).length;
    const dorm = live.filter((s) => s.dormant).length;
    const vol = [0, 0, 0];
    for (const s of live) vol[s.t.verb] += s.volume;
    const f = a.fields;
    const mean = (arr) => { let t = 0; for (let i = 0; i < arr.length; i++) t += arr[i]; return +(t / arr.length).toFixed(3); };
    const ratio = [0, 1, 2].map((v) => {
      const r = live.filter((s) => s.t.verb === v).map((s) => (s.income + 1e-6) / (s.upkeep + s.damage + 1e-6)).sort((x, y) => x - y);
      return r.length ? +r[Math.floor(r.length / 2)].toFixed(2) : 0;
    });
    const field = { wet: mean(f.wet), fog: mean(f.fog), min: mean(f.mineral), lit: mean(f.lit) };
    return { field, ratio, epoch: st.epoch, alive: st.alive, byVerb: st.byVerb, births: b, deaths: d, recurred: rc, splits: sp, merges: mg, immigrants: st.immigrants, maxGen: Math.max(0, ...gens), hosted: hosts, dormant: dorm, relics: st.relics, entries: st.entries, vol: vol.map((v) => +v.toFixed(3)), rain: +st.rain.toFixed(2), names: st.names.slice(0, 6).map(([n, c]) => `${n} ${c}`).join(', ') };
  }, Math.min(EVERY, EPOCHS - e));
  console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, JSON.stringify(st));
}

const causes = await page.evaluate(() => {
  const w = window.__gl.app.world;
  const by = [{}, {}, {}];
  for (const r of w.archive.values()) {
    const c = r.cause.startsWith('absorbed') ? 'absorbed' : r.cause;
    by[r.verb][c] = (by[r.verb][c] ?? 0) + 1;
  }
  return by.map((o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', '));
});
console.log('death causes:\n  build: ' + causes[0] + '\n  carve: ' + causes[1] + '\n  haze: ' + causes[2]);
// Overview scan.
await page.evaluate(() => window.__gl.app.snapshot(0));
await idle();
await page.waitForTimeout(1500);
await page.screenshot({ path: `${OUT}${TAG}-overview.png` });

// Portraits: the largest living sprite of each verb, plus the grandest fruiting body.
const targets = await page.evaluate(() => {
  const w = window.__gl.app.world;
  const out = [];
  const frame = (c, verb, label) => {
    let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    const grow = (p, r) => { for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k] - r); hi[k] = Math.max(hi[k], p[k] + r); } };
    for (const bl of c.blobs) {
      if (bl.kind === 3) {
        const R = c.t.flourish.reach * bl.s * 0.6;
        grow([bl.a[0], bl.a[1] + R, bl.a[2]], R);
      } else { grow(bl.a, bl.ra); grow(bl.b, bl.rb); }
    }
    out.push({ verb, label, id: c.id, name: c.name, blobs: c.blobs.length, centre: lo.map((l, k) => (l + hi[k]) / 2), size: Math.max(0.05, ...hi.map((h, k) => h - lo[k])) });
  };
  for (const v of [0, 1, 2]) {
    const c = w.sprites.filter((s) => s.alive && s.t.verb === v && s.blobs.length).sort((a, b) => b.volume - a.volume)[0];
    if (c) frame(c, v, 'verb' + v);
  }
  const fl = w.sprites.filter((s) => s.alive && s.blobs.some((b) => b.kind === 3)).sort((a, b) => Math.max(...b.blobs.map((x) => (x.kind === 3 ? x.s : 0))) - Math.max(...a.blobs.map((x) => (x.kind === 3 ? x.s : 0))))[0];
  if (fl) frame(fl, 0, 'fruit');
  return out;
});
for (const t of targets) {
  await page.evaluate((t) => {
    const c = window.__gl.app.cam;
    c.target = t.centre;
    c.dist = Math.max(0.12, t.size * 1.5);
    c.pitch = t.verb === 1 ? 0.9 : 0.35;
    c.vyaw = c.vpitch = 0;
  }, t);
  await page.evaluate(() => window.__gl.app.snapshot(0));
  await idle();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}${TAG}-${t.label}.png` });
  console.log('portrait', JSON.stringify(t));
}
writeFileSync(`${OUT}${TAG}-errors.txt`, errors.join('\n'));
console.log(errors.length ? errors.slice(0, 10).join('\n') : 'no console errors', `· ${((Date.now() - t0) / 1000).toFixed(0)} s`);
await browser.close();
server.kill();
