import { Rng } from './rng';
import { ACT, blendGenome, decodeTraits, DIET, G, GAIT, mutateGenome, nameOf, randomGenome, Traits, Verb, VERB } from './genome';
import { BRAIN_IN, mutateBrain, randomBrain, think } from './brain';
import { SpatialHash } from './spatial';
import { cellCenter, cellOf, downhill, Fields, gradField, inside, sampleField, upstream } from './fields';
import { add, clamp, cross, dot, len, lerp, norm, Quat, quatAxisAngle, quatFromTo, quatMul, quatRotate, scale, sub, Vec3 } from '../math';

/**
 * Sprites: persistent patterns of activity. A sprite lasts only while some
 * flow passes through it (light, rain, runoff, minerals, fog, or another
 * sprite's energy), and it acts on the shared world — building solid,
 * carving it, or hazing the air — in ways that change that flow.
 *
 * Outer aspect: its body, the geometry the LiDAR can hit or pass through.
 * Inner aspect: its genome and tiny policy network, which decide how it
 * spends what flows through it.
 *
 * Selection here is by *persistence*, not only by copying: sprites copy
 * themselves (spores), divide (fission), absorb one another (merging),
 * live on and with one another (hosting), wait (dormancy), and — when they
 * are gone — re-form where their conditions recur, in the image of the
 * spirits that held on longest (the spirit pool).
 */

export const BLOB = { SEG: 0, CARVE: 1, PUFF: 2, FLOURISH: 3 } as const;
export type BlobKind = 0 | 1 | 2 | 3;

export interface Blob {
  kind: BlobKind;
  a: Vec3;
  b: Vec3;
  ra: number;
  rb: number;
  born: number;
  /** flourish: stalk scale; puff: density; carve: deepest allowed centre y */
  s: number;
  /** flourish orientation */
  q: Quat | null;
}

export interface Tip {
  pos: Vec3;
  dir: Vec3;
  r: number;
}

export type Origin = 'primordial' | 'spore' | 'split' | 'recurred' | 'immigrant';

export interface Sprite {
  id: number;
  parent: number;
  founder: number;
  gen: number;
  origin: Origin;
  /** For recurred sprites: the departed spirit whose pattern re-formed. */
  echo: number;
  genome: Float32Array;
  brain: Float32Array;
  t: Traits;
  name: string;
  host: number;
  anchor: Vec3;
  normal: Vec3;
  blobs: Blob[];
  tips: Tip[];
  energy: number;
  seedPool: number;
  splitPool: number;
  integrity: number;
  age: number;
  born: number;
  alive: boolean;
  dormant: boolean;
  deadAge: number;
  cause: string;
  /** Resource intensities sensed last epoch (per DIET). */
  rho: Float32Array;
  light: number;
  lpa: number;
  income: number;
  upkeep: number;
  damage: number;
  pigment: number;
  crowd: number;
  alloc: Float32Array;
  offspring: number;
  splits: number;
  merges: number;
  work: number;
  persistence: number;
  area: number;
  volume: number;
}

export interface Relic {
  blob: Blob;
  owner: number;
  hue: number;
}

export interface ArchiveRecord {
  id: number;
  name: string;
  verb: Verb;
  parent: number;
  founder: number;
  gen: number;
  origin: Origin;
  echo: number;
  genome: Float32Array;
  born: number;
  died: number;
  cause: string;
  offspring: number;
  splits: number;
  merges: number;
  persistence: number;
  work: number;
}

export interface PoolEntry {
  id: number;
  name: string;
  genome: Float32Array;
  brain: Float32Array;
  score: number;
}

/** Where light landed this epoch: candidate homes for spores. */
export interface Samples {
  n: number;
  pos: Float64Array;
  nrm: Float32Array;
  toLight: Float32Array;
  water: Float32Array;
  scale: Float32Array;
  host: Int32Array;
}

export function emptySamples(cap: number): Samples {
  return {
    n: 0,
    pos: new Float64Array(cap * 3),
    nrm: new Float32Array(cap * 3),
    toLight: new Float32Array(cap * 3),
    water: new Float32Array(cap),
    scale: new Float32Array(cap),
    host: new Int32Array(cap),
  };
}

export interface StepInput {
  /** Light delivered to sprite i (packing order = this.sprites at pack time). */
  light: Float64Array;
  /** Raindrops caught by sprite i's body. */
  caught: Float64Array;
  samples: Samples;
}

export interface EpochStats {
  epoch: number;
  alive: number;
  byVerb: [number, number, number];
  births: number;
  deaths: number;
  splits: number;
  merges: number;
  recurred: number;
  immigrants: number;
  maxGen: number;
  relics: number;
  entries: number;
  rain: number;
  names: [string, number][];
}

export interface SpiritConfig {
  maxSprites: number;
  maxEntries: number;
  maxRelics: number;
  gain: number;
  growCost: number;
  carveCost: number;
  hazeCost: number;
  upkeepBuild: number;
  upkeepBuildArea: number;
  upkeepCarve: number;
  upkeepHaze: number;
  tolerance: number;
  damageK: number;
  burnK: number;
  pigmentCost: number;
  decayEpochs: number;
  recurRate: number;
  immigration: number;
}

export const DEFAULT_SPIRITS: SpiritConfig = {
  maxSprites: 1100,
  maxEntries: 12000,
  maxRelics: 2000,
  gain: 1,
  growCost: 60,
  carveCost: 16,
  hazeCost: 1.2,
  upkeepBuild: 1,
  upkeepBuildArea: 0.15,
  upkeepCarve: 0.4,
  upkeepHaze: 0.2,
  tolerance: 0.8,
  damageK: 0.6,
  burnK: 0.4,
  pigmentCost: 0.08,
  decayEpochs: 6,
  recurRate: 1,
  immigration: 0.6,
};

const Y: Vec3 = [0, 1, 0];
const POOL_SIZE = 40;
const RHO_GAIN = [2.5, 1, 1, 5, 2, 3];

export function orientation(up: Vec3, spin: number): Quat {
  return quatMul(quatFromTo(Y, up), quatAxisAngle(Y, spin));
}

function segDist(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const h = l2 < 1e-12 ? 0 : clamp(dot(sub(p, a), ab) / l2, 0, 1);
  return len(sub(p, add(a, scale(ab, h))));
}

/** Radius of a blob at its closest point to p (linear along the axis). */
function blobDist(p: Vec3, bl: Blob): number {
  const ab = sub(bl.b, bl.a);
  const l2 = dot(ab, ab);
  const h = l2 < 1e-12 ? 0 : clamp(dot(sub(p, bl.a), ab) / l2, 0, 1);
  return len(sub(p, add(bl.a, scale(ab, h)))) - lerp(bl.ra, bl.rb, h);
}

export function flourishBound(s: Sprite, bl: Blob): number {
  const fl = s.t.flourish;
  return fl.reach * bl.s * (1 + fl.grain);
}

export class Spirits {
  rng: Rng;
  epoch = 0;
  sprites: Sprite[] = [];
  byId = new Map<number, Sprite>();
  archive = new Map<number, ArchiveRecord>();
  relics: Relic[] = [];
  pool: PoolEntry[][] = [[], [], []];
  nextId = 1;
  cfg: SpiritConfig;
  lastStats: EpochStats | null = null;
  private solid = new SpatialHash(0.5);
  private solidRefs: [Sprite, Blob][] = [];
  private carves = new SpatialHash(0.5);
  private carveRefs: [Sprite | null, Blob][] = [];
  private hazes = new SpatialHash(1.0);
  private hazeRefs: [Sprite, Blob][] = [];
  private ev = { births: 0, deaths: 0, splits: 0, merges: 0, recurred: 0, immigrants: 0 };
  private entries = 0;
  private x = new Float32Array(BRAIN_IN);
  /** How many carvers work each cell: they share its runoff. */
  private occ: Uint16Array = new Uint16Array(0);
  private stamp: Int32Array = new Int32Array(0);
  /**
   * Demand on each field resource (wet, runoff, minerals, fog) per cell: the
   * area of every body drawing on it, weighted by how much it relies on it.
   * Where demand exceeds the cell, its supply is divided.
   */
  private dem = new Float32Array(0);
  private fpOff = new Int32Array(1);
  private fpCell: number[] = [];
  private fpA: number[] = [];
  /** Living sprites and body elements by verb. */
  aliveBy: [number, number, number] = [0, 0, 0];
  entriesBy: [number, number, number] = [0, 0, 0];

  constructor(public seed: number, public f: Fields, cfg: Partial<SpiritConfig> = {}) {
    this.rng = new Rng(seed ^ 0x51ed270b);
    this.cfg = { ...DEFAULT_SPIRITS, ...cfg };
    for (let v = 0; v < 3; v++) {
      for (let k = 0; k < 16; k++) {
        this.pool[v].push({ id: 0, name: '', genome: randomGenome(this.rng, v as Verb), brain: randomBrain(this.rng), score: 0 });
      }
    }
  }

  /** Direction the sun's light travels this epoch. */
  sunDir(epoch = this.epoch): Vec3 {
    const az = epoch * 0.613 + 0.7;
    const el = 0.87 + 0.33 * Math.sin(epoch * 0.11 + 1.3);
    return norm([-Math.cos(el) * Math.sin(az), -Math.sin(el), -Math.cos(el) * Math.cos(az)]);
  }

  get alive(): number {
    return this.aliveBy[0] + this.aliveBy[1] + this.aliveBy[2];
  }

  /** Recount the living by verb (after a restore, or before a step). */
  recount() {
    this.aliveBy = [0, 0, 0];
    for (const s of this.sprites) if (s.alive) this.aliveBy[s.t.verb]++;
  }

  /** Room for one more of this verb: no kind may take more than its share of the world. */
  private room(verb: Verb): boolean {
    const cap = this.cfg.maxSprites;
    return this.alive < cap && this.aliveBy[verb] < cap * 0.6;
  }

  /** Total body elements (GPU entries) in the world. */
  countEntries(): number {
    let n = this.relics.length;
    for (const s of this.sprites) n += s.blobs.length;
    return n;
  }

  // ------------------------------------------------------------ creation ---

  private make(p: {
    genome: Float32Array;
    brain: Float32Array;
    parent: number;
    founder: number;
    gen: number;
    origin: Origin;
    echo?: number;
    host: number;
    anchor: Vec3;
    normal: Vec3;
    energy: number;
  }): Sprite {
    const t = decodeTraits(p.genome);
    const s: Sprite = {
      id: this.nextId++,
      parent: p.parent,
      founder: p.founder,
      gen: p.gen,
      origin: p.origin,
      echo: p.echo ?? 0,
      genome: p.genome,
      brain: p.brain,
      t,
      name: nameOf(t),
      host: p.host,
      anchor: p.anchor,
      normal: p.normal,
      blobs: [],
      tips: [],
      energy: p.energy,
      seedPool: 0,
      splitPool: 0,
      integrity: 1,
      age: 0,
      born: this.epoch,
      alive: true,
      dormant: false,
      deadAge: 0,
      cause: '',
      rho: new Float32Array(6),
      light: 0,
      lpa: 0,
      income: 0,
      upkeep: 0,
      damage: 0,
      pigment: 0,
      crowd: 0,
      alloc: new Float32Array(5),
      offspring: 0,
      splits: 0,
      merges: 0,
      work: 0,
      persistence: 0,
      area: 0,
      volume: 0,
    };
    if (!s.founder) s.founder = s.id;
    this.aliveBy[t.verb]++;
    this.sprites.push(s);
    this.byId.set(s.id, s);
    this.embody(s);
    return s;
  }

  /** Give a new sprite its first body element. */
  private embody(s: Sprite) {
    const t = s.t, f = this.f, rng = this.rng;
    const r0 = t.r * 0.6;
    if (t.verb === VERB.BUILD) {
      const lean = norm(add(s.normal, scale(this.toLightDir(), 0.5 * t.gait[GAIT.LIGHT] + 0.2)));
      const pos = add(s.anchor, scale(s.normal, -r0 * t.embed));
      s.tips.push({ pos, dir: lean, r: r0 });
      this.addBlob(s, { kind: BLOB.SEG, a: pos, b: add(pos, scale(lean, Math.max(t.step, r0) * 0.5)), ra: r0, rb: r0, born: this.epoch, s: 0, q: null });
      s.tips[0].pos = s.blobs[0].b;
    } else if (t.verb === VERB.CARVE) {
      const c = cellOf(f, s.anchor[0], s.anchor[2]);
      const gy = c >= 0 ? f.H[c] : s.anchor[1];
      const y = gy + r0 * (0.6 - t.embed);
      const p: Vec3 = [s.anchor[0], y, s.anchor[2]];
      this.addBlob(s, { kind: BLOB.CARVE, a: p, b: p, ra: r0, rb: r0, born: this.epoch, s: gy - 2.5 * t.r, q: null });
      if (t.step > 0) {
        const d = c >= 0 ? downhill(f, c) : [1, 0];
        s.tips.push({ pos: p, dir: norm([d[0] || rng.range(-1, 1), 0, d[1] || rng.range(-1, 1)]), r: r0 });
      }
    } else {
      const h = s.anchor[1] + t.r * (0.4 + 2.5 * t.gait[GAIT.UP] + 1.2 * t.gait[GAIT.LIGHT]);
      const p: Vec3 = [s.anchor[0], h, s.anchor[2]];
      this.addBlob(s, { kind: BLOB.PUFF, a: p, b: p, ra: t.r, rb: t.r, born: this.epoch, s: 0.35, q: null });
      s.tips.push({ pos: p, dir: rng.unitVec(), r: t.r });
    }
  }

  private toLightDir(): Vec3 {
    return scale(this.sunDir(), -1);
  }

  private addBlob(s: Sprite, b: Blob) {
    s.blobs.push(b);
    this.entries++;
    this.entriesBy[s.t.verb]++;
    if (b.kind === BLOB.SEG || b.kind === BLOB.FLOURISH) {
      const c = b.kind === BLOB.FLOURISH ? b.a : scale(add(b.a, b.b), 0.5);
      this.solidRefs.push([s, b]);
      this.solid.insert(this.solidRefs.length - 1, c[0], c[1], c[2]);
    } else if (b.kind === BLOB.CARVE) {
      this.carveRefs.push([s, b]);
      this.carves.insert(this.carveRefs.length - 1, b.b[0], b.b[1], b.b[2]);
    } else {
      this.hazeRefs.push([s, b]);
      this.hazes.insert(this.hazeRefs.length - 1, b.a[0], b.a[1], b.a[2]);
    }
  }

  private rebuildHashes() {
    this.solid.clear();
    this.carves.clear();
    this.hazes.clear();
    this.solidRefs = [];
    this.carveRefs = [];
    this.hazeRefs = [];
    this.entriesBy = [0, 0, 0];
    for (const s of this.sprites) {
      this.entriesBy[s.t.verb] += s.blobs.length;
      for (const b of s.blobs) {
        if (b.kind === BLOB.SEG || b.kind === BLOB.FLOURISH) {
          const c = b.kind === BLOB.FLOURISH ? b.a : scale(add(b.a, b.b), 0.5);
          this.solidRefs.push([s, b]);
          this.solid.insert(this.solidRefs.length - 1, c[0], c[1], c[2]);
        } else if (b.kind === BLOB.CARVE) {
          this.carveRefs.push([s, b]);
          this.carves.insert(this.carveRefs.length - 1, b.b[0], b.b[1], b.b[2]);
        } else {
          this.hazeRefs.push([s, b]);
          this.hazes.insert(this.hazeRefs.length - 1, b.a[0], b.a[1], b.a[2]);
        }
      }
    }
    for (const r of this.relics) {
      this.carveRefs.push([null, r.blob]);
      this.carves.insert(this.carveRefs.length - 1, r.blob.b[0], r.blob.b[1], r.blob.b[2]);
    }
    this.entries = this.countEntries();
  }

  /**
   * The primordial chaos: sprites with random genomes scattered over the
   * glade — random builders on lit rock, random carvers, random hazes.
   */
  seedPrimordial(samples: Samples, count: number) {
    const rng = this.rng, f = this.f;
    this.rebuildHashes();
    let made = 0;
    for (let k = 0; k < count * 6 && made < count; k++) {
      const u = rng.next();
      const verb: Verb = u < 0.55 ? 0 : u < 0.82 ? 1 : 2;
      let anchor: Vec3, normal: Vec3 = [0, 1, 0];
      if (verb === VERB.BUILD) {
        if (!samples.n) continue;
        const i = rng.int(samples.n);
        if (samples.host[i] >= 0) continue;
        anchor = [samples.pos[i * 3], samples.pos[i * 3 + 1], samples.pos[i * 3 + 2]];
        normal = [samples.nrm[i * 3], samples.nrm[i * 3 + 1], samples.nrm[i * 3 + 2]];
      } else {
        const c = rng.int(f.n * f.n);
        if (!f.ground[c] || f.H[c] < -30) continue;
        const [x, z] = cellCenter(f, c);
        if (!inside(f, x, z, 1)) continue;
        anchor = [x, f.H[c], z];
      }
      const genome = randomGenome(rng, verb);
      if (this.nearSolid(anchor, 0.15)) continue;
      const s = this.make({ genome, brain: randomBrain(rng), parent: 0, founder: 0, gen: 0, origin: 'primordial', host: 0, anchor, normal, energy: 0.3 });
      // Let the chaos show some shape before the first look.
      const grow = rng.int(5);
      for (let g = 0; g < grow; g++) this.extend(s, 1e9, 1);
      made++;
    }
  }

  private nearSolid(p: Vec3, r: number, except?: Sprite): Sprite | null {
    let hit: Sprite | null = null;
    this.solid.query(p[0], p[1], p[2], r + 0.8, (i) => {
      if (hit) return;
      const [s, b] = this.solidRefs[i];
      if (s === except || !s.alive) return;
      const d = b.kind === BLOB.FLOURISH ? len(sub(p, b.a)) - b.s * 0.3 : blobDist(p, b);
      if (d < r) hit = s;
    });
    return hit;
  }

  private nearCarve(p: Vec3, r: number, except?: Sprite): Sprite | null | undefined {
    let hit: Sprite | null | undefined = undefined;
    this.carves.query(p[0], p[1], p[2], r + 1.2, (i) => {
      if (hit !== undefined) return;
      const [s, b] = this.carveRefs[i];
      if (s && (s === except || !s.alive)) return;
      if (blobDist(p, b) < r) hit = s;
    });
    return hit;
  }

  private nearHaze(p: Vec3, r: number, except?: Sprite): Sprite | null {
    let hit: Sprite | null = null;
    this.hazes.query(p[0], p[1], p[2], r + 2, (i) => {
      if (hit) return;
      const [s, b] = this.hazeRefs[i];
      if (s === except || !s.alive) return;
      if (len(sub(p, b.a)) < r + b.ra * 0.7) hit = s;
    });
    return hit;
  }

  // ---------------------------------------------------------------- step ---

  step(inp: StepInput): EpochStats {
    this.ev = { births: 0, deaths: 0, splits: 0, merges: 0, recurred: 0, immigrants: 0 };
    this.rebuildHashes();
    const n = this.sprites.length;
    const sh = new SpatialHash(0.35);
    const sm = inp.samples;
    for (let i = 0; i < sm.n; i++) sh.insert(i, sm.pos[i * 3], sm.pos[i * 3 + 1], sm.pos[i * 3 + 2]);

    this.recount();
    this.countOccupancy();
    this.buildFootprints();
    for (let i = 0; i < n; i++) {
      const s = this.sprites[i];
      if (!s.alive) {
        s.deadAge++;
        continue;
      }
      this.live(s, i, inp, sh);
    }
    this.limitPopulation();
    this.decay();
    this.recur(sm);
    this.drift();
    this.epoch++;
    return (this.lastStats = this.stats());
  }

  private countOccupancy() {
    const f = this.f, N = f.n * f.n;
    if (this.occ.length !== N) {
      this.occ = new Uint16Array(N);
      this.stamp = new Int32Array(N);
    }
    this.occ.fill(0);
    this.stamp.fill(0);
    // Each carver claims the cells within two of its own: runoff through a
    // reach is shared by every spirit working that reach.
    const n = f.n;
    for (const s of this.sprites) {
      if (!s.alive) continue;
      for (const b of s.blobs) {
        if (b.kind !== BLOB.CARVE) continue;
        const c = cellOf(f, b.b[0], b.b[2]);
        if (c < 0) continue;
        const ci = c % n, cj = (c / n) | 0;
        for (let dj = -2; dj <= 2; dj++)
          for (let di = -2; di <= 2; di++) {
            const ii = ci + di, jj = cj + dj;
            if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
            const k = jj * n + ii;
            if (this.stamp[k] === s.id) continue;
            this.stamp[k] = s.id;
            this.occ[k]++;
          }
      }
    }
  }

  private measure(s: Sprite) {
    let area = 0, vol = 0;
    const v = s.t.verb;
    for (const b of s.blobs) {
      const L = len(sub(b.b, b.a));
      if (b.kind === BLOB.FLOURISH) {
        area += s.t.flourish.aRel * b.s * b.s;
        vol += s.t.flourish.vRel * b.s ** 3;
      } else if (b.kind === BLOB.SEG && v === VERB.BUILD) {
        area += Math.PI * (b.ra + b.rb) * L + 2 * Math.PI * b.rb * b.rb;
        vol += (Math.PI / 3) * L * (b.ra * b.ra + b.ra * b.rb + b.rb * b.rb) + (2 / 3) * Math.PI * b.rb ** 3;
      } else if (b.kind === BLOB.CARVE && v === VERB.CARVE) {
        area += Math.PI * b.rb * L + 2 * Math.PI * b.rb * b.rb;
        vol += (Math.PI / 2) * b.rb * b.rb * L + (2 / 3) * Math.PI * b.rb ** 3;
      } else if (b.kind === BLOB.PUFF) {
        area += Math.PI * b.ra * b.ra;
        vol += (4 / 3) * Math.PI * b.ra ** 3 * b.s;
      }
    }
    s.area = Math.max(1e-5, area);
    s.volume = vol;
  }

  /** Spread a body element's area over the cells beneath it. */
  private splat(x: number, z: number, R: number, area: number) {
    const f = this.f, n = f.n;
    const ci = Math.floor((x - f.x0) / f.cell), cj = Math.floor((z - f.z0) / f.cell);
    const rc = Math.min(6, Math.floor(R / f.cell));
    if (rc <= 0) {
      if (ci >= 0 && cj >= 0 && ci < n && cj < n) {
        this.fpCell.push(cj * n + ci);
        this.fpA.push(area);
      }
      return;
    }
    const start = this.fpCell.length;
    const r2 = rc * rc + rc;
    for (let dj = -rc; dj <= rc; dj++)
      for (let di = -rc; di <= rc; di++) {
        if (di * di + dj * dj > r2) continue;
        const ii = ci + di, jj = cj + dj;
        if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
        this.fpCell.push(jj * n + ii);
        this.fpA.push(0);
      }
    const k = this.fpCell.length - start;
    for (let j = start; j < this.fpCell.length; j++) this.fpA[j] = area / k;
  }

  /**
   * Where each sprite draws on the field, and how hard: the area of its
   * working elements over each cell. Their sum per cell, weighted by diet,
   * is the demand that a cell's supply is divided by.
   */
  private buildFootprints() {
    const f = this.f, N = f.n * f.n, S = this.sprites.length;
    if (this.dem.length !== 5 * N) this.dem = new Float32Array(5 * N);
    this.dem.fill(0);
    this.fpOff = new Int32Array(S + 1);
    this.fpCell = [];
    this.fpA = [];
    const dem = this.dem;
    for (let i = 0; i < S; i++) {
      this.fpOff[i] = this.fpCell.length;
      const s = this.sprites[i];
      if (!s.alive || s.dormant) continue;
      const t = s.t;
      for (const b of s.blobs) {
        if (b.kind === BLOB.FLOURISH) {
          this.splat(b.a[0], b.a[2], b.s * 0.4, t.flourish.aRel * b.s * b.s);
        } else if (b.kind === BLOB.PUFF) {
          if (t.verb === VERB.HAZE) this.splat(b.a[0], b.a[2], b.ra, Math.PI * b.ra * b.ra);
        } else {
          const L = len(sub(b.b, b.a));
          const R = Math.max(b.ra, b.rb) + L * 0.5;
          const mx = (b.a[0] + b.b[0]) * 0.5, mz = (b.a[2] + b.b[2]) * 0.5;
          if (b.kind === BLOB.SEG && t.verb === VERB.BUILD) this.splat(mx, mz, R, Math.PI * (b.ra + b.rb) * L + 2 * Math.PI * b.rb * b.rb);
          else if (b.kind === BLOB.CARVE && t.verb === VERB.CARVE) this.splat(mx, mz, R, Math.PI * b.rb * L + 2 * Math.PI * b.rb * b.rb);
        }
      }
      const dw = t.diet[DIET.RAIN], dp = t.diet[DIET.FLOW], dm = t.diet[DIET.MINERAL], df = t.diet[DIET.FOG];
      const dl = t.verb === VERB.CARVE ? t.diet[DIET.LIGHT] : 0;
      for (let j = this.fpOff[i]; j < this.fpCell.length; j++) {
        const c = this.fpCell[j], a = this.fpA[j];
        dem[c] += dw * a;
        dem[N + c] += dp * a;
        dem[2 * N + c] += dm * a;
        dem[3 * N + c] += df * a;
        dem[4 * N + c] += dl * a;
      }
    }
    this.fpOff[S] = this.fpCell.length;
  }

  /** Sense the field where the sprite does its work, after sharing it with everyone else there. */
  private sense(s: Sprite, i: number) {
    const f = this.f, N = f.n * f.n, cellA = f.cell * f.cell, dem = this.dem;
    const carver = s.t.verb === VERB.CARVE;
    let w = 0, pw = 0, mi = 0, fo = 0, li = 0, at = 0;
    const j0 = this.fpOff[i] ?? 0, j1 = this.fpOff[i + 1] ?? 0;
    const share = (d: number) => (d > cellA ? cellA / d : 1);
    for (let j = j0; j < j1; j++) {
      const c = this.fpCell[j], a = this.fpA[j];
      w += a * f.wet[c] * share(dem[c]);
      pw += a * (carver ? f.power[c] / Math.max(1, this.occ[c]) : f.power[c]) * share(dem[N + c]);
      mi += a * f.mineral[c] * share(dem[2 * N + c]);
      fo += a * f.fog[c] * share(dem[3 * N + c]);
      li += a * f.lit[c] * share(dem[4 * N + c]);
      at += a;
    }
    if (at <= 0) {
      // A newcomer with no footprint yet tastes the cell it was born in.
      const c = cellOf(f, s.anchor[0], s.anchor[2]);
      if (c < 0) return { wet: 0, power: 0, mineral: 0, fog: 0, lit: 0 };
      return { wet: f.wet[c], power: carver ? f.power[c] / Math.max(1, this.occ[c]) : f.power[c], mineral: f.mineral[c], fog: f.fog[c], lit: f.lit[c] };
    }
    return { wet: w / at, power: pw / at, mineral: mi / at, fog: fo / at, lit: li / at };
  }

  private live(s: Sprite, i: number, inp: StepInput, sh: SpatialHash) {
    const { cfg, f, rng, x } = this;
    const t = s.t;
    this.measure(s);
    const area = s.area;
    const site = this.sense(s, i);

    // Light arrives as discrete rays, so a small body's catch is noisy from
    // epoch to epoch. What it lives (and burns) on is the running average.
    const raw = inp.light[i] || 0;
    const lpaNow = (raw * (1 - s.pigment)) / area;
    const lpa = s.age > 0 ? 0.55 * s.lpa + 0.45 * lpaNow : lpaNow;
    const caught = ((inp.caught[i] || 0) * f.rain * f.cell * f.cell) / area;

    // Host relations: parasites drain, partners share.
    const host = s.host ? this.byId.get(s.host) : undefined;
    let hostRho = 0;
    if (host && host.alive && t.mutual < 0) {
      const drain = Math.min(Math.max(0, host.energy) * 0.25, -t.mutual * 0.5 * area);
      host.energy -= drain;
      hostRho = drain / area;
    }
    const rho = s.rho;
    // Carvers take no rays themselves: sun-split stone feeds on the heat of
    // the sunlight that reaches it (thermal cycling), shared like any field.
    rho[DIET.LIGHT] = t.verb === VERB.CARVE ? 0.5 * site.lit : lpa;
    rho[DIET.RAIN] = site.wet + 2 * caught + (host && host.alive && t.mutual > 0 ? 0.3 * t.mutual : 0);
    rho[DIET.FLOW] = site.power;
    rho[DIET.MINERAL] = site.mineral;
    rho[DIET.FOG] = site.fog;
    rho[DIET.HOST] = hostRho;
    // Sources substitute for one another: a sprite lives on a weighted mix,
    // so a specialist thrives where its source is rich and a generalist
    // rides out the seasons. (Missing one source starves no one.)
    let per = 0;
    for (let k = 0; k < 6; k++) per += t.diet[k] * RHO_GAIN[k] * rho[k];
    // Mist cannot photosynthesise: sunlight lifts it only as weak thermals.
    if (t.verb === VERB.HAZE) per -= t.diet[DIET.LIGHT] * (RHO_GAIN[DIET.LIGHT] - 0.5) * rho[DIET.LIGHT];
    let income = area * per * cfg.gain;

    let damage = 0, upkeep = 0;
    if (t.verb === VERB.BUILD) {
      // Stone-like bodies: the living skin costs, the mineral bulk barely does.
      const over = Math.max(0, Math.min(lpa, 3) - cfg.tolerance);
      damage = cfg.damageK * area * over * over;
      upkeep = cfg.upkeepBuildArea * area + cfg.upkeepBuild * s.volume + 1e-5;
    } else if (t.verb === VERB.CARVE) {
      upkeep = cfg.upkeepCarve * area + 1e-5;
    } else {
      // Mist must be resupplied over its whole extent, more so the denser it is.
      let load = 0;
      for (const b of s.blobs) if (b.kind === BLOB.PUFF) load += Math.PI * b.ra * b.ra * (0.3 + b.s);
      damage = cfg.burnK * Math.min(lpa, 3) * area;
      upkeep = cfg.upkeepHaze * load + 1e-5;
    }
    const pigCost = cfg.pigmentCost * s.pigment * area;

    // Partners give a share of what they make; the pair gains more than it costs.
    if (host && host.alive && t.mutual > 0 && income > 0) {
      const gift = t.mutual * 0.25 * income;
      income -= gift;
      host.energy += gift * 1.6;
    }

    // Crowding: foreign solid bodies near the anchor.
    let crowd = 0;
    if (t.verb === VERB.BUILD) {
      const rq = Math.max(0.1, t.r * 4);
      this.solid.query(s.anchor[0], s.anchor[1], s.anchor[2], rq, (k) => {
        if (this.solidRefs[k][0] !== s) crowd++;
      });
    }
    s.crowd = Math.min(1, crowd / 12);

    // Dormancy: wait out bad times on almost nothing.
    if (t.dormancy > 0 && t.verb !== VERB.HAZE) {
      if (!s.dormant && income < upkeep * (0.25 + 0.6 * t.dormancy) && s.energy > 0 && s.age > 1) s.dormant = true;
      else if (s.dormant && income > upkeep * 1.1) s.dormant = false;
    }
    const cap = 0.05 + 3 * upkeep;
    let net: number;
    if (s.dormant) net = -upkeep * 0.12 - damage * 0.3;
    else net = income - upkeep - damage - pigCost;

    s.light = raw;
    s.lpa = lpa;
    s.income = income;
    s.upkeep = upkeep;
    s.damage = damage;

    x[0] = 1;
    x[1] = Math.tanh(s.energy / cap);
    x[2] = s.integrity;
    x[3] = Math.tanh(Math.log((income + 1e-4) / (upkeep + 1e-4)));
    x[4] = Math.tanh(lpa / cfg.tolerance);
    x[5] = Math.tanh(rho[DIET.RAIN]);
    x[6] = Math.tanh(rho[DIET.FLOW]);
    x[7] = Math.tanh(rho[DIET.MINERAL] * 3);
    x[8] = Math.tanh(rho[DIET.FOG] * 2);
    x[9] = s.crowd;
    x[10] = s.age / t.lifespan;
    x[11] = s.blobs.length / this.maxBlobs(s);
    const pig = think(s.brain, x, t.prior, s.alloc);
    s.pigment = t.verb === VERB.BUILD ? lerp(s.pigment, t.pigmentMax * pig, 0.6) : 0;

    let budget = 0;
    if (net >= 0) budget = net;
    else s.energy += net;
    if (s.energy > 0.6 * cap) {
      const spend = (s.energy - 0.6 * cap) * 0.5;
      s.energy -= spend;
      budget += spend;
    }
    if (s.energy < 0) {
      s.integrity += (s.energy / (upkeep + 0.01)) * 0.3;
      s.energy = 0;
    } else s.integrity = Math.min(1, s.integrity + 0.02);

    if (!s.dormant && budget > 0) this.act(s, budget, sh, inp.samples);
    if (s.energy > cap) {
      s.seedPool += s.energy - cap;
      s.energy = cap;
    }

    // Niche construction through the field.
    this.write(s);

    s.age++;
    s.persistence += Math.max(0, s.integrity);
    let cause = '';
    if (s.integrity <= 0) {
      if (t.verb === VERB.BUILD) cause = damage > income * 0.5 ? 'scorched' : 'starved';
      else if (t.verb === VERB.HAZE) cause = damage > income ? 'burned off by light' : 'thinned away';
      else cause = 'ran dry';
    } else if (s.age > t.lifespan && rng.chance(0.25)) cause = 'old age';
    else if (s.host && !(host && host.alive) && rng.chance(0.25 + 0.5 * t.diet[DIET.HOST])) cause = 'host died';
    else if (t.verb === VERB.BUILD && !s.host && this.nearCarve(s.anchor, -0.002, s) !== undefined) cause = 'washed away';
    if (cause) this.kill(s, cause);
  }

  private maxBlobs(s: Sprite) {
    return Math.min(32, 6 + s.t.maxTips * 4);
  }

  private act(s: Sprite, budget: number, sh: SpatialHash, samples: Samples) {
    const t = s.t, a = s.alloc;
    let eExt = budget * a[ACT.EXTEND];
    const eEnt = budget * a[ACT.ENTRENCH];
    s.seedPool += budget * a[ACT.SEED];
    s.splitPool += budget * a[ACT.SPLIT];
    s.energy += budget * a[ACT.STORE];
    if (t.second > 0) {
      const e2 = eExt * t.second;
      eExt -= e2;
      this.secondary(s, e2);
    }
    const left = this.extend(s, eExt, 0);
    this.entrench(s, eEnt + left);
    this.reproduce(s, sh, samples);
    this.trySplit(s);
  }

  // ------------------------------------------------------------- extend ---

  /** Spend energy laying new body elements at the tips. Returns what was not spent. */
  extend(s: Sprite, e: number, free: number): number {
    if (!s.alive) return e;
    const full = this.entries >= this.cfg.maxEntries || this.entriesBy[s.t.verb] >= this.cfg.maxEntries * 0.6 || s.blobs.length >= this.maxBlobs(s);
    if (full) return e;
    if (s.t.verb === VERB.BUILD) return this.extendBuild(s, e, free);
    if (s.t.verb === VERB.CARVE) return this.extendCarve(s, e, free);
    return this.extendHaze(s, e, free);
  }

  private gaitDir(s: Sprite, at: Vec3, prev: Vec3): Vec3 {
    const t = s.t, f = this.f, rng = this.rng, w = t.gait;
    const c = cellOf(f, at[0], at[2]);
    const toL = this.toLightDir();
    let dh: Vec3 = [0, -1, 0];
    if (c >= 0) {
      const d = downhill(f, c);
      dh = norm([d[0], -0.4, d[1]]);
    }
    const gw = gradField(f, f.wet, at[0], at[2]);
    const wl = Math.hypot(gw[0], gw[1]);
    const wet: Vec3 = wl > 1e-4 ? [gw[0] / wl, 0, gw[1] / wl] : [0, 0, 0];
    const gh = gradField(f, f.H, at[0], at[2]);
    const nrm = norm([-gh[0], 1, -gh[1]]);
    let tang = sub(prev, scale(nrm, dot(prev, nrm)));
    if (len(tang) < 1e-3) tang = cross(nrm, [1, 0, 0]);
    tang = norm(tang);
    const rnd = rng.unitVec();
    const d: Vec3 = [0, 0, 0];
    const parts: Vec3[] = [toL, Y, dh, wet, tang, rnd];
    for (let k = 0; k < 6; k++) for (let j = 0; j < 3; j++) d[j] += w[k] * parts[k][j];
    for (let j = 0; j < 3; j++) d[j] += 0.5 * prev[j];
    return len(d) < 1e-6 ? rnd : norm(d);
  }

  private rotateAway(dir: Vec3, angle: number): Vec3 {
    const ax = norm(cross(dir, this.rng.unitVec()));
    return norm(quatRotate(quatAxisAngle(ax, angle), dir));
  }

  private extendBuild(s: Sprite, e: number, free: number): number {
    const t = s.t, f = this.f, cfg = this.cfg, rng = this.rng;
    if (t.step === 0) {
      // Cushions grow by clustering beads around the anchor.
      const r = t.r * rng.range(0.6, 1);
      const cost = (2 / 3) * Math.PI * r ** 3 * cfg.growCost;
      if (!free && e < cost) return e;
      const off = scale(norm(sub(rng.unitVec(), scale(s.normal, 0.5))), t.r * rng.range(0.6, 1.4));
      const p0 = add(s.anchor, off);
      const gy = sampleField(f, f.H, p0[0], p0[2]);
      const p: Vec3 = [p0[0], Math.max(p0[1], gy) + r * (0.4 - t.embed), p0[2]];
      this.addBlob(s, { kind: BLOB.SEG, a: p, b: p, ra: r, rb: r, born: this.epoch, s: 0, q: null });
      s.work += cost;
      return free ? e : e - cost;
    }
    let spent = 0;
    const order = s.tips.slice();
    for (const tip of order) {
      if (s.blobs.length >= this.maxBlobs(s) || this.entries >= cfg.maxEntries) break;
      const r1 = clamp(tip.r * t.taper, 0.003, 2.5 * t.r);
      const L = t.step;
      const vol = (Math.PI / 3) * L * (tip.r * tip.r + tip.r * r1 + r1 * r1);
      const cost = vol * cfg.growCost;
      if (!free && spent + cost > e) break;
      let d = this.gaitDir(s, tip.pos, tip.dir);
      let b = add(tip.pos, scale(d, L));
      if (!inside(f, b[0], b[2], 0.5)) {
        s.tips.splice(s.tips.indexOf(tip), 1);
        continue;
      }
      const gy = sampleField(f, f.H, b[0], b[2]);
      const floor = gy + r1 * (0.8 - 2 * t.embed);
      if (b[1] < floor || t.gait[GAIT.SURFACE] > 0.35) {
        b = [b[0], floor, b[2]];
        d = norm(sub(b, tip.pos));
      }
      const other = this.nearSolid(b, r1 * 0.8, s);
      if (other) {
        if (this.contact(s, other)) continue;
        if (t.hosting < 0.5) {
          s.tips.splice(s.tips.indexOf(tip), 1);
          continue;
        }
      }
      this.addBlob(s, { kind: BLOB.SEG, a: tip.pos, b, ra: tip.r, rb: r1, born: this.epoch, s: 0, q: null });
      spent += cost;
      s.work += cost;
      tip.pos = b;
      tip.dir = d;
      tip.r = r1;
      if (s.tips.length < t.maxTips && rng.chance(t.branch)) {
        s.tips.push({ pos: b, dir: this.rotateAway(d, t.spread), r: r1 * 0.85 });
      }
    }
    return free ? e : Math.max(0, e - spent);
  }

  private extendCarve(s: Sprite, e: number, free: number): number {
    const t = s.t, f = this.f, cfg = this.cfg, rng = this.rng;
    if (t.step === 0 || !s.tips.length) return e;
    let spent = 0;
    for (const tip of s.tips.slice()) {
      if (s.blobs.length >= this.maxBlobs(s) || this.entries >= cfg.maxEntries) break;
      const c = cellOf(f, tip.pos[0], tip.pos[2]);
      if (c < 0) {
        s.tips.splice(s.tips.indexOf(tip), 1);
        continue;
      }
      // Choose the next cell by gait: downhill, headward, toward light, wet, straight, or anywhere.
      const n = f.n, ci = c % n, cj = (c / n) | 0;
      const up = upstream(f, c);
      let best = -1, bs = -Infinity;
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const ii = ci + di, jj = cj + dj;
          if (ii < 1 || jj < 1 || ii >= n - 1 || jj >= n - 1) continue;
          const nb = jj * n + ii;
          const dl = Math.hypot(di, dj);
          const dv: Vec3 = [di / dl, 0, dj / dl];
          let sc = t.gait[GAIT.DOWN] * 4 * ((f.H[c] - f.H[nb]) / (f.cell * dl)) +
            t.gait[GAIT.UP] * (nb === up ? 1.5 : 0) +
            t.gait[GAIT.LIGHT] * f.lit[nb] +
            t.gait[GAIT.WET] * 3 * (f.wet[nb] - f.wet[c]) +
            t.gait[GAIT.SURFACE] * dot(dv, tip.dir) +
            t.gait[GAIT.WANDER] * rng.next() +
            0.4 * dot(dv, tip.dir);
          if (this.ownsCellNear(s, nb)) sc -= 2;
          // Crusts and bodies armour the stone: water works around them.
          const [nx, nz] = cellCenter(f, nb);
          if (this.nearSolid([nx, f.H[nb], nz], Math.max(t.r, f.cell * 0.5))) sc -= 4;
          if (sc > bs) {
            bs = sc;
            best = nb;
          }
        }
      if (best < 0) {
        s.tips.splice(s.tips.indexOf(tip), 1);
        continue;
      }
      const [bx, bz] = cellCenter(f, best);
      const r1 = clamp(tip.r * (0.5 + 0.5 * t.taper), 0.01, 2.5 * t.r);
      const gy = f.H[best];
      const b: Vec3 = [bx, gy + r1 * (0.6 - t.embed), bz];
      const L = len(sub(b, tip.pos));
      const vol = (Math.PI / 2) * r1 * r1 * L;
      const cost = (vol * cfg.carveCost) / (1 + 2 * f.power[best]);
      if (!free && spent + cost > e) break;
      const other = this.nearCarve(b, r1 * 0.5, s);
      if (other) {
        if (this.contact(s, other)) continue;
        s.tips.splice(s.tips.indexOf(tip), 1); // a confluence: this tip ends here
        continue;
      }
      if (this.nearSolid(b, r1 * 0.9)) {
        s.tips.splice(s.tips.indexOf(tip), 1); // armoured rock: this tip stalls
        continue;
      }
      this.addBlob(s, { kind: BLOB.CARVE, a: tip.pos, b, ra: tip.r, rb: r1, born: this.epoch, s: gy - 2.5 * t.r, q: null });
      f.mineralIn[best] += vol * 6;
      spent += cost;
      s.work += vol;
      tip.dir = norm([b[0] - tip.pos[0], 0, b[2] - tip.pos[2]]);
      tip.pos = b;
      tip.r = r1;
      if (s.tips.length < t.maxTips && rng.chance(t.branch)) s.tips.push({ pos: b, dir: this.rotateAway(tip.dir, t.spread), r: r1 * 0.8 });
    }
    return free ? e : Math.max(0, e - spent);
  }

  private ownsCellNear(s: Sprite, c: number): boolean {
    const [x, z] = cellCenter(this.f, c);
    for (let k = s.blobs.length - 1; k >= Math.max(0, s.blobs.length - 6); k--) {
      const b = s.blobs[k].b;
      if (Math.abs(b[0] - x) < this.f.cell * 0.6 && Math.abs(b[2] - z) < this.f.cell * 0.6) return true;
    }
    return false;
  }

  private extendHaze(s: Sprite, e: number, free: number): number {
    const t = s.t, f = this.f, cfg = this.cfg, rng = this.rng;
    const r = t.r * rng.range(0.7, 1.1);
    const cost = (4 / 3) * Math.PI * r ** 3 * cfg.hazeCost * 0.3;
    if (!free && e < cost) return e;
    const from = s.blobs.length ? s.blobs[rng.int(s.blobs.length)] : null;
    if (!from || from.kind !== BLOB.PUFF) return e;
    let d = this.gaitDir(s, from.a, s.tips[0]?.dir ?? rng.unitVec());
    const gf = gradField(f, f.fog, from.a[0], from.a[2]);
    d = norm(add(d, [gf[0] * 2 * t.gait[GAIT.WET], 0, gf[1] * 2 * t.gait[GAIT.WET]]));
    const p = add(from.a, scale(d, r * 1.1));
    if (!inside(f, p[0], p[2], 1)) return e;
    const gy = sampleField(f, f.H, p[0], p[2]);
    p[1] = clamp(p[1], gy + r * 0.2, gy + 8);
    const other = this.nearHaze(p, r * 0.3, s);
    if (other && this.contact(s, other)) return free ? e : e - cost;
    this.addBlob(s, { kind: BLOB.PUFF, a: p, b: p, ra: r, rb: r, born: this.epoch, s: 0.3, q: null });
    if (s.tips[0]) s.tips[0].dir = d;
    s.work += cost;
    return free ? e : e - cost;
  }

  /** The complementary verb: builders etch the rock beneath them; carvers lay down what they removed. */
  private secondary(s: Sprite, e: number) {
    const t = s.t, f = this.f, cfg = this.cfg, rng = this.rng;
    if (this.entries >= cfg.maxEntries || s.blobs.length >= this.maxBlobs(s)) return;
    if (t.verb === VERB.BUILD) {
      // Acid etching: a shallow pit under the body that will hold water.
      const r = t.r * rng.range(0.8, 1.6);
      const cost = (2 / 3) * Math.PI * r ** 3 * cfg.carveCost * 2;
      if (e < cost || s.host) return;
      const ex = s.blobs.find((b) => b.kind === BLOB.CARVE);
      if (ex) {
        if (ex.b[1] > ex.s) {
          ex.a[1] -= r * 0.15;
          ex.b[1] -= r * 0.15;
          ex.ra = ex.rb = Math.min(ex.rb * 1.05, 3 * t.r);
        }
      } else {
        const gy = sampleField(f, f.H, s.anchor[0], s.anchor[2]);
        const p: Vec3 = [s.anchor[0], gy + r * 0.7, s.anchor[2]];
        this.addBlob(s, { kind: BLOB.CARVE, a: p, b: p, ra: r, rb: r, born: this.epoch, s: gy - 2 * r, q: null });
      }
      const c = cellOf(f, s.anchor[0], s.anchor[2]);
      if (c >= 0) f.mineralIn[c] += r * r * r * 4;
    } else if (t.verb === VERB.CARVE) {
      // Deposition: a fan of sediment where the carver's flow slows.
      const tail = s.tips[0]?.pos ?? s.blobs[s.blobs.length - 1].b;
      const c = cellOf(f, tail[0], tail[2]);
      if (c < 0) return;
      const r = t.r * rng.range(0.7, 1.3);
      const cost = (2 / 3) * Math.PI * r ** 3 * cfg.growCost * 0.25;
      if (e < cost) return;
      const gy = f.H[c];
      const p: Vec3 = [tail[0] + rng.range(-r, r), gy - r * 0.55, tail[2] + rng.range(-r, r)];
      this.addBlob(s, { kind: BLOB.SEG, a: p, b: p, ra: r, rb: r, born: this.epoch, s: 0, q: null });
    }
  }

  // ----------------------------------------------------------- entrench ---

  private entrench(s: Sprite, e: number) {
    if (e <= 0) return;
    const t = s.t, cfg = this.cfg, f = this.f;
    s.integrity = Math.min(1, s.integrity + (0.25 * e) / (s.upkeep + 0.01));
    if (t.verb === VERB.BUILD) {
      // Grow fruiting bodies toward adulthood first, then thicken.
      for (const b of s.blobs) {
        if (b.kind !== BLOB.FLOURISH || b.s >= t.flourish.adult) continue;
        const v0 = t.flourish.vRel * b.s ** 3;
        const s1 = Math.min(t.flourish.adult, Math.cbrt((v0 + (e * 0.6) / cfg.growCost) / t.flourish.vRel));
        e -= (t.flourish.vRel * s1 ** 3 - v0) * cfg.growCost;
        b.s = s1;
        if (e <= 0) return;
      }
      const vol = Math.max(1e-6, s.volume);
      const k = Math.min(0.08, e / cfg.growCost / vol / 2);
      for (const b of s.blobs) {
        if (b.kind !== BLOB.SEG) continue;
        b.ra = Math.min(b.ra * (1 + k), 2.5 * t.r);
        b.rb = Math.min(b.rb * (1 + k), 2.5 * t.r);
      }
    } else if (t.verb === VERB.CARVE) {
      // Deepen and widen: a deeper groove gathers more of the runoff.
      let foot = 0;
      for (const b of s.blobs) if (b.kind === BLOB.CARVE) foot += 2 * b.rb * (len(sub(b.b, b.a)) + b.rb);
      const dy = Math.min(0.03, (e * (1 + 2 * s.rho[DIET.FLOW])) / (cfg.carveCost * Math.max(1e-4, foot)));
      for (const b of s.blobs) {
        if (b.kind !== BLOB.CARVE) continue;
        if (b.a[1] - dy > b.s) b.a[1] -= dy;
        if (b.b[1] - dy > b.s) b.b[1] -= dy;
        b.ra = Math.min(b.ra * (1 + dy * 2), 3 * t.r);
        b.rb = Math.min(b.rb * (1 + dy * 2), 3 * t.r);
        const c = cellOf(f, b.b[0], b.b[2]);
        if (c >= 0) f.mineralIn[c] += dy * b.rb * b.rb * 3;
      }
      s.work += dy * foot;
    } else {
      for (const b of s.blobs) if (b.kind === BLOB.PUFF) b.s = Math.min(1, b.s + e / (cfg.hazeCost * (4 / 3) * Math.PI * b.ra ** 3 + 1e-4) * 0.3);
    }
  }

  // ------------------------------------------------------------ seeding ---

  private reproduce(s: Sprite, sh: SpatialHash, samples: Samples) {
    const t = s.t, rng = this.rng, cfg = this.cfg;
    const unit = t.verb === VERB.BUILD ? Math.PI * t.r * t.r * Math.max(t.step, t.r) * 2 * cfg.growCost : 0.08;
    const cost = t.invest * unit + 0.01;
    // Builders that fruit put their first seed energy into a fruiting body.
    if (t.verb === VERB.BUILD && t.fruit > 0 && s.seedPool >= cost) {
      const nFl = s.blobs.reduce((k, b) => k + (b.kind === BLOB.FLOURISH ? 1 : 0), 0);
      if (nFl < 1 + Math.floor(t.fruit * 2.99) && s.tips.length && rng.chance(t.fruit)) {
        const tip = s.tips[rng.int(s.tips.length)];
        const up = norm(add(tip.dir, [0, 0.8, 0]));
        const sz = t.flourish.adult * 0.3;
        const fc = t.flourish.vRel * sz ** 3 * cfg.growCost;
        if (s.seedPool >= fc && this.entries < cfg.maxEntries && s.blobs.length < this.maxBlobs(s)) {
          s.seedPool -= fc;
          this.addBlob(s, { kind: BLOB.FLOURISH, a: tip.pos, b: tip.pos, ra: 0, rb: 0, born: this.epoch, s: sz, q: orientation(up, rng.next() * 6.283) });
          s.tips.splice(s.tips.indexOf(tip), 1);
        }
      }
    }
    let made = 0;
    while (s.seedPool >= cost && made < 4 && this.room(t.verb)) {
      s.seedPool -= cost;
      made++;
      const child = t.verb === VERB.BUILD ? this.sporeBuild(s, sh, samples, cost * 0.8) : this.sporeField(s, cost * 0.8);
      if (child) {
        s.offspring++;
        this.ev.births++;
      }
    }
    s.seedPool = Math.min(s.seedPool, cost * 6);
  }

  private childGenes(s: Sprite, rate = 1) {
    return {
      genome: mutateGenome(s.genome, this.rng, rate),
      brain: mutateBrain(s.brain, this.rng, (0.5 + s.t.mutRate) * rate),
    };
  }

  private sporeBuild(s: Sprite, sh: SpatialHash, sm: Samples, energy: number): Sprite | null {
    const t = s.t, rng = this.rng;
    // Thrown from the highest point; cups splash spores farther.
    let top = s.anchor, cup = 0;
    for (const b of s.blobs) {
      if (b.kind === BLOB.FLOURISH) {
        const tp = add(b.a, scale(quatRotate(b.q!, Y), b.s));
        if (tp[1] >= top[1]) {
          top = tp;
          cup = t.flourish.cupWater;
        }
      } else if (b.kind === BLOB.SEG && b.b[1] > top[1]) top = b.b;
    }
    const R = t.dispersal * (1 + 1.5 * cup) + 0.1;
    const dir = rng.unitVec();
    const dist = R * Math.cbrt(rng.next());
    const tx = top[0] + dir[0] * dist, ty = top[1] + dir[1] * dist, tz = top[2] + dir[2] * dist;
    let best = -1, bd = Infinity;
    const sr = Math.max(0.15, R * 0.35);
    sh.query(tx, ty, tz, sr, (i) => {
      const dx = sm.pos[i * 3] - tx, dy = sm.pos[i * 3 + 1] - ty, dz = sm.pos[i * 3 + 2] - tz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bd) {
        bd = d2;
        best = i;
      }
    });
    if (best < 0 || bd > sr * sr) return null;
    const g = this.childGenes(s);
    const hostIdx = sm.host[best];
    let hostId = 0;
    if (hostIdx >= 0) {
      const h = this.sprites[hostIdx];
      if (!h || !h.alive || h === s) return null;
      if (!rng.chance(g.genome[G.HOSTING])) return null;
      // An epiphyte must fit on the part it lands on.
      if (decodeTraits(g.genome).r > sm.scale[best] * 0.8) return null;
      hostId = h.id;
    } else if (rng.chance(g.genome[G.HOSTING] * 0.6)) return null;
    const pos: Vec3 = [sm.pos[best * 3], sm.pos[best * 3 + 1], sm.pos[best * 3 + 2]];
    if (this.nearSolid(pos, 0.02, hostId ? this.byId.get(hostId) : undefined)) return null;
    const nrm: Vec3 = [sm.nrm[best * 3], sm.nrm[best * 3 + 1], sm.nrm[best * 3 + 2]];
    return this.make({ ...g, parent: s.id, founder: s.founder, gen: s.gen + 1, origin: 'spore', host: hostId, anchor: pos, normal: nrm, energy });
  }

  /** Carvers and hazes propagate through the field: a new rill head, a puff downwind. */
  private sporeField(s: Sprite, energy: number): Sprite | null {
    const t = s.t, f = this.f, rng = this.rng;
    const g = this.childGenes(s);
    const from = s.blobs.length ? s.blobs[rng.int(s.blobs.length)].b : s.anchor;
    let best = -1, bs = -Infinity;
    for (let k = 0; k < 10; k++) {
      let x = from[0] + rng.normal() * t.dispersal, z = from[2] + rng.normal() * t.dispersal;
      if (t.verb === VERB.HAZE) {
        x += f.wind[0] * f.cell * 3;
        z += f.wind[1] * f.cell * 3;
      }
      const c = cellOf(f, x, z);
      if (c < 0 || !inside(f, x, z, 1)) continue;
      const sc = t.verb === VERB.CARVE
        ? t.diet[DIET.FLOW] * f.power[c] + t.diet[DIET.RAIN] * (f.wet[c] + f.pond[c] * 5) + t.diet[DIET.LIGHT] * f.lit[c] + t.diet[DIET.MINERAL] * f.mineral[c] + t.diet[DIET.FOG] * f.fog[c] + rng.next() * 0.1
        : t.diet[DIET.FOG] * f.fog[c] * (1.2 - f.lit[c]) + t.diet[DIET.LIGHT] * f.lit[c] + t.diet[DIET.RAIN] * f.wet[c] + t.diet[DIET.FLOW] * f.power[c] + t.diet[DIET.MINERAL] * f.mineral[c] + rng.next() * 0.1;
      if (sc > bs) {
        bs = sc;
        best = c;
      }
    }
    if (best < 0) return null;
    const [x, z] = cellCenter(f, best);
    const anchor: Vec3 = [x, f.H[best], z];
    if (t.verb === VERB.CARVE && this.nearCarve(anchor, Math.max(t.r * 3, f.cell * 2.5)) !== undefined) return null;
    if (t.verb === VERB.HAZE && this.nearHaze(add(anchor, [0, t.r, 0]), t.r)) return null;
    return this.make({ ...g, parent: s.id, founder: s.founder, gen: s.gen + 1, origin: 'spore', host: 0, anchor, normal: [0, 1, 0], energy });
  }

  // -------------------------------------------------- split and merge ---

  private trySplit(s: Sprite) {
    const t = s.t;
    const need = 0.3 * s.energy + s.upkeep * 2 + 0.02;
    if (s.splitPool < need || !this.room(t.verb)) return;
    const canTips = s.tips.length >= 2;
    const canBlobs = t.verb === VERB.HAZE && s.blobs.length >= 4;
    if (!canTips && !canBlobs) return;
    s.splitPool = 0;
    // The departing part takes half the tips and the body nearest them.
    const go = canTips ? s.tips.filter((_, k) => k % 2 === 1) : [];
    const pivot: Vec3 = canTips ? go[0].pos : s.blobs[s.blobs.length - 1].a;
    const stay = canTips ? s.tips.filter((_, k) => k % 2 === 0) : s.tips;
    const keepRef: Vec3 = canTips ? stay[0].pos : s.blobs[0].a;
    const mine: Blob[] = [], theirs: Blob[] = [];
    for (const b of s.blobs) {
      const p = b.b;
      (len(sub(p, pivot)) < len(sub(p, keepRef)) ? theirs : mine).push(b);
    }
    if (!theirs.length || !mine.length) return;
    const g = this.childGenes(s, 0.3);
    const anchor = theirs[0].a;
    const child = this.make({ ...g, parent: s.id, founder: s.founder, gen: s.gen + 1, origin: 'split', host: s.host, anchor, normal: s.normal, energy: s.energy * 0.5 });
    // make() gave the child a fresh first element; replace with the inherited body.
    this.entries -= child.blobs.length;
    child.blobs = theirs;
    child.tips = go.length ? go : [{ pos: theirs[0].a, dir: this.rng.unitVec(), r: t.r }];
    child.integrity = s.integrity;
    s.blobs = mine;
    s.tips = stay;
    s.energy *= 0.5;
    s.splits++;
    this.ev.splits++;
    this.rebuildHashes();
  }

  /** Contact with another sprite while growing. Returns true if it absorbed the other. */
  private contact(s: Sprite, o: Sprite | null): boolean {
    if (!o || o === s || !o.alive || o.t.verb !== s.t.verb) return false;
    if (s.t.merge < 0.5) return false;
    const mine = s.energy + s.integrity * (s.upkeep + 0.01) * 3;
    const theirs = o.energy + o.integrity * (o.upkeep + 0.01) * 3;
    if (mine <= theirs) return false;
    // Capture: the stronger takes in the weaker's body, energy and some of its genes.
    const room = Math.max(0, 40 - s.blobs.length);
    s.blobs.push(...o.blobs.slice(0, room));
    s.tips.push(...o.tips.slice(0, Math.max(0, s.t.maxTips - s.tips.length)));
    s.energy += Math.max(0, o.energy);
    s.genome = blendGenome(s.genome, o.genome, this.rng);
    s.t = decodeTraits(s.genome);
    s.name = nameOf(s.t);
    s.merges++;
    o.blobs = o.blobs.slice(room);
    this.kill(o, `absorbed by #${s.id}`);
    this.ev.merges++;
    this.rebuildHashes();
    return true;
  }

  // ------------------------------------------------- field writes, drift ---

  private write(s: Sprite) {
    const t = s.t, f = this.f;
    if (t.verb === VERB.HAZE) {
      // Mass balance: mist that eats fog condenses it into dew below;
      // drizzle that eats wet stone evaporates it into fog.
      const eatFog = t.diet[DIET.FOG], eatWet = t.diet[DIET.RAIN];
      for (const b of s.blobs) {
        if (b.kind !== BLOB.PUFF) continue;
        const c = cellOf(f, b.a[0], b.a[2]);
        if (c < 0) continue;
        const take = 0.06 * b.s * Math.min(1, b.ra / f.cell);
        f.fogSink[c] += take * eatFog;
        f.dew[c] += take * eatFog * 0.8 - take * eatWet * 0.9;
        f.fogSink[c] -= take * eatWet * 0.6;
      }
      return;
    }
    const c = cellOf(f, s.anchor[0], s.anchor[2]);
    if (c < 0) return;
    if (t.verb === VERB.BUILD) {
      // Mosses and crusts hold water where they sit.
      f.dew[c] += 0.06 * t.diet[DIET.RAIN] * Math.min(1, s.area * 4);
      if (t.diet[DIET.MINERAL] > 0.2) f.mineralIn[c] -= Math.min(f.mineral[c] * 0.3, 0.05) * t.diet[DIET.MINERAL];
    }
  }

  /** Haze moves with the wind unless it clings to where the fog is. */
  private drift() {
    const f = this.f;
    for (const s of this.sprites) {
      if (!s.alive || s.t.verb !== VERB.HAZE) continue;
      const cling = Math.min(1, s.t.gait[GAIT.SURFACE] + s.t.gait[GAIT.WET] + s.t.gait[GAIT.DOWN] * 0.5);
      const k = (1 - cling) * f.cell * 1.5;
      for (const b of s.blobs) {
        if (b.kind !== BLOB.PUFF) continue;
        b.a = [b.a[0] + f.wind[0] * k, b.a[1], b.a[2] + f.wind[1] * k];
        b.b = b.a;
      }
      s.blobs = s.blobs.filter((b) => b.kind !== BLOB.PUFF || inside(f, b.a[0], b.a[2], 0.5));
      if (!s.blobs.length) this.kill(s, 'drifted away');
    }
  }

  // ------------------------------------------- death, decay, recurrence ---

  kill(s: Sprite, cause: string) {
    if (!s.alive) return;
    s.alive = false;
    s.dormant = false;
    s.deadAge = 0;
    s.cause = cause;
    this.aliveBy[s.t.verb]--;
    s.pigment = 0;
    this.ev.deaths++;
    this.archive.set(s.id, {
      id: s.id,
      name: s.name,
      verb: s.t.verb,
      parent: s.parent,
      founder: s.founder,
      gen: s.gen,
      origin: s.origin,
      echo: s.echo,
      genome: s.genome,
      born: s.born,
      died: this.epoch,
      cause,
      offspring: s.offspring,
      splits: s.splits,
      merges: s.merges,
      persistence: s.persistence,
      work: s.work,
    });
    if (this.archive.size > 30000) {
      const first = this.archive.keys().next().value;
      if (first !== undefined) this.archive.delete(first);
    }
    // The spirit pool remembers the patterns that held on.
    const score = s.persistence + 3 * s.offspring + 2 * s.splits + s.merges;
    const pool = this.pool[s.t.verb];
    const entry: PoolEntry = { id: s.id, name: s.name, genome: s.genome, brain: s.brain, score };
    if (pool.length < POOL_SIZE) pool.push(entry);
    else {
      let mi = 0;
      for (let k = 1; k < pool.length; k++) if (pool[k].score < pool[mi].score) mi = k;
      if (pool[mi].score < score) pool[mi] = entry;
    }
    // Carved grooves outlast their carvers: the land remembers.
    const keep: Blob[] = [];
    for (const b of s.blobs) {
      if (b.kind === BLOB.CARVE) this.relics.push({ blob: b, owner: s.id, hue: s.genome[G.HUE] });
      else if (b.kind !== BLOB.PUFF) keep.push(b);
    }
    s.blobs = keep;
    s.tips = [];
    const c = cellOf(this.f, s.anchor[0], s.anchor[2]);
    if (c >= 0 && s.t.verb === VERB.BUILD) this.f.mineralIn[c] += s.volume * 4;
  }

  /**
   * When the world is full, the most numerous kind gives way first, and
   * within it the least viable: one runaway kind cannot erase the others.
   */
  private limitPopulation() {
    const cap = this.cfg.maxSprites;
    this.recount();
    let excess = this.alive - cap;
    if (excess <= 0) return;
    const by: Sprite[][] = [[], [], []];
    for (const s of this.sprites) if (s.alive) by[s.t.verb].push(s);
    const vigor = (s: Sprite) => (s.income + 1e-5) / (s.upkeep + s.damage + 1e-5) + 0.2 * s.integrity;
    for (const g of by) g.sort((a, b) => vigor(a) - vigor(b));
    const at = [0, 0, 0];
    while (excess > 0) {
      let v = 0;
      for (let k = 1; k < 3; k++) if (by[k].length - at[k] > by[v].length - at[v]) v = k;
      const s = by[v][at[v]++];
      if (!s) break;
      this.kill(s, 'crowded out');
      excess--;
    }
  }

  private decay() {
    const rng = this.rng, cfg = this.cfg;
    const keep: Sprite[] = [];
    for (const s of this.sprites) {
      if (!s.alive && (s.deadAge >= cfg.decayEpochs || !s.blobs.length)) {
        this.byId.delete(s.id);
        // A body rooted in rock leaves a hollow where it stood.
        if (s.t.verb === VERB.BUILD && !s.host && s.volume > 1e-4 && rng.chance(0.4)) {
          const r = clamp(Math.cbrt(s.volume) * 0.8, 0.03, 0.6);
          const gy = sampleField(this.f, this.f.H, s.anchor[0], s.anchor[2]);
          const p: Vec3 = [s.anchor[0], gy + r * 0.5, s.anchor[2]];
          this.relics.push({ blob: { kind: BLOB.CARVE, a: p, b: p, ra: r, rb: r, born: this.epoch, s: gy - r, q: null }, owner: s.id, hue: s.genome[G.HUE] });
        }
        continue;
      }
      keep.push(s);
    }
    this.sprites = keep;
    if (this.relics.length > cfg.maxRelics) this.relics.splice(0, this.relics.length - cfg.maxRelics);
    // Relic grooves slowly fill with sediment.
    for (const r of this.relics) {
      if (this.epoch - r.blob.born > 40 && rng.chance(0.02)) {
        r.blob.ra *= 0.9;
        r.blob.rb *= 0.9;
      }
    }
    this.relics = this.relics.filter((r) => r.blob.rb > 0.006);
  }

  /**
   * Recurrence: where the conditions for a pattern recur, a spirit re-forms
   * in the image of those that held on longest. Its diet is set by the
   * condition that called it forth; the rest it inherits from the pool.
   */
  private recur(sm: Samples) {
    const f = this.f, rng = this.rng, cfg = this.cfg;
    if (this.alive >= cfg.maxSprites) return;
    const made = [0, 0, 0];
    const quota = [Math.round(1 * cfg.recurRate + cfg.immigration), Math.round(2 * cfg.recurRate), Math.round(2 * cfg.recurRate)];
    // Runoff spirits only re-form where the flow is exceptional for this glade.
    const ps: number[] = [];
    for (let k = 0; k < 400; k++) ps.push(f.power[rng.int(f.n * f.n)]);
    ps.sort((a, b) => a - b);
    const pThresh = Math.max(0.6, ps[Math.floor(ps.length * 0.96)]);
    const spacing = Math.max(1.2, f.cell * 4);
    for (let k = 0; k < 160; k++) {
      const c = rng.int(f.n * f.n);
      const [x, z] = cellCenter(f, c);
      if (!inside(f, x, z, 1) || f.H[c] < -30) continue;
      const p: Vec3 = [x, f.H[c], z];
      let verb: Verb | -1 = -1, diet = -1;
      if (f.ground[c] && f.power[c] > pThresh && made[1] < quota[1]) {
        verb = 1;
        diet = DIET.FLOW;
      } else if (f.ground[c] && f.pond[c] > 0.03 && made[1] < quota[1]) {
        verb = 1;
        diet = DIET.RAIN;
      } else if (f.fog[c] > 0.2 && f.lit[c] < 0.8 && made[2] < quota[2]) {
        verb = 2;
        diet = DIET.FOG;
      }
      if (verb < 0 || !this.room(verb as Verb)) continue;
      if (verb === 1 && this.nearCarve(p, spacing) !== undefined) continue;
      if (verb === 2 && this.nearHaze(add(p, [0, 0.5, 0]), 1.0)) continue;
      if (!rng.chance(0.5)) continue;
      this.spawnFromPool(verb as Verb, diet, p, 'recurred');
      made[verb]++;
    }
    // Immigrants: spores blown in from beyond the glade land on lit rock.
    if (sm.n && rng.chance(cfg.immigration)) {
      for (let k = 0; k < 6 && made[0] < quota[0] && this.room(0); k++) {
        const i = rng.int(sm.n);
        if (sm.host[i] >= 0) continue;
        const p: Vec3 = [sm.pos[i * 3], sm.pos[i * 3 + 1], sm.pos[i * 3 + 2]];
        if (this.nearSolid(p, 0.1)) continue;
        const s = this.spawnFromPool(0, -1, p, 'immigrant', [sm.nrm[i * 3], sm.nrm[i * 3 + 1], sm.nrm[i * 3 + 2]]);
        if (s) made[0]++;
      }
    }
  }

  private spawnFromPool(verb: Verb, diet: number, p: Vec3, origin: Origin, normal: Vec3 = [0, 1, 0]): Sprite | null {
    const rng = this.rng, pool = this.pool[verb];
    let pick: PoolEntry | null = null;
    for (let k = 0; k < 3; k++) {
      const e = pool[rng.int(pool.length)];
      if (!pick || e.score > pick.score) pick = e;
    }
    const genome = pick && rng.chance(0.85) ? mutateGenome(pick.genome, rng) : randomGenome(rng, verb);
    if (diet >= 0) genome[G.EAT_LIGHT + diet] = Math.max(genome[G.EAT_LIGHT + diet], 0.9);
    for (let v = 0; v < 3; v++) if (v !== verb && genome[G.BUILD + v] >= genome[G.BUILD + verb]) genome[G.BUILD + v] = genome[G.BUILD + verb] * 0.8;
    const brain = pick ? mutateBrain(pick.brain, rng) : randomBrain(rng);
    const s = this.make({ genome, brain, parent: 0, founder: 0, gen: 0, origin, echo: pick?.id ?? 0, host: 0, anchor: p, normal, energy: 0.15 });
    if (origin === 'recurred') this.ev.recurred++;
    else this.ev.immigrants++;
    return s;
  }

  stats(): EpochStats {
    let alive = 0, maxGen = 0;
    const byVerb: [number, number, number] = [0, 0, 0];
    const names = new Map<string, number>();
    for (const s of this.sprites) {
      if (!s.alive) continue;
      alive++;
      byVerb[s.t.verb]++;
      maxGen = Math.max(maxGen, s.gen);
      names.set(s.name, (names.get(s.name) ?? 0) + 1);
    }
    return {
      epoch: this.epoch,
      alive,
      byVerb,
      ...this.ev,
      maxGen,
      relics: this.relics.length,
      entries: this.countEntries(),
      rain: this.f.rain,
      names: [...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6),
    };
  }

  /** Who left this point? Works for the living and the departed. */
  lookup(id: number): Sprite | ArchiveRecord | undefined {
    return this.byId.get(id) ?? this.archive.get(id);
  }
}

export { segDist };
