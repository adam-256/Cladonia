import { createFields, Fields, route, updateFields, rainAt, windAt } from '../../src/sim/fields';
import { emptySamples, Samples, Spirits } from '../../src/sim/spirits';
import { Rng } from '../../src/sim/rng';

/** A synthetic glade: two domes, a valley and a basin, no GPU needed. */
export function syntheticFields(n = 64, cell = 0.4): Fields {
  const f = createFields(n, cell);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = f.x0 + (i + 0.5) * cell, z = f.z0 + (j + 0.5) * cell;
      let h = 0.08 * x + 0.6 * Math.sin(z * 0.3);
      h += 2.5 * Math.exp(-((x - 4) ** 2 + (z + 3) ** 2) / 12);
      h += 1.8 * Math.exp(-((x + 5) ** 2 + (z - 4) ** 2) / 8);
      h -= 1.4 * Math.exp(-((x + 1) ** 2 + (z + 1) ** 2) / 3);
      f.H[j * n + i] = f.top[j * n + i] = h;
      f.ground[j * n + i] = 1;
    }
  route(f);
  return f;
}

/** Stand-in for the GPU scans: light ∝ body area, samples on open ground. */
export function fakeInputs(w: Spirits, rng: Rng): { light: Float64Array; caught: Float64Array; samples: Samples } {
  const f = w.f;
  const light = new Float64Array(w.sprites.length);
  const caught = new Float64Array(w.sprites.length);
  w.sprites.forEach((s, i) => {
    let a = 0;
    for (const b of s.blobs) a += Math.max(b.ra, b.rb, 0.01) * (Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1], b.b[2] - b.a[2]) + Math.max(b.ra, b.rb)) * 2;
    light[i] = a * (0.6 + 0.4 * rng.next());
    caught[i] = a / (f.cell * f.cell) * 0.2;
  });
  const samples = emptySamples(4000);
  for (let k = 0; k < 3000; k++) {
    const c = rng.int(f.n * f.n);
    const i = c % f.n, j = (c / f.n) | 0;
    const x = f.x0 + (i + 0.5) * f.cell, z = f.z0 + (j + 0.5) * f.cell;
    const m = samples.n++;
    samples.pos.set([x, f.H[c], z], m * 3);
    samples.nrm.set([0, 1, 0], m * 3);
    samples.toLight.set([0, 1, 0], m * 3);
    samples.water[m] = f.wet[c];
    samples.scale[m] = Infinity;
    samples.host[m] = -1;
  }
  for (let c = 0; c < f.n * f.n; c++) f.lit[c] = 0.4 + 0.6 * ((c * 2654435761) % 1000) / 1000;
  return { light, caught, samples };
}

export function runEpoch(w: Spirits, rng: Rng) {
  const f = w.f;
  f.rain = rainAt(w.seed, w.epoch);
  f.wind = windAt(w.seed, w.epoch);
  route(f);
  const inp = fakeInputs(w, rng);
  const st = w.step(inp);
  updateFields(f);
  return st;
}
