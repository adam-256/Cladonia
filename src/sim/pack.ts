import { BLOB, flourishBound, Spirits } from './spirits';
import { capColor, G, naturalColor } from './genome';
import { add, len, scale, sub } from '../math';

/**
 * Packs every body element in the world into a float texture, and builds a
 * uniform grid of entry lists so the GPU raymarcher only evaluates elements
 * near each ray sample.
 *
 * Entry kinds (t5.w integer part):
 *   0/1  flourish, dead/alive — a recursive fruiting body
 *   3/4  solid segment, alive/dead — a tapered capsule of built matter
 *   5    carve — a capsule removed from the rock
 *   6    haze puff — a ball of scattering density (no surface)
 *
 * Layout, 8 RGBA32F texels per entry:
 *   flourish: t0 base+bound, t1 quat, t2 (S,r0,r1,kids), t3 (ratio,tilt,twist,depth),
 *             t4 (cupR,cupH,cupT,capR), t5 (attach,jitter,grain,status), t6 rgb+refl, t7 cap rgb+owner
 *   segment/carve: t0 centre+bound, t1 a+ra, t2 b+rb, t3 (grain|blend, ...), t5.w status,
 *             t6 rgb+refl, t7.w owner
 *   puff:     t0 centre+radius, t3.x density, t5.w status, t6 rgb+refl, t7.w owner
 *
 * Owner indices (what a ray reports it hit) are sprite indices, then relics.
 */
export const TEX_W = 2048;
export const TEXELS = 8;
export const CELL_TEX_W = 1024;
export const LIST_TEX_W = 2048;
export const MAX_PER_CELL = 48;

export interface Packed {
  entries: number;
  sprites: number;
  data: Float32Array;
  dataH: number;
  gridMin: [number, number, number];
  cell: number;
  dims: [number, number, number];
  cells: Uint32Array;
  cellsH: number;
  list: Uint32Array;
  listH: number;
  overflow: number;
  /** Owner index -> sprite id (living, standing dead, or departed carver). */
  ownerIds: Uint32Array;
  ownerHue: Float32Array;
  ownerAlive: Uint8Array;
  ownerVerb: Uint8Array;
}

export function packWorld(w: Spirits): Packed {
  const sprites = w.sprites;
  let entries = w.relics.length;
  for (const s of sprites) entries += s.blobs.length;
  const nOwners = sprites.length + w.relics.length;
  const texels = Math.max(1, entries * TEXELS);
  const dataH = Math.max(1, Math.ceil(texels / TEX_W));
  const data = new Float32Array(TEX_W * dataH * 4);
  const cx = new Float64Array(entries), cy = new Float64Array(entries), cz = new Float64Array(entries), cr = new Float64Array(entries);
  const carveFirst = new Uint8Array(entries);
  const ownerIds = new Uint32Array(nOwners);
  const ownerHue = new Float32Array(nOwners);
  const ownerAlive = new Uint8Array(nOwners);
  const ownerVerb = new Uint8Array(nOwners);

  let e = 0;
  const put = (k: number, vals: ArrayLike<number>) => data.set(vals, e * TEXELS * 4 + k * 4);
  const bound = (x: number, y: number, z: number, r: number) => {
    cx[e] = x;
    cy[e] = y;
    cz[e] = z;
    cr[e] = r;
    put(0, [x, y, z, r]);
  };

  sprites.forEach((s, i) => {
    ownerIds[i] = s.id;
    ownerHue[i] = s.genome[G.HUE];
    ownerAlive[i] = s.alive ? 1 : 0;
    ownerVerb[i] = s.t.verb;
    const t = s.t;
    const seed = ((s.id % 65521) / 65536) * 0.5;
    const nat = naturalColor(s.genome, t, s.pigment, s.alive);
    const refl = s.alive ? 0.25 + s.pigment : 0.5;
    for (const b of s.blobs) {
      if (b.kind === BLOB.FLOURISH) {
        const fl = t.flourish;
        const cap = capColor(s.genome);
        bound(b.a[0], b.a[1], b.a[2], flourishBound(s, b));
        put(1, b.q ?? [0, 0, 0, 1]);
        put(2, [b.s, fl.r0, fl.r1, fl.kids]);
        put(3, [fl.ratio, fl.tilt, fl.twist, fl.depth]);
        put(4, [fl.cupR, fl.cupH, fl.cupT, fl.capR]);
        put(5, [fl.attach, fl.jitter, fl.grain, (s.alive ? 1 : 0) + seed]);
        put(6, [nat[0], nat[1], nat[2], refl]);
        put(7, [cap[0], cap[1], cap[2], i]);
      } else if (b.kind === BLOB.PUFF) {
        bound(b.a[0], b.a[1], b.a[2], b.ra);
        put(3, [b.s, 0, 0, 0]);
        put(5, [0, 0, 0, 6 + seed]);
        put(6, [nat[0], nat[1], nat[2], 0.6]);
        put(7, [0, 0, 0, i]);
      } else {
        const c = scale(add(b.a, b.b), 0.5);
        const half = len(sub(b.b, b.a)) / 2;
        const carve = b.kind === BLOB.CARVE;
        carveFirst[e] = carve ? 1 : 0;
        const k = carve ? 0.3 * Math.max(b.ra, b.rb) : 0;
        const grain = carve ? 0 : t.grain;
        bound(c[0], c[1], c[2], half + Math.max(b.ra, b.rb) * (1 + grain) + k);
        put(1, [b.a[0], b.a[1], b.a[2], b.ra]);
        put(2, [b.b[0], b.b[1], b.b[2], b.rb]);
        put(3, [carve ? k : grain, 0, 0, 0]);
        put(5, [0, 0, 0, (carve ? 5 : s.alive ? 3 : 4) + seed]);
        // Fans laid down by carvers are sediment-coloured.
        const col = carve || (t.verb === 1 && b.kind === BLOB.SEG) ? [0.6, 0.5, 0.39] : nat;
        put(6, [col[0], col[1], col[2], refl]);
        put(7, [0, 0, 0, i]);
      }
      e++;
    }
  });
  w.relics.forEach((r, k) => {
    const o = sprites.length + k;
    ownerIds[o] = r.owner;
    ownerHue[o] = r.hue;
    ownerAlive[o] = 0;
    ownerVerb[o] = 1;
    const b = r.blob;
    const c = scale(add(b.a, b.b), 0.5);
    const kb = 0.3 * Math.max(b.ra, b.rb);
    carveFirst[e] = 1;
    bound(c[0], c[1], c[2], len(sub(b.b, b.a)) / 2 + Math.max(b.ra, b.rb) + kb);
    put(1, [b.a[0], b.a[1], b.a[2], b.ra]);
    put(2, [b.b[0], b.b[1], b.b[2], b.rb]);
    put(3, [kb, 0, 0, 0]);
    put(5, [0, 0, 0, 5 + ((r.owner % 65521) / 65536) * 0.5]);
    put(6, [0.6, 0.5, 0.39, 0.5]);
    put(7, [0, 0, 0, o]);
    e++;
  });

  // Grid over the union of bounding spheres.
  let mnx = Infinity, mny = Infinity, mnz = Infinity, mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
  for (let i = 0; i < entries; i++) {
    mnx = Math.min(mnx, cx[i] - cr[i]);
    mny = Math.min(mny, cy[i] - cr[i]);
    mnz = Math.min(mnz, cz[i] - cr[i]);
    mxx = Math.max(mxx, cx[i] + cr[i]);
    mxy = Math.max(mxy, cy[i] + cr[i]);
    mxz = Math.max(mxz, cz[i] + cr[i]);
  }
  if (!isFinite(mnx)) {
    mnx = mny = mnz = 0;
    mxx = mxy = mxz = 1;
  }
  const ext = Math.max(mxx - mnx, mxy - mny, mxz - mnz);
  const cell = Math.max(0.08, ext / 80);
  mnx -= cell; mny -= cell; mnz -= cell;
  mxx += cell; mxy += cell; mxz += cell;
  const dims: [number, number, number] = [
    Math.max(1, Math.ceil((mxx - mnx) / cell)),
    Math.max(1, Math.ceil((mxy - mny) / cell)),
    Math.max(1, Math.ceil((mxz - mnz) / cell)),
  ];
  const nCells = dims[0] * dims[1] * dims[2];
  const counts = new Uint32Array(nCells);
  const visit = (i: number, fn: (c: number) => void) => {
    const r = cr[i] + cell; // dilate by one cell: steps never exceed a cell
    const x0 = Math.max(0, Math.floor((cx[i] - r - mnx) / cell)), x1 = Math.min(dims[0] - 1, Math.floor((cx[i] + r - mnx) / cell));
    const y0 = Math.max(0, Math.floor((cy[i] - r - mny) / cell)), y1 = Math.min(dims[1] - 1, Math.floor((cy[i] + r - mny) / cell));
    const z0 = Math.max(0, Math.floor((cz[i] - r - mnz) / cell)), z1 = Math.min(dims[2] - 1, Math.floor((cz[i] + r - mnz) / cell));
    for (let z = z0; z <= z1; z++)
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const bx = mnx + x * cell, by = mny + y * cell, bz = mnz + z * cell;
          const qx = Math.max(bx, Math.min(cx[i], bx + cell)) - cx[i];
          const qy = Math.max(by, Math.min(cy[i], by + cell)) - cy[i];
          const qz = Math.max(bz, Math.min(cz[i], bz + cell)) - cz[i];
          if (qx * qx + qy * qy + qz * qz <= r * r) fn(x + dims[0] * (y + dims[1] * z));
        }
  };
  for (let i = 0; i < entries; i++) visit(i, (c) => counts[c]++);
  const cellsH = Math.max(1, Math.ceil(nCells / CELL_TEX_W));
  const cells = new Uint32Array(CELL_TEX_W * cellsH * 2);
  let total = 0, overflow = 0;
  for (let c = 0; c < nCells; c++) {
    const k = Math.min(counts[c], MAX_PER_CELL);
    overflow += counts[c] - k;
    cells[c * 2] = total;
    cells[c * 2 + 1] = k;
    total += k;
  }
  const listH = Math.max(1, Math.ceil(total / LIST_TEX_W));
  const list = new Uint32Array(LIST_TEX_W * listH);
  const fill = new Uint32Array(nCells);
  // Carves first (the shader must finish shaping rock before culling solids
  // against it), then smaller elements: if a cell overflows, the giants are
  // what is lost (they are present in many neighbouring cells anyway).
  const order = Array.from({ length: entries }, (_, i) => i).sort((a, b) => carveFirst[b] - carveFirst[a] || cr[a] - cr[b]);
  for (const i of order)
    visit(i, (c) => {
      if (fill[c] < cells[c * 2 + 1]) list[cells[c * 2] + fill[c]++] = i;
    });

  return { entries, sprites: sprites.length, data, dataH, gridMin: [mnx, mny, mnz], cell, dims, cells, cellsH, list, listH, overflow, ownerIds, ownerHue, ownerAlive, ownerVerb };
}
