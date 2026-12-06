import { Rng } from './rng';
import { clamp, hsl2rgb, lerp, Vec3 } from '../math';

/**
 * A sprite's genome: a vector of genes in [0, 1].
 *
 * It does not describe a shape. It describes a *way of persisting*:
 *   verb      what it does to matter — build solid, carve solid, or haze
 *             (scatter light without being solid: mist, dust, spray)
 *   diet      which flows sustain it — light, rain, runoff, minerals, fog,
 *             or another sprite
 *   gait      where its growing tips go — toward light, up, downhill,
 *             toward water, along the surface, or wandering
 *   form      how big its working parts are, how they taper and branch,
 *             how deeply they sit in the surface
 *   flourish  an optional recursive fruiting body (cups on cups — the
 *             pixie-cup lichen is one point in this space)
 *   strategy  priors on how it spends surplus: extend, entrench, seed,
 *             split, store — plus merging, hosting, partnership/parasitism,
 *             dormancy, and life history
 *
 * Channels, pits, mists, crusts and cup lichens are not types in the code;
 * they are regions of this space that selection happens to find.
 */
export const G = {
  BUILD: 0,
  CARVE: 1,
  HAZE: 2,
  SECOND: 3, // effort spent on the complementary verb (build <-> carve)
  EAT_LIGHT: 4,
  EAT_RAIN: 5,
  EAT_FLOW: 6,
  EAT_MINERAL: 7,
  EAT_FOG: 8,
  EAT_HOST: 9,
  GO_LIGHT: 10,
  GO_UP: 11,
  GO_DOWN: 12,
  GO_WET: 13,
  GO_SURFACE: 14,
  GO_WANDER: 15,
  RADIUS: 16,
  STEP: 17,
  TAPER: 18,
  BRANCH: 19,
  TIPS: 20,
  EMBED: 21,
  GRAIN: 22,
  SPREAD: 23,
  FRUIT: 24,
  F_SIZE: 25,
  F_DEPTH: 26,
  F_KIDS: 27,
  F_RATIO: 28,
  F_TILT: 29,
  F_TWIST: 30,
  F_THICK: 31,
  F_TAPER: 32,
  F_CUP: 33,
  F_CUPDEPTH: 34,
  F_CUPWALL: 35,
  F_ATTACH: 36,
  F_CAP: 37,
  F_JITTER: 38,
  TONE: 39,
  PIGMENT: 40,
  HUE: 41,
  CAPHUE: 42,
  P_EXTEND: 43,
  P_ENTRENCH: 44,
  P_SEED: 45,
  P_SPLIT: 46,
  P_STORE: 47,
  MERGE: 48,
  HOSTING: 49,
  MUTUAL: 50,
  DORMANCY: 51,
  INVEST: 52,
  DISPERSAL: 53,
  LIFESPAN: 54,
  MUTRATE: 55,
} as const;
export const N_GENES = 56;

export type Verb = 0 | 1 | 2;
export const VERB = { BUILD: 0, CARVE: 1, HAZE: 2 } as const;
export const VERB_NAMES = ['build', 'carve', 'haze'] as const;
export const DIET_NAMES = ['light', 'rain', 'runoff', 'minerals', 'fog', 'host'] as const;
export const GAIT_NAMES = ['toward light', 'upward', 'downhill', 'toward water', 'along surface', 'wandering'] as const;
export const ACT_NAMES = ['extend', 'entrench', 'seed', 'split', 'store'] as const;
export const DIET = { LIGHT: 0, RAIN: 1, FLOW: 2, MINERAL: 3, FOG: 4, HOST: 5 } as const;
export const GAIT = { LIGHT: 0, UP: 1, DOWN: 2, WET: 3, SURFACE: 4, WANDER: 5 } as const;
export const ACT = { EXTEND: 0, ENTRENCH: 1, SEED: 2, SPLIT: 3, STORE: 4 } as const;

/** A recursive fruiting body: stalk → cup / cap / fork → smaller copies. */
export interface Flourish {
  adult: number;
  depth: number;
  kids: number;
  ratio: number;
  tilt: number;
  twist: number;
  r0: number;
  r1: number;
  cupR: number;
  cupH: number;
  cupT: number;
  attach: 0 | 1 | 2;
  capR: number;
  jitter: number;
  grain: number;
  /** Volume, surface area and bounding reach for a level-0 stalk of length 1. */
  vRel: number;
  aRel: number;
  reach: number;
  /** 0..1, how well its cups catch rain when upright. */
  cupWater: number;
}

export interface Traits {
  verb: Verb;
  second: number;
  diet: Float32Array; // 6, sums to 1
  gait: Float32Array; // 6, sums to 1
  /** Working radius of a body element (m): a stalk, a channel's half-width, a puff. */
  r: number;
  /** Segment length per extension (m); 0 = stays put. */
  step: number;
  taper: number;
  branch: number;
  maxTips: number;
  embed: number;
  grain: number;
  spread: number;
  /** 0 = never fruits; else how readily a tip becomes a fruiting body. */
  fruit: number;
  flourish: Flourish;
  pigmentMax: number;
  prior: Float32Array; // 5, centred on 0
  merge: number;
  hosting: number;
  /** -1 parasite … +1 partner. */
  mutual: number;
  dormancy: number;
  invest: number;
  dispersal: number;
  lifespan: number;
  mutRate: number;
}

export function randomGenome(rng: Rng, verb?: Verb): Float32Array {
  const g = new Float32Array(N_GENES);
  for (let i = 0; i < N_GENES; i++) g[i] = rng.next();
  if (verb !== undefined) {
    for (let v = 0; v < 3; v++) g[G.BUILD + v] = v === verb ? rng.range(0.7, 1) : rng.range(0, 0.45);
  }
  return g;
}

export function mutateGenome(g: Float32Array, rng: Rng, rate = 1): Float32Array {
  const out = new Float32Array(g);
  const mr = rate * (0.35 + 1.6 * g[G.MUTRATE]);
  for (let i = 0; i < N_GENES; i++) {
    if (i === G.HUE) continue;
    if (rng.chance(0.25 * mr)) out[i] = clamp(out[i] + rng.normal() * 0.07 * mr, 0, 1);
    if (rng.chance(0.006 * mr)) out[i] = rng.next();
  }
  // Hue is a neutral marker: it drifts so lineages read as families of colour.
  out[G.HUE] = (((out[G.HUE] + rng.normal() * 0.012) % 1) + 1) % 1;
  return out;
}

/** Horizontal transfer when two sprites merge: genes cross from the absorbed. */
export function blendGenome(keep: Float32Array, other: Float32Array, rng: Rng, p = 0.15): Float32Array {
  const out = new Float32Array(keep);
  for (let i = 0; i < N_GENES; i++) if (i !== G.HUE && rng.chance(p)) out[i] = other[i];
  return out;
}

export function verbOf(g: ArrayLike<number>): Verb {
  const b = g[G.BUILD], c = g[G.CARVE], h = g[G.HAZE];
  return b >= c && b >= h ? 0 : c >= h ? 1 : 2;
}

function weights(g: ArrayLike<number>, start: number, n: number, pow: number): Float32Array {
  const w = new Float32Array(n);
  let s = 0;
  for (let i = 0; i < n; i++) s += w[i] = Math.pow(g[start + i], pow) + 1e-6;
  for (let i = 0; i < n; i++) w[i] /= s;
  return w;
}

export function decodeFlourish(g: ArrayLike<number>): Flourish {
  const adult = 0.06 * Math.pow(25, g[G.F_SIZE]);
  const depth = 2 + Math.min(8, Math.floor(g[G.F_DEPTH] * 9));
  const kids = 1 + Math.min(5, Math.floor(g[G.F_KIDS] * 6));
  const ratio = 0.38 + 0.42 * g[G.F_RATIO];
  const tilt = 1.65 * g[G.F_TILT];
  const twist = Math.PI * g[G.F_TWIST];
  const r0 = 0.035 + 0.3 * g[G.F_THICK];
  const r1 = r0 * (0.35 + 1.4 * g[G.F_TAPER]);
  const cupR = g[G.F_CUP] < 0.38 ? 0 : ((g[G.F_CUP] - 0.38) / 0.62) * 1.15;
  const cupH = cupR * (0.25 + 1.1 * g[G.F_CUPDEPTH]);
  const cupT = 0.02 + 0.07 * g[G.F_CUPWALL];
  const attach: 0 | 1 | 2 = g[G.F_ATTACH] < 0.45 ? 0 : g[G.F_ATTACH] < 0.8 ? 1 : 2;
  const capR = g[G.F_CAP] < 0.55 ? 0 : 0.06 + ((g[G.F_CAP] - 0.55) / 0.45) * 0.3;
  const jitter = 0.45 * g[G.F_JITTER];
  const grain = 0.25 * g[G.GRAIN];

  // Geometric series over levels: level l has kids^l nodes at scale ratio^l.
  const stalkV = (Math.PI / 3) * (r0 * r0 + r0 * r1 + r1 * r1);
  const stalkA = Math.PI * (r0 + r1) * Math.hypot(1, r1 - r0);
  const slant = Math.hypot(cupR, cupH);
  const cupA = cupR > 0 ? 2 * Math.PI * cupR * slant : 0;
  const cupV = cupR > 0 ? 2 * Math.PI * cupR * slant * cupT : 0;
  let vRel = 0, aRel = 0, count = 1, s = 1;
  for (let l = 0; l < depth; l++) {
    vRel += count * s * s * s * (stalkV + cupV);
    aRel += count * s * s * (stalkA + cupA);
    if (l === depth - 1 && capR > 0) {
      vRel += count * s * s * s * (4 / 3) * Math.PI * capR ** 3;
      aRel += count * s * s * 4 * Math.PI * capR ** 2;
    }
    count *= kids;
    s *= ratio;
    if (count > 1e9) break;
  }
  const reach = (1 + jitter * 0.5 + cupH + cupR + capR + r1 + 0.1) * (1 - Math.pow(ratio, depth)) / (1 - ratio);
  const cupWater = cupR > 0.12 ? clamp(cupR * 0.9, 0, 1) * clamp(cupH / (cupR + 1e-3), 0.25, 1) : 0;
  return { adult, depth, kids, ratio, tilt, twist, r0, r1, cupR, cupH, cupT, attach, capR, jitter, grain, vRel, aRel, reach, cupWater };
}

export function decodeTraits(g: ArrayLike<number>): Traits {
  const verb = verbOf(g);
  const diet = weights(g, G.EAT_LIGHT, 6, 3);
  const gait = weights(g, G.GO_LIGHT, 6, 2);
  const rScale = verb === 2 ? 4 : 1;
  const r = 0.012 * Math.pow(30, g[G.RADIUS]) * rScale;
  const stationary = g[G.STEP] < 0.12;
  const step = stationary ? 0 : r * (0.4 + 3.6 * (g[G.STEP] - 0.12) / 0.88) / rScale ** 0.5;
  const prior = new Float32Array(5);
  for (let i = 0; i < 5; i++) prior[i] = 2.5 * (g[G.P_EXTEND + i] - 0.5);
  return {
    verb,
    second: verb === 2 ? 0 : 0.3 * g[G.SECOND] * g[G.SECOND],
    diet,
    gait,
    r,
    step,
    taper: 0.8 + 0.25 * g[G.TAPER],
    branch: 0.5 * g[G.BRANCH],
    maxTips: 1 + Math.min(5, Math.floor(g[G.TIPS] * 6)),
    embed: 0.85 * g[G.EMBED],
    grain: 0.3 * g[G.GRAIN],
    spread: 0.3 + 1.1 * g[G.SPREAD],
    fruit: verb === 0 && g[G.FRUIT] > 0.4 ? (g[G.FRUIT] - 0.4) / 0.6 : 0,
    flourish: decodeFlourish(g),
    pigmentMax: 0.75 * g[G.PIGMENT],
    prior,
    merge: g[G.MERGE],
    hosting: g[G.HOSTING],
    mutual: 2 * g[G.MUTUAL] - 1,
    dormancy: g[G.DORMANCY] < 0.3 ? 0 : (g[G.DORMANCY] - 0.3) / 0.7,
    invest: 0.3 + 2.2 * g[G.INVEST],
    dispersal: 0.3 + 6 * g[G.DISPERSAL],
    lifespan: 16 + Math.floor(180 * g[G.LIFESPAN]),
    mutRate: g[G.MUTRATE],
  };
}

const argmax = (a: ArrayLike<number>) => {
  let k = 0;
  for (let i = 1; i < a.length; i++) if (a[i] > a[k]) k = i;
  return k;
};

/**
 * Naming the powers: a sprite is named for what it does, not what it is.
 */
export function nameOf(t: Traits): string {
  const d = argmax(t.diet);
  const gt = argmax(t.gait);
  if (t.verb === 1) {
    const adj = ['sun-split', 'rain-fed', 'runoff', 'mineral', 'fog-etched', t.mutual < 0 ? 'parasitic' : 'symbiotic'][d];
    const noun = t.step === 0 ? 'pit' : ['hollow', 'alcove', 'channel', 'seep', 'groove', 'tafoni'][gt];
    return `${adj} ${noun}`;
  }
  if (t.verb === 2) {
    const adj = ['rising', 'rising', 'pooling', 'pooling', 'clinging', 'drifting'][gt];
    const noun = ['cloud', 'drizzle', 'spray', 'dust', 'mist', 'spore haze'][d];
    return `${adj} ${noun}`;
  }
  const adj = d === DIET.HOST ? (t.mutual >= 0 ? 'partnered' : 'parasitic') : ['sun-fed', 'rain-fed', 'stream', 'mineral', 'fog-fed', ''][d];
  let noun: string;
  if (t.fruit > 0 && t.flourish.cupR > 0) noun = 'cup-bearer';
  else if (t.fruit > 0 && t.flourish.capR > 0) noun = 'cap-bearer';
  else if (t.fruit > 0) noun = 'fruiting tuft';
  else if (t.step === 0) noun = 'cushion';
  else if (t.branch > 0.3 && t.maxTips > 3) noun = gt === GAIT.SURFACE ? 'rosette' : 'thicket';
  else noun = ['spire', 'spire', 'drape', 'runner', 'crust', 'tangle'][gt];
  return `${adj} ${noun}`.trim();
}

const TONES: Vec3[] = [
  [0.72, 0.77, 0.63], // pale grey-green (pixie cup)
  [0.70, 0.75, 0.35], // usnic yellow-green
  [0.30, 0.42, 0.14], // moss
  [0.60, 0.68, 0.69], // blue-grey foliose
  [0.55, 0.52, 0.34], // olive-tan
  [0.82, 0.83, 0.78], // reindeer pale
  [0.62, 0.36, 0.20], // rust crust
  [0.90, 0.88, 0.80], // mineral white
];
const CAPS: Vec3[] = [
  [0.86, 0.10, 0.07], // British-soldier red
  [0.88, 0.42, 0.10], // orange
  [0.42, 0.22, 0.12], // brown
  [0.93, 0.75, 0.55], // pale buff
];
const HAZES: Vec3[] = [
  [0.96, 0.95, 0.92], // light-fed: bright convective cloud
  [0.70, 0.77, 0.86], // rain: drizzle
  [0.72, 0.86, 0.92], // runoff: spray
  [0.78, 0.64, 0.46], // minerals: dust
  [0.80, 0.85, 0.92], // fog: mist
  [0.74, 0.80, 0.52], // host: spore haze
];

function pal(list: Vec3[], t: number): Vec3 {
  const x = clamp(t, 0, 0.9999) * (list.length - 1);
  const i = Math.floor(x), f = x - i;
  const a = list[i], b = list[Math.min(list.length - 1, i + 1)];
  return [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)];
}

/** Natural colour of a sprite's body. */
export function naturalColor(g: Float32Array, t: Traits, pigment: number, alive: boolean): Vec3 {
  if (t.verb === 2) {
    const c: Vec3 = [0, 0, 0];
    for (let i = 0; i < 6; i++) for (let k = 0; k < 3; k++) c[k] += HAZES[i][k] * t.diet[i];
    return c;
  }
  if (!alive) return [0.52, 0.49, 0.45];
  const base = pal(TONES, g[G.TONE]);
  const red: Vec3 = [0.55, 0.07, 0.06];
  const k = clamp(pigment * 1.1, 0, 0.85);
  return [lerp(base[0], red[0], k), lerp(base[1], red[1], k), lerp(base[2], red[2], k)];
}

export function capColor(g: Float32Array): Vec3 {
  return pal(CAPS, g[G.CAPHUE]);
}

export function lineageColor(hue: number, level = 0, alive = true): Vec3 {
  if (!alive) return hsl2rgb(hue, 0.15, 0.45);
  return hsl2rgb(hue + level * 0.018, 0.82, clamp(0.5 + level * 0.035, 0, 0.8));
}
