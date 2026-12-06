import type { Vec3 } from '../math';
import { NEVER, RESOLVED, RayMap } from './decode';

/** Geometry of a scan, enough to project any world point into its rays. */
export interface ScanGeom {
  pattern: 0 | 1 | 2;
  origin: Vec3;
  basis: [Vec3, Vec3, Vec3];
  half: [number, number];
  w: number;
  h: number;
  alpha: number;
}

export interface Carvable {
  origin: Vec3;
  pos: Float32Array;
  org: Uint32Array;
  carved: Uint16Array;
  n: number;
  alpha: number;
  foot0: number;
}

/**
 * Project a world-space offset (point - scan origin) into continuous ray
 * coordinates [px, py] (pixel centres at integers) and its range. Returns
 * null if the ray pattern never looked that way.
 */
export function projectToRays(g: ScanGeom, vx: number, vy: number, vz: number): [number, number, number] | null {
  const [R, U, B] = g.basis;
  const lx = vx * R[0] + vy * R[1] + vz * R[2];
  const ly = vx * U[0] + vy * U[1] + vz * U[2];
  const lz = vx * B[0] + vy * B[1] + vz * B[2];
  const d = Math.sqrt(lx * lx + ly * ly + lz * lz);
  let nx: number, ny: number;
  if (g.pattern === 0) {
    if (lz >= -1e-12) return null;
    nx = lx / -lz / g.half[0];
    ny = ly / -lz / g.half[1];
    if (nx < -1 || nx > 1 || ny < -1 || ny > 1) return null;
  } else if (g.pattern === 1) {
    nx = Math.atan2(lx, -lz) / Math.PI;
    ny = Math.atan2(ly, Math.hypot(lx, lz)) / g.half[1];
    if (ny < -1 || ny > 1) return null;
  } else return null;
  return [((nx + 1) / 2) * g.w - 0.5, ((ny + 1) / 2) * g.h - 0.5, d];
}

/**
 * Free-space carving. Any old point that the new scan's rays passed straight
 * through no longer exists: it is marked carved at `epoch` (kept as a ghost
 * for history). A point on the same sprite that the sprite has since grown
 * past is retired the same way, and so is a coarse point on a surface a much
 * finer scan has now resolved. Old points finer than the new beam are left
 * alone: a coarse look cannot overrule a close one.
 */
export function carveChunk(c: Carvable, g: ScanGeom, rays: RayMap, epoch: number, start = 0, end = c.n): number {
  const ox = c.origin[0] - g.origin[0], oy = c.origin[1] - g.origin[1], oz = c.origin[2] - g.origin[2];
  const { w, h } = g;
  const wrap = g.pattern === 1;
  let carvedCount = 0;
  for (let i = start; i < end; i++) {
    if (c.carved[i] !== NEVER) continue;
    const px = c.pos[i * 3], py = c.pos[i * 3 + 1], pz = c.pos[i * 3 + 2];
    const pr = projectToRays(g, ox + px, oy + py, oz + pz);
    if (!pr) continue;
    const [u, v, d] = pr;
    const newFoot = d * g.alpha;
    const oldFoot = Math.hypot(px, py, pz) * c.alpha + c.foot0;
    if (oldFoot < newFoot * 0.35) continue;
    const margin = 2.5 * newFoot + oldFoot + 1e-5 * d + 1e-7;
    let x0 = Math.floor(u), y0 = Math.floor(v);
    let x1 = x0 + 1;
    const y1 = y0 + 1;
    if (y0 < 0 || y1 >= h) continue;
    if (wrap) {
      x0 = ((x0 % w) + w) % w;
      x1 = ((x1 % w) + w) % w;
    } else if (x0 < 0 || x1 >= w) continue;
    const a = y0 * w + x0, b = y0 * w + x1, e = y1 * w + x0, f = y1 * w + x1;
    const minT = Math.min(rays.tEnd[a], rays.tEnd[b], rays.tEnd[e], rays.tEnd[f]);
    if (minT > d + margin) {
      c.carved[i] = epoch;
      carvedCount++;
      continue;
    }
    // Resolved: a much finer look confirms the surface where a coarse dot
    // sat. The fine dots now stand for it, so the coarse one retires.
    if (newFoot < oldFoot * 0.75 && rays.hit[a] && rays.hit[b] && rays.hit[e] && rays.hit[f]) {
      const tol = 1.5 * oldFoot + 2.5 * newFoot;
      const maxT = Math.max(rays.tEnd[a], rays.tEnd[b], rays.tEnd[e], rays.tEnd[f]);
      if (Math.abs(minT - d) < tol && Math.abs(maxT - d) < tol) {
        c.carved[i] = epoch | RESOLVED;
        carvedCount++;
        continue;
      }
    }
    // Superseded: the same body now intercepts this ray in front of the old dot.
    const id = c.org[i];
    if (id !== 0) {
      const nx = Math.round(u), ny = Math.round(v);
      const k = ny * w + (wrap ? ((nx % w) + w) % w : Math.min(w - 1, Math.max(0, nx)));
      if (rays.hit[k] && rays.orgAt[k] === id && rays.tEnd[k] < d - margin) {
        c.carved[i] = epoch;
        carvedCount++;
      }
    }
  }
  return carvedCount;
}
