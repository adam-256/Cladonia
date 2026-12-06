import type { ScanResult } from '../gl/scanner';
import type { Packed } from '../sim/pack';
import type { Samples } from '../sim/spirits';
import { lineageColor } from '../sim/genome';
import { octDecode, Vec3 } from '../math';

export const NEVER = 0xffff;
/**
 * Set on a carved epoch when a dot was retired because a finer look
 * re-measured its surface: replaced, not lost, so it is never a ghost.
 */
export const RESOLVED = 0x8000;
/** The epoch at which a dot stopped existing (NEVER reads as 0x7fff). */
export const carvedAt = (v: number) => v & 0x7fff;

/** What a returned ray hit. */
export const PART = { ROCK: 0, STALK: 1, CUP_IN: 2, CUP_OUT: 3, CAP: 4, BODY: 5, CARVED: 6, HAZE: 7 } as const;

export interface ChunkData {
  n: number;
  pos: Float32Array; // 3n, relative to the scan origin
  nat: Uint8Array; // 4n: natural rgb + LiDAR intensity
  lin: Uint8Array; // 4n: lineage rgb + (part | dead << 3)
  org: Uint32Array; // n: sprite id (0 = bare rock)
}

/** Per-ray free distance and what each ray hit, kept for carving. */
export interface RayMap {
  tEnd: Float32Array; // w*h
  orgAt: Uint32Array; // w*h, sprite id hit (0 rock/miss)
  hit: Uint8Array; // w*h
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
export const bitsToFloat = (u: number) => {
  u32[0] = u;
  return f32[0];
};

export function decodeScale(sb: number): number {
  return sb >= 254 ? Infinity : Math.pow(2, sb / 10 - 14);
}

/** Did ray i echo in haze before its last return? */
export const echoed = (r: ScanResult, i: number) => !!r.d && (r.d[i * 4] & (1 << 24)) !== 0;

/**
 * Turn a display scan into cloud points (and the ray map for carving). A
 * ray that passed through mist gives two dots, as multi-return LiDAR does:
 * the faint first echo, then the last return from whatever stopped it.
 */
export function decodePoints(r: ScanResult, pk: Packed | null): { data: ChunkData; rays: RayMap } {
  const { w, h } = r.spec;
  const N = w * h;
  let n = 0;
  for (let i = 0; i < N; i++) {
    if (r.b[i * 4 + 1] & (1 << 24)) n++;
    if (echoed(r, i)) n++;
  }
  const pos = new Float32Array(n * 3);
  const nat = new Uint8Array(n * 4);
  const lin = new Uint8Array(n * 4);
  const org = new Uint32Array(n);
  const rays: RayMap = { tEnd: new Float32Array(N), orgAt: new Uint32Array(N), hit: new Uint8Array(N) };
  const linCache = new Map<number, Vec3>();
  const nOwners = pk ? pk.ownerIds.length : 0;
  let k = 0;
  const ownerColour = (owner: number, level: number): Vec3 | null => {
    if (owner < 0 || owner >= nOwners || !pk) return null;
    const key = owner * 16 + level;
    let cached = linCache.get(key);
    if (!cached) {
      cached = lineageColor(pk.ownerHue[owner], level, pk.ownerAlive[owner] === 1);
      linCache.set(key, cached);
    }
    return cached;
  };
  for (let i = 0; i < N; i++) {
    if (echoed(r, i)) {
      // First return: a faint echo from the mist.
      const c = r.c!, d = r.d!;
      pos[k * 3] = bitsToFloat(c[i * 4]);
      pos[k * 3 + 1] = bitsToFloat(c[i * 4 + 1]);
      pos[k * 3 + 2] = bitsToFloat(c[i * 4 + 2]);
      const col = c[i * 4 + 3];
      nat[k * 4] = col >>> 24;
      nat[k * 4 + 1] = (col >>> 16) & 255;
      nat[k * 4 + 2] = (col >>> 8) & 255;
      nat[k * 4 + 3] = col & 255;
      const owner = (d[i * 4] & 0xffff) - 1;
      const lc = ownerColour(owner, 0) ?? [0.5, 0.55, 0.6];
      org[k] = owner >= 0 && owner < nOwners && pk ? pk.ownerIds[owner] : 0;
      lin[k * 4] = Math.round(Math.min(1, lc[0]) * 255);
      lin[k * 4 + 1] = Math.round(Math.min(1, lc[1]) * 255);
      lin[k * 4 + 2] = Math.round(Math.min(1, lc[2]) * 255);
      lin[k * 4 + 3] = PART.HAZE;
      k++;
    }
    const b1 = r.b[i * 4 + 1];
    rays.tEnd[i] = bitsToFloat(r.b[i * 4 + 3]);
    if (!(b1 & (1 << 24))) continue;
    rays.hit[i] = 1;
    pos[k * 3] = bitsToFloat(r.a[i * 4]);
    pos[k * 3 + 1] = bitsToFloat(r.a[i * 4 + 1]);
    pos[k * 3 + 2] = bitsToFloat(r.a[i * 4 + 2]);
    const c = r.b[i * 4];
    nat[k * 4] = c >>> 24;
    nat[k * 4 + 1] = (c >>> 16) & 255;
    nat[k * 4 + 2] = (c >>> 8) & 255;
    nat[k * 4 + 3] = c & 255;
    const owner = (b1 & 0xffff) - 1;
    const part = (b1 >>> 16) & 15;
    const level = (b1 >>> 20) & 15;
    const dead = (b1 >>> 25) & 1;
    let lc: Vec3;
    const v = 0.07 + 0.22 * (nat[k * 4 + 3] / 255);
    if (owner < 0 || owner >= nOwners || !pk) {
      lc = [v * 1.05, v * 0.92, v * 0.85];
      org[k] = 0;
    } else {
      const cached = ownerColour(owner, level)!;
      lc = part === PART.CARVED ? [cached[0] * 0.55 + v * 0.4, cached[1] * 0.55 + v * 0.4, cached[2] * 0.55 + v * 0.4] : cached;
      org[k] = pk.ownerIds[owner];
      if (part !== PART.CARVED && part !== PART.HAZE) rays.orgAt[i] = org[k];
    }
    lin[k * 4] = Math.round(Math.min(1, lc[0]) * 255);
    lin[k * 4 + 1] = Math.round(Math.min(1, lc[1]) * 255);
    lin[k * 4 + 2] = Math.round(Math.min(1, lc[2]) * 255);
    lin[k * 4 + 3] = (part & 7) | (dead << 3);
    k++;
  }
  return { data: { n, pos, nat, lin, org }, rays };
}

/**
 * Light delivered by a scan, and where it landed. Every ray that strikes a
 * sprite's body (or scatters in its haze) deposits `energyPerRay`; every
 * `stride`-th solid hit becomes a candidate landing site for spores.
 */
export function accumulateLight(r: ScanResult, energyPerRay: number, light: Float64Array, samples: Samples | null, stride: number) {
  const { w, h, pattern, basis } = r.spec;
  const N = w * h;
  const o = r.origin;
  let s = 0;
  for (let i = 0; i < N; i++) {
    if (echoed(r, i)) {
      // The pulse's energy went to the mist (an unbiased split, ray by ray):
      // what lies behind the echo stays in its shade.
      const ho = (r.d![i * 4] & 0xffff) - 1;
      if (ho >= 0 && ho < light.length) light[ho] += energyPerRay;
      continue;
    }
    const b1 = r.b[i * 4 + 1];
    if (!(b1 & (1 << 24))) continue;
    const owner = (b1 & 0xffff) - 1;
    const part = (b1 >>> 16) & 15;
    if (owner >= 0 && owner < light.length && part !== PART.CARVED) light[owner] += energyPerRay;
    if (!samples || part === PART.HAZE) continue;
    if (++s % stride !== 0 || samples.n >= samples.water.length) continue;
    const j = samples.n++;
    const rx = bitsToFloat(r.a[i * 4]), ry = bitsToFloat(r.a[i * 4 + 1]), rz = bitsToFloat(r.a[i * 4 + 2]);
    samples.pos[j * 3] = o[0] + rx;
    samples.pos[j * 3 + 1] = o[1] + ry;
    samples.pos[j * 3 + 2] = o[2] + rz;
    const nrm = octDecode(r.a[i * 4 + 3]);
    samples.nrm[j * 3] = nrm[0];
    samples.nrm[j * 3 + 1] = nrm[1];
    samples.nrm[j * 3 + 2] = nrm[2];
    let lx: number, ly: number, lz: number;
    if (pattern === 2) {
      [lx, ly, lz] = basis[2];
    } else {
      const l = Math.hypot(rx, ry, rz) || 1;
      lx = -rx / l;
      ly = -ry / l;
      lz = -rz / l;
    }
    samples.toLight[j * 3] = lx;
    samples.toLight[j * 3 + 1] = ly;
    samples.toLight[j * 3 + 2] = lz;
    const misc = r.b[i * 4 + 2];
    samples.water[j] = (misc & 255) / 255;
    samples.scale[j] = decodeScale((misc >>> 8) & 255);
    samples.host[j] = part === PART.CARVED ? -1 : owner;
  }
}

/** Count of rays that returned, for HUD stats. */
export function countHits(r: ScanResult): number {
  let n = 0;
  const N = r.spec.w * r.spec.h;
  for (let i = 0; i < N; i++) if (r.b[i * 4 + 1] & (1 << 24)) n++;
  return n;
}
