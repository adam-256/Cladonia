import { describe, expect, it } from 'vitest';
import { Rng } from '../../src/sim/rng';
import { decodeTraits, mutateGenome, N_GENES, nameOf, randomGenome, verbOf } from '../../src/sim/genome';
import { cellOf, route } from '../../src/sim/fields';
import { emptySamples, Spirits } from '../../src/sim/spirits';
import { packWorld, TEXELS } from '../../src/sim/pack';
import { runEpoch, syntheticFields, fakeInputs } from './helpers';

describe('genome', () => {
  it('decodes every random genome into sane traits', () => {
    const rng = new Rng(1);
    for (let k = 0; k < 500; k++) {
      const g = randomGenome(rng);
      const t = decodeTraits(g);
      expect(t.r).toBeGreaterThan(0);
      expect(t.diet.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
      expect(t.gait.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
      expect(t.maxTips).toBeGreaterThanOrEqual(1);
      expect(nameOf(t).length).toBeGreaterThan(2);
      const m = mutateGenome(g, rng, 2);
      expect(m.length).toBe(N_GENES);
      for (const v of m) expect(v >= 0 && v <= 1).toBe(true);
    }
  });
  it('can be asked for a verb', () => {
    const rng = new Rng(2);
    for (let v = 0; v < 3; v++) expect(verbOf(randomGenome(rng, v as 0 | 1 | 2))).toBe(v);
  });
});

describe('fields', () => {
  it('routes all water to the edge and fills the basin', () => {
    const f = syntheticFields();
    route(f);
    // Every cell drains somewhere without cycles.
    for (let c = 0; c < f.n * f.n; c++) {
      let k = c, steps = 0;
      while (f.rcv[k] >= 0 && steps < f.n * f.n) { k = f.rcv[k]; steps++; }
      expect(steps).toBeLessThan(f.n * f.n);
    }
    let maxPond = 0;
    for (const p of f.pond) maxPond = Math.max(maxPond, p);
    expect(maxPond).toBeGreaterThan(0.1);
    expect(f.pond[cellOf(f, -1, -1)]).toBeGreaterThan(0);
    let maxAcc = 0;
    for (const a of f.acc) maxAcc = Math.max(maxAcc, a);
    expect(maxAcc).toBeGreaterThan(f.cell * f.cell * 50);
  });
});

describe('spirits', () => {
  it('persists through a hundred epochs without exploding or dying out', () => {
    const f = syntheticFields();
    const w = new Spirits(7, f);
    const rng = new Rng(99);
    const inp = fakeInputs(w, rng);
    w.seedPrimordial(inp.samples, 120);
    expect(w.alive).toBeGreaterThan(60);
    const verbs = new Set<number>();
    let st = w.stats();
    for (let e = 0; e < 100; e++) {
      st = runEpoch(w, rng);
      st.byVerb.forEach((n, v) => n > 0 && verbs.add(v));
      expect(st.alive).toBeLessThanOrEqual(w.cfg.maxSprites);
      expect(st.entries).toBeLessThanOrEqual(w.cfg.maxEntries + 200);
    }
    console.log('after 100 epochs', JSON.stringify(st));
    expect(st.alive).toBeGreaterThan(5);
    expect(verbs.size).toBe(3);
    // Everything packs into finite, in-range entries.
    const pk = packWorld(w);
    expect(pk.entries).toBe(w.countEntries());
    for (let i = 0; i < pk.entries * TEXELS * 4; i++) expect(Number.isFinite(pk.data[i])).toBe(true);
    expect(pk.ownerIds.length).toBeLessThan(65535);
  }, 30000);

  it('archives the departed and remembers them in the spirit pool', () => {
    const f = syntheticFields();
    const w = new Spirits(3, f);
    const rng = new Rng(5);
    w.seedPrimordial(fakeInputs(w, rng).samples, 80);
    for (let e = 0; e < 40; e++) runEpoch(w, rng);
    expect(w.archive.size).toBeGreaterThan(0);
    const scored = w.pool.flat().filter((p) => p.id > 0);
    expect(scored.length).toBeGreaterThan(0);
  });

  it('starts from nothing without crashing', () => {
    const f = syntheticFields(32, 0.5);
    const w = new Spirits(11, f);
    const rng = new Rng(1);
    w.seedPrimordial(emptySamples(1), 10);
    for (let e = 0; e < 5; e++) runEpoch(w, rng);
    expect(w.epoch).toBe(5);
  });
});
