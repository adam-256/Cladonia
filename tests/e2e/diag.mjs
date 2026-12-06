// Per-sprite economics after N epochs: who earns what, from where.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const EPOCHS = +arg('epochs', 12), SEED = +arg('seed', 7);
const root = new URL('../../', import.meta.url).pathname;
const port = 5100 + Math.floor(Math.random() * 800);
const server = spawn(process.execPath, [root + 'node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
process.on('exit', () => server.kill());
await new Promise((res) => { let l = ''; const on = (d) => { l += d; if (l.includes('Local')) res(); }; server.stdout.on('data', on); server.stderr.on('data', on); });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 960, height: 640 } })).newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`http://localhost:${port}/?seed=${SEED}&deep=0&autostart=1`);
await page.waitForFunction(() => window.__gl && window.__gl.app.snapshots.length >= 1 && !window.__gl.app.busy, null, { timeout: 600000 });
const out = await page.evaluate((k) => {
  const a = window.__gl.app;
  for (let i = 0; i < k; i++) a.epochStep();
  const w = a.world;
  const D = ['L', 'R', 'F', 'M', 'G', 'H'];
  const fmt = (x) => (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(2));
  const rows = [];
  for (const v of [0, 1, 2]) {
    const g = w.sprites.filter((s) => s.alive && s.t.verb === v);
    g.sort((x, y) => y.area - x.area);
    const pick = [...g.slice(0, 6), ...g.slice(-3)];
    rows.push(`== verb ${v}: ${g.length} alive, dormant ${g.filter((s) => s.dormant).length}`);
    for (const s of pick) {
      const diet = Array.from(s.t.diet).map((d, i) => (d > 0.1 ? D[i] + d.toFixed(2) : '')).filter(Boolean).join(' ');
      const rho = Array.from(s.rho).map((r, i) => (s.t.diet[i] > 0.1 ? D[i] + '=' + fmt(r) : '')).filter(Boolean).join(' ');
      rows.push(`#${s.id} ${s.name} age${s.age} blobs${s.blobs.length} area ${fmt(s.area)} vol ${fmt(s.volume)} r ${fmt(s.t.r)} | diet ${diet} | rho ${rho} | raw ${fmt(s.light)} lpa ${fmt(s.lpa)} pig ${fmt(s.pigment)} | inc ${fmt(s.income)} up ${fmt(s.upkeep)} dmg ${fmt(s.damage)} E ${fmt(s.energy)} int ${fmt(s.integrity)}${s.dormant ? ' DORM' : ''}`);
    }
  }
  return rows.join('\n');
}, EPOCHS);
console.log(out);
await browser.close();
server.kill();
