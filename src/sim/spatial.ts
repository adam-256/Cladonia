/** Uniform hash grid over 3D points (CPU side). */
export class SpatialHash {
  private cells = new Map<number, number[]>();
  constructor(public cell: number) {}

  private key(ix: number, iy: number, iz: number): number {
    // Mix into a 32-bit key; collisions only cost a few extra distance checks.
    return (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) | 0;
  }

  clear() {
    this.cells.clear();
  }

  insert(i: number, x: number, y: number, z: number) {
    const k = this.key(Math.floor(x / this.cell), Math.floor(y / this.cell), Math.floor(z / this.cell));
    let a = this.cells.get(k);
    if (!a) this.cells.set(k, (a = []));
    a.push(i);
  }

  /** Calls fn(index) for every item in cells overlapping the sphere (x,y,z,r). */
  query(x: number, y: number, z: number, r: number, fn: (i: number) => void) {
    const c = this.cell;
    const x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c);
    const y0 = Math.floor((y - r) / c), y1 = Math.floor((y + r) / c);
    const z0 = Math.floor((z - r) / c), z1 = Math.floor((z + r) / c);
    // Guard against pathological radii: clamp the visited block.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 4096) return;
    const seen = new Set<number>();
    for (let ix = x0; ix <= x1; ix++)
      for (let iy = y0; iy <= y1; iy++)
        for (let iz = z0; iz <= z1; iz++) {
          const k = this.key(ix, iy, iz);
          if (seen.has(k)) continue;
          seen.add(k);
          const a = this.cells.get(k);
          if (a) for (const i of a) fn(i);
        }
  }
}
