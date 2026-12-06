// Deterministic randomness. The same integer hash exists in GLSL
// (see gl/shaders.ts `hash1`) so CPU and GPU can agree when they need to.

export function hash1(x: number): number {
  x = x >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

export const u2f = (h: number) => (h >>> 8) / 16777216;

/** sfc32: small, fast, good quality, serialisable state. */
export class Rng {
  s: Uint32Array;
  private spare: number | null = null;

  constructor(seed: number | Uint32Array) {
    if (seed instanceof Uint32Array) {
      this.s = new Uint32Array(seed);
    } else {
      this.s = new Uint32Array(4);
      let h = hash1(seed ^ 0x9e3779b9);
      for (let i = 0; i < 4; i++) {
        h = hash1(h + 0x6d2b79f5 * (i + 1));
        this.s[i] = h;
      }
      for (let i = 0; i < 12; i++) this.u32();
    }
  }

  u32(): number {
    const s = this.s;
    const t = (((s[0] + s[1]) >>> 0) + s[3]) >>> 0;
    s[3] = (s[3] + 1) >>> 0;
    s[0] = s[1] ^ (s[1] >>> 9);
    s[1] = (s[2] + (s[2] << 3)) >>> 0;
    s[2] = (s[2] << 21) | (s[2] >>> 11);
    s[2] = (s[2] + t) >>> 0;
    return t;
  }

  /** Uniform in [0, 1). */
  next(): number {
    return this.u32() / 4294967296;
  }

  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }

  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  /** Standard normal (Box–Muller with a cached spare). */
  normal(): number {
    if (this.spare !== null) {
      const v = this.spare;
      this.spare = null;
      return v;
    }
    let u = 0, v = 0;
    while (u <= 1e-12) u = this.next();
    v = this.next();
    const r = Math.sqrt(-2 * Math.log(u));
    this.spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  }

  /** Uniform direction on the unit sphere. */
  unitVec(): [number, number, number] {
    const z = this.range(-1, 1);
    const a = this.next() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    return [r * Math.cos(a), z, r * Math.sin(a)];
  }

  state(): number[] {
    return Array.from(this.s);
  }
}
