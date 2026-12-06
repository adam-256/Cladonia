import type { GL, Program } from '../gl/glutil';
import type { ChunkData } from '../scan/decode';
import { carvedAt, NEVER } from '../scan/decode';
import type { Carvable, ScanGeom } from '../scan/carve';
import type { Vec3 } from '../math';

export interface ViewParams {
  camPos: Vec3;
  view: Float32Array;
  focal: [number, number];
  logF: number;
  nearS: number;
  pxPerUnit: number;
  palette: number;
  viewEpoch: number;
  maxEpoch: number;
  ptScale: number;
  minPx: number;
  maxPx: number;
  now: number;
  focusD: number;
}

let nextChunkId = 1;

export class Chunk implements Carvable {
  id = nextChunkId++;
  n: number;
  pos: Float32Array;
  nat: Uint8Array;
  lin: Uint8Array;
  org: Uint32Array;
  carved: Uint16Array;
  center: Vec3 = [0, 0, 0];
  radius = 0;
  vao: WebGLVertexArrayObject | null = null;
  vbo: WebGLBuffer | null = null;
  cbo: WebGLBuffer | null = null;
  dirty = false;
  live: number;

  constructor(
    data: ChunkData,
    public origin: Vec3,
    public epoch: number,
    public alpha: number,
    public foot0: number,
    public revealAt: number,
    public sweep: number,
    public geom: ScanGeom | null,
    carved?: Uint16Array,
  ) {
    this.n = data.n;
    this.pos = data.pos;
    this.nat = data.nat;
    this.lin = data.lin;
    this.org = data.org;
    this.carved = carved ?? new Uint16Array(data.n).fill(NEVER);
    this.live = 0;
    let mx = Infinity, my = Infinity, mz = Infinity, Mx = -Infinity, My = -Infinity, Mz = -Infinity;
    for (let i = 0; i < this.n; i++) {
      const x = this.pos[i * 3], y = this.pos[i * 3 + 1], z = this.pos[i * 3 + 2];
      if (x < mx) mx = x; if (x > Mx) Mx = x;
      if (y < my) my = y; if (y > My) My = y;
      if (z < mz) mz = z; if (z > Mz) Mz = z;
      if (this.carved[i] === NEVER) this.live++;
    }
    if (this.n) {
      const c: Vec3 = [(mx + Mx) / 2, (my + My) / 2, (mz + Mz) / 2];
      this.center = [origin[0] + c[0], origin[1] + c[1], origin[2] + c[2]];
      this.radius = Math.hypot(Mx - mx, My - my, Mz - mz) / 2;
    }
  }

  upload(gl: GL) {
    const n = this.n;
    const buf = new ArrayBuffer(n * 20);
    const f = new Float32Array(buf);
    const u = new Uint8Array(buf);
    for (let i = 0; i < n; i++) {
      f[i * 5] = this.pos[i * 3];
      f[i * 5 + 1] = this.pos[i * 3 + 1];
      f[i * 5 + 2] = this.pos[i * 3 + 2];
      u.set(this.nat.subarray(i * 4, i * 4 + 4), i * 20 + 12);
      u.set(this.lin.subarray(i * 4, i * 4 + 4), i * 20 + 16);
    }
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buf, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 20, 12);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 20, 16);
    this.cbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.carved, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_SHORT, 2, 0);
    gl.bindVertexArray(null);
  }

  syncCarved(gl: GL) {
    if (!this.dirty || !this.cbo) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.carved);
    this.dirty = false;
    let live = 0;
    for (let i = 0; i < this.n; i++) if (this.carved[i] === NEVER) live++;
    this.live = live;
  }

  dispose(gl: GL) {
    if (this.vao) gl.deleteVertexArray(this.vao);
    if (this.vbo) gl.deleteBuffer(this.vbo);
    if (this.cbo) gl.deleteBuffer(this.cbo);
    this.vao = this.vbo = this.cbo = null;
  }
}

export interface Pick {
  chunk: Chunk;
  index: number;
  world: Vec3;
  depth: number;
  org: number;
}

export class Cloud {
  chunks: Chunk[] = [];
  constructor(private gl: GL, public maxPoints: number) {}

  get total() {
    let t = 0;
    for (const c of this.chunks) t += c.n;
    return t;
  }

  get liveTotal() {
    let t = 0;
    for (const c of this.chunks) t += c.live;
    return t;
  }

  add(c: Chunk) {
    c.upload(this.gl);
    this.chunks.push(c);
    this.evict();
  }

  /** Oldest scans fade from memory first, like the earliest strata eroding. */
  evict() {
    let total = this.total;
    while (total > this.maxPoints && this.chunks.length > 1) {
      const c = this.chunks.shift()!;
      total -= c.n;
      c.dispose(this.gl);
    }
  }

  clear() {
    for (const c of this.chunks) c.dispose(this.gl);
    this.chunks = [];
  }

  /** pass: 0 solid dots, 1 ghosts of carved dots, 2 mist echoes */
  draw(p: Program, v: ViewParams, pass: 0 | 1 | 2) {
    const ghost = pass === 1;
    const gl = this.gl;
    p.use();
    p.m3('uView', v.view);
    p.f2('uFocal', v.focal[0], v.focal[1]);
    p.f1('uLogF', v.logF);
    p.f1('uNearS', v.nearS);
    p.f1('uPxPerUnit', v.pxPerUnit);
    p.f1('uPtScale', v.ptScale);
    p.f1('uMinPx', v.minPx);
    p.f1('uMaxPx', v.maxPx);
    p.i1('uPalette', v.palette);
    p.f1('uViewEpoch', v.viewEpoch);
    p.f1('uMaxEpoch', v.maxEpoch);
    p.i1('uGhost', pass);
    p.f1('uFocusD', v.focusD);
    for (const c of this.chunks) {
      if (!c.vao || c.n === 0) continue;
      if (c.epoch > v.viewEpoch) continue;
      if (pass === 2 && c.epoch < v.viewEpoch) continue;
      if (ghost && c.live === c.n && c.epoch <= v.viewEpoch && v.viewEpoch >= v.maxEpoch) continue;
      c.syncCarved(gl);
      p.f3('uOffset', c.origin[0] - v.camPos[0], c.origin[1] - v.camPos[1], c.origin[2] - v.camPos[2]);
      p.f1('uOriginY', c.origin[1]);
      p.f1('uAlpha', c.alpha);
      p.f1('uFoot0', c.foot0);
      p.f1('uEpoch', c.epoch);
      p.f1('uFresh', (v.now - c.revealAt) / 1000);
      p.f1('uSweep', c.sweep);
      p.f1('uCount', c.n);
      gl.bindVertexArray(c.vao);
      gl.drawArrays(gl.POINTS, 0, c.n);
    }
    gl.bindVertexArray(null);
  }

  /** Nearest visible dot to a screen ray, within a few pixels. */
  pick(ro: Vec3, rd: Vec3, pixAngle: number, viewEpoch: number, radiusPx = 7): Pick | null {
    let best: Pick | null = null;
    const tolA = pixAngle * radiusPx;
    for (const c of this.chunks) {
      if (c.epoch > viewEpoch || c.n === 0) continue;
      const cx = c.center[0] - ro[0], cy = c.center[1] - ro[1], cz = c.center[2] - ro[2];
      const tc = cx * rd[0] + cy * rd[1] + cz * rd[2];
      const perp = Math.sqrt(Math.max(0, cx * cx + cy * cy + cz * cz - tc * tc));
      if (tc < -c.radius) continue;
      if (perp - c.radius > (Math.abs(tc) + c.radius) * tolA * 2 + 1e-9) continue;
      const ox = c.origin[0] - ro[0], oy = c.origin[1] - ro[1], oz = c.origin[2] - ro[2];
      for (let i = 0; i < c.n; i++) {
        if (carvedAt(c.carved[i]) <= viewEpoch) continue;
        const vx = ox + c.pos[i * 3], vy = oy + c.pos[i * 3 + 1], vz = oz + c.pos[i * 3 + 2];
        const t = vx * rd[0] + vy * rd[1] + vz * rd[2];
        if (t <= 0 || (best && t >= best.depth)) continue;
        const p2 = vx * vx + vy * vy + vz * vz - t * t;
        const foot = Math.hypot(c.pos[i * 3], c.pos[i * 3 + 1], c.pos[i * 3 + 2]) * c.alpha + c.foot0;
        const tol = t * tolA + foot;
        if (p2 < tol * tol) {
          best = { chunk: c, index: i, world: [ro[0] + vx, ro[1] + vy, ro[2] + vz], depth: t, org: c.org[i] };
        }
      }
    }
    return best;
  }
}
