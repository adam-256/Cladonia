import type { ScanResult, ScanSpec } from '../gl/scanner';
import type { Vec3 } from '../math';
import { clamp } from '../math';
import { hash1, u2f } from './rng';

/**
 * The shared field: the only way sprites affect one another besides
 * blocking each other's rays. Like Fraser Price's field tensor, sprites
 * read it, absorb from it and write to it.
 *
 * It lives on a grid over the glade. Its height is not computed from the
 * world's equations; it is *measured* by rain — a straight-down scan whose
 * rays are raindrops landing on the first surface they meet.
 */
export interface Fields {
  n: number;
  cell: number;
  x0: number;
  z0: number;
  /** Top surface height, as rain found it (bodies included). */
  top: Float32Array;
  /**
   * Rock height: where rain reached bare or carved rock, what it measured;
   * under bodies, the last time it was seen. Water routes over this.
   */
  H: Float32Array;
  /** 1 where rain reached bare (or carved) rock, 0 where a sprite took it. */
  ground: Uint8Array;
  /** Surface after depressions fill with water. */
  filled: Float32Array;
  /** Standing water depth. */
  pond: Float32Array;
  /** Where each cell drains to (-1 = leaves the glade). */
  rcv: Int32Array;
  /** Rain-weighted upstream area (m^2) draining through each cell. */
  acc: Float32Array;
  slope: Float32Array;
  /** Stream power sqrt(A)·S: the runoff's capacity to cut. */
  power: Float32Array;
  wet: Float32Array;
  fog: Float32Array;
  mineral: Float32Array;
  /** Fraction of the sun's rays reaching the ground here this epoch. */
  lit: Float32Array;
  /** Cells in flood order (outlets first). */
  order: Int32Array;
  /** Per-epoch writes by sprites, folded in by updateFields. */
  dew: Float32Array;
  mineralIn: Float32Array;
  fogSink: Float32Array;
  litRays: Float32Array;
  rain: number;
  wind: [number, number];
}

export function createFields(n: number, cell: number): Fields {
  const N = n * n;
  return {
    n,
    cell,
    x0: (-n * cell) / 2,
    z0: (-n * cell) / 2,
    top: new Float32Array(N),
    H: new Float32Array(N),
    ground: new Uint8Array(N),
    filled: new Float32Array(N),
    pond: new Float32Array(N),
    rcv: new Int32Array(N).fill(-1),
    acc: new Float32Array(N),
    slope: new Float32Array(N),
    power: new Float32Array(N),
    wet: new Float32Array(N).fill(0.2),
    fog: new Float32Array(N).fill(0.05),
    mineral: new Float32Array(N).fill(0.02),
    lit: new Float32Array(N).fill(1),
    order: new Int32Array(N),
    dew: new Float32Array(N),
    mineralIn: new Float32Array(N),
    fogSink: new Float32Array(N),
    litRays: new Float32Array(N),
    rain: 1,
    wind: [1, 0],
  };
}

export function cellOf(f: Fields, x: number, z: number): number {
  const i = Math.floor((x - f.x0) / f.cell), j = Math.floor((z - f.z0) / f.cell);
  if (i < 0 || j < 0 || i >= f.n || j >= f.n) return -1;
  return j * f.n + i;
}

export function cellCenter(f: Fields, c: number): [number, number] {
  const i = c % f.n, j = (c / f.n) | 0;
  return [f.x0 + (i + 0.5) * f.cell, f.z0 + (j + 0.5) * f.cell];
}

/** Bilinear sample of a field array at world (x, z). */
export function sampleField(f: Fields, a: Float32Array, x: number, z: number): number {
  const u = clamp((x - f.x0) / f.cell - 0.5, 0, f.n - 1.001), v = clamp((z - f.z0) / f.cell - 0.5, 0, f.n - 1.001);
  const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
  const k = j * f.n + i;
  const a0 = a[k] + (a[k + 1] - a[k]) * fu;
  const a1 = a[k + f.n] + (a[k + f.n + 1] - a[k + f.n]) * fu;
  return a0 + (a1 - a0) * fv;
}

/** Gradient of a field array at (x, z), per metre. */
export function gradField(f: Fields, a: Float32Array, x: number, z: number): [number, number] {
  const h = f.cell;
  return [
    (sampleField(f, a, x + h, z) - sampleField(f, a, x - h, z)) / (2 * h),
    (sampleField(f, a, x, z + h) - sampleField(f, a, x, z - h)) / (2 * h),
  ];
}

export function inside(f: Fields, x: number, z: number, margin = 0): boolean {
  const ext = f.n * f.cell;
  return x >= f.x0 + margin && z >= f.z0 + margin && x < f.x0 + ext - margin && z < f.z0 + ext - margin;
}

/** Rain: a straight-down orthographic scan, one drop per cell centre. */
export function rainSpec(f: Fields, seed: number): ScanSpec {
  const half = (f.n * f.cell) / 2;
  return {
    pattern: 2,
    origin: [f.x0 + half, 70, f.z0 + half],
    basis: [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
    half: [half, half],
    w: f.n,
    h: f.n,
    alpha: 0,
    footprint: f.cell * 0.5,
    maxT: 140,
    maxSteps: 160,
    seed,
    jitter: 0,
  };
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bits = (u: number) => ((u32[0] = u), f32[0]);

/**
 * Read where rain landed: the height map, and how much rain each sprite's
 * body caught (cups catch it all; other parts shed most of it).
 * `caught[owner]` receives drops (multiply by rain × cell² for volume).
 */
export function readRain(r: ScanResult, f: Fields, caught: Float64Array, first = false) {
  const n = f.n;
  for (let py = 0; py < n; py++) {
    const j = n - 1 - py;
    for (let px = 0; px < n; px++) {
      const k = py * n + px;
      const c = j * n + px;
      const b1 = r.b[k * 4 + 1];
      if (!(b1 & (1 << 24))) {
        f.H[c] = f.top[c] = -40;
        f.ground[c] = 1;
        continue;
      }
      const y = r.origin[1] + bits(r.a[k * 4 + 1]);
      f.top[c] = y;
      const part = (b1 >>> 16) & 15;
      const owner = (b1 & 0xffff) - 1;
      const isGround = part === 0 || part === 6;
      f.ground[c] = isGround ? 1 : 0;
      if (isGround || first) f.H[c] = y;
      if (!isGround && owner >= 0 && owner < caught.length) caught[owner] += part === 2 ? 1 : 0.35;
    }
  }
}

/** How much of the sun reached the ground in each cell. */
export function readLit(r: ScanResult, f: Fields, spacing: number, sunY: number) {
  f.litRays.fill(0);
  const N = r.spec.w * r.spec.h;
  const o = r.origin;
  for (let k = 0; k < N; k++) {
    // Sun that echoed in mist did not reach the ground.
    if (r.d && r.d[k * 4] & (1 << 24)) continue;
    const b1 = r.b[k * 4 + 1];
    if (!(b1 & (1 << 24))) continue;
    const part = (b1 >>> 16) & 15;
    if (part !== 0 && part !== 6) continue;
    const c = cellOf(f, o[0] + bits(r.a[k * 4]), o[2] + bits(r.a[k * 4 + 2]));
    if (c >= 0) f.litRays[c]++;
  }
  const expected = Math.max(1e-6, (f.cell * f.cell * Math.abs(sunY)) / (spacing * spacing));
  for (let c = 0; c < f.n * f.n; c++) f.lit[c] = Math.min(1, f.litRays[c] / expected);
}

// --- priority-flood depression filling and drainage (Barnes et al. 2014) ---

class Heap {
  k: Float64Array;
  v: Int32Array;
  size = 0;
  constructor(cap: number) {
    this.k = new Float64Array(cap);
    this.v = new Int32Array(cap);
  }
  push(key: number, val: number) {
    let i = this.size++;
    const { k, v } = this;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): number {
    const { k, v } = this;
    const top = v[0];
    const lk = k[--this.size], lv = v[this.size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.size) break;
      if (c + 1 < this.size && k[c + 1] < k[c]) c++;
      if (k[c] >= lk) break;
      k[i] = k[c];
      v[i] = v[c];
      i = c;
    }
    k[i] = lk;
    v[i] = lv;
    return top;
  }
}

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DZ = [0, 0, 1, -1, 1, -1, 1, -1];
const DD = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];

/** Fill depressions, route water, accumulate drainage, compute stream power. */
export function route(f: Fields) {
  const { n, H, filled, rcv, acc, order, slope, power, pond } = f;
  const N = n * n;
  const seen = new Uint8Array(N);
  const heap = new Heap(N);
  for (let c = 0; c < N; c++) {
    const i = c % n, j = (c / n) | 0;
    if (i === 0 || j === 0 || i === n - 1 || j === n - 1 || H[c] < -30) {
      seen[c] = 1;
      filled[c] = H[c];
      rcv[c] = -1;
      heap.push(H[c], c);
    }
  }
  let m = 0;
  const eps = 1e-4 * f.cell;
  while (heap.size) {
    const c = heap.pop();
    order[m++] = c;
    const i = c % n, j = (c / n) | 0;
    for (let d = 0; d < 8; d++) {
      const ii = i + DX[d], jj = j + DZ[d];
      if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
      const nb = jj * n + ii;
      if (seen[nb]) continue;
      seen[nb] = 1;
      filled[nb] = Math.max(H[nb], filled[c] + eps * DD[d]);
      rcv[nb] = c;
      heap.push(filled[nb], nb);
    }
  }
  const cellA = f.cell * f.cell;
  for (let c = 0; c < N; c++) {
    acc[c] = f.rain * cellA;
    pond[c] = Math.min(1.5, Math.max(0, filled[c] - H[c] - 2e-3));
  }
  for (let k = N - 1; k >= 0; k--) {
    const c = order[k];
    const r = rcv[c];
    if (r >= 0) acc[r] += acc[c];
  }
  for (let c = 0; c < N; c++) {
    const r = rcv[c];
    if (r < 0) {
      slope[c] = 0;
      power[c] = 0;
      continue;
    }
    const ri = r % n, ci = c % n;
    const dist = f.cell * (ri !== ci && ((r / n) | 0) !== ((c / n) | 0) ? Math.SQRT2 : 1);
    slope[c] = Math.max(0, H[c] - H[r]) / dist;
    power[c] = Math.sqrt(acc[c]) * Math.min(slope[c], 3);
  }
}

/** Rain intensity for an epoch: wet and dry seasons, with weather noise. */
export function rainAt(seed: number, epoch: number): number {
  const ph = u2f(hash1(seed ^ 0x2a)) * 6.283;
  const noise = u2f(hash1(seed * 31 + epoch * 7919)) - 0.5;
  return Math.max(0.08, 1 + 0.75 * Math.sin(epoch * 0.23 + ph) + 0.35 * noise);
}

export function windAt(seed: number, epoch: number): [number, number] {
  const a = u2f(hash1(seed ^ 0x77)) * 6.283 + 0.5 * Math.sin(epoch * 0.13) + epoch * 0.04;
  const s = 0.6 + 0.5 * Math.sin(epoch * 0.31 + 1.1);
  return [Math.cos(a) * s, Math.sin(a) * s];
}

const scratch = { a: new Float32Array(0) };

function blur(f: Fields, a: Float32Array) {
  const n = f.n;
  if (scratch.a.length !== a.length) scratch.a = new Float32Array(a.length);
  const t = scratch.a;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const c = j * n + i;
      const l = i > 0 ? a[c - 1] : a[c], r = i < n - 1 ? a[c + 1] : a[c];
      t[c] = (l + 2 * a[c] + r) * 0.25;
    }
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const c = j * n + i;
      const u = j > 0 ? t[c - n] : t[c], d = j < n - 1 ? t[c + n] : t[c];
      a[c] = (u + 2 * t[c] + d) * 0.25;
    }
}

/**
 * One epoch of the field's own dynamics, after sprites have written to it:
 * wetting and drying, fog rising from wet ground and pooling in hollows,
 * minerals released by carving washed downstream.
 */
export function updateFields(f: Fields) {
  const { n, wet, fog, mineral, lit, pond, acc, power, rcv, order } = f;
  const N = n * n;
  const cellA = f.cell * f.cell;
  const rainN = f.rain;
  for (let c = 0; c < N; c++) {
    const flowW = 0.22 * Math.tanh(Math.log1p(acc[c] / cellA / rainN) / 5);
    const pondW = 0.6 * clamp(pond[c] / 0.04, 0, 1);
    const dry = 0.22 + 0.45 * lit[c];
    wet[c] = clamp(wet[c] * (1 - dry) + 0.16 * rainN + flowW + pondW + f.dew[c], 0, 1);
    // Evaporation feeds the fog; sunlit wet rock steams most.
    fog[c] = fog[c] * 0.6 + wet[c] * (0.04 + 0.12 * lit[c]) * Math.min(1.5, rainN) + 0.05 * pondW - f.fogSink[c];
  }
  // Cold air drains downhill and pools in hollows; wind carries the rest.
  for (let k = N - 1; k >= 0; k--) {
    const c = order[k];
    const r = rcv[c];
    if (r >= 0) {
      const t = fog[c] * 0.25 * (1 - lit[c] * 0.5);
      fog[c] -= t;
      fog[r] += t;
    }
  }
  advect(f, fog, f.wind[0], f.wind[1]);
  blur(f, fog);
  for (let c = 0; c < N; c++) fog[c] = clamp(fog[c], 0, 1);

  // Wet-dry cycling weathers salts and iron out of the stone, most where sun dries it.
  for (let c = 0; c < N; c++) mineral[c] = mineral[c] * 0.93 + f.mineralIn[c] + 0.004 * wet[c] * (1 + 2 * lit[c]);
  for (let k = N - 1; k >= 0; k--) {
    const c = order[k];
    const r = rcv[c];
    if (r < 0) continue;
    const carried = mineral[c] * Math.min(0.85, power[c] * 0.6);
    mineral[c] -= carried;
    mineral[r] += carried;
  }
  for (let c = 0; c < N; c++) mineral[c] = clamp(mineral[c], 0, 4);
  f.dew.fill(0);
  f.mineralIn.fill(0);
  f.fogSink.fill(0);
}

function advect(f: Fields, a: Float32Array, wx: number, wz: number) {
  const n = f.n;
  if (scratch.a.length !== a.length) scratch.a = new Float32Array(a.length);
  const t = scratch.a;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = clamp(i - wx, 0, n - 1.001), z = clamp(j - wz, 0, n - 1.001);
      const i0 = Math.floor(x), j0 = Math.floor(z), fx = x - i0, fz = z - j0;
      const k = j0 * n + i0;
      const a0 = a[k] + (a[k + 1] - a[k]) * fx;
      const a1 = a[k + n] + (a[k + n + 1] - a[k + n]) * fx;
      t[j * n + i] = a0 + (a1 - a0) * fz;
    }
  a.set(t);
}

/** Field values the GPU uses to colour rock: wet, mineral, drainage, sun. */
export function fieldTexture(f: Fields): Float32Array {
  const N = f.n * f.n;
  const out = new Float32Array(N * 4);
  const cellA = f.cell * f.cell;
  for (let c = 0; c < N; c++) {
    out[c * 4] = f.wet[c];
    out[c * 4 + 1] = Math.min(1, f.mineral[c] * 2);
    out[c * 4 + 2] = clamp(Math.log1p(f.acc[c] / cellA) / 7, 0, 1);
    out[c * 4 + 3] = f.lit[c];
  }
  return out;
}

/** Downhill unit direction (x, z) at a cell, from its drainage receiver. */
export function downhill(f: Fields, c: number): [number, number] {
  const r = f.rcv[c];
  if (r < 0) return [0, 0];
  const [x0, z0] = cellCenter(f, c), [x1, z1] = cellCenter(f, r);
  const l = Math.hypot(x1 - x0, z1 - z0) || 1;
  return [(x1 - x0) / l, (z1 - z0) / l];
}

/** The upstream neighbour carrying the most water into c (headward direction). */
export function upstream(f: Fields, c: number): number {
  const n = f.n, i = c % n, j = (c / n) | 0;
  let best = -1, ba = 0;
  for (let d = 0; d < 8; d++) {
    const ii = i + DX[d], jj = j + DZ[d];
    if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
    const nb = jj * n + ii;
    if (f.rcv[nb] === c && f.acc[nb] > ba) {
      ba = f.acc[nb];
      best = nb;
    }
  }
  return best;
}

export function surfaceY(f: Fields, x: number, z: number): number {
  return sampleField(f, f.H, x, z);
}

export function surfacePoint(f: Fields, x: number, z: number): Vec3 {
  return [x, surfaceY(f, x, z), z];
}
