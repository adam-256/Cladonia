import { DataTex, GL, makeTex, Program } from './glutil';
import { FULLSCREEN_VS, SCAN_FS } from './shaders';
import type { Packed } from '../sim/pack';
import { CELL_TEX_W, LIST_TEX_W, TEX_W } from '../sim/pack';
import type { Vec3 } from '../math';

export const PATTERN = { FRAME: 0, SWEEP: 1, ORTHO: 2 } as const;

export interface ScanSpec {
  pattern: 0 | 1 | 2;
  origin: Vec3;
  /** right, up, back */
  basis: [Vec3, Vec3, Vec3];
  half: [number, number];
  w: number;
  h: number;
  alpha: number;
  footprint: number;
  maxT: number;
  maxSteps: number;
  seed: number;
  jitter: number;
  /** Whether haze scatters this scan's rays (rain falls through mist). */
  haze?: boolean;
}

export interface ScanResult {
  spec: ScanSpec;
  /** The origin exactly as the GPU saw it (float32-rounded). */
  origin: Vec3;
  /** Last return: */
  a: Uint32Array; // rel.xyz bits, packed normal
  b: Uint32Array; // colour+intensity, id word, misc, tEnd bits
  /** First return, from haze (null when the scan ignores haze): */
  c: Uint32Array | null; // rel.xyz bits, colour+intensity
  d: Uint32Array | null; // id word, misc, t bits, 0
}

/**
 * The LiDAR. Each ray is a fragment: the fragment shader sphere-traces the
 * world SDF and writes 8 uints (hit position relative to the scanner,
 * normal, colour, what was hit, water, feature scale, free distance).
 */
export class Scanner {
  prog: Program;
  orgTex: DataTex;
  cellTex: DataTex;
  listTex: DataTex;
  private fbo: WebGLFramebuffer;
  private targets: WebGLTexture[] = [];
  private fw = 0;
  private fh = 0;
  private vao: WebGLVertexArrayObject;
  packed: Packed | null = null;
  private fieldTex: WebGLTexture;
  private fieldN = 0;
  private fieldRect: [number, number, number, number] = [0, 0, 1, 1];
  hazeK = 2.2;

  constructor(private gl: GL, public worldSeed: number) {
    this.prog = new Program(gl, FULLSCREEN_VS, SCAN_FS, 'scan');
    this.orgTex = new DataTex(gl, gl.RGBA32F, gl.RGBA, gl.FLOAT, TEX_W);
    this.cellTex = new DataTex(gl, gl.RG32UI, gl.RG_INTEGER, gl.UNSIGNED_INT, CELL_TEX_W);
    this.listTex = new DataTex(gl, gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, LIST_TEX_W);
    this.fbo = gl.createFramebuffer()!;
    this.vao = gl.createVertexArray()!;
    this.fieldTex = gl.createTexture()!;
    this.setField(new Float32Array([0.2, 0, 0, 1]), 1, [0, 0, 1]);
  }

  /** The shared field, for colouring rock: (wet, mineral, drainage, sun) per cell. */
  setField(data: Float32Array, n: number, rect: [number, number, number]) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.fieldTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (n !== this.fieldN) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, n, n, 0, gl.RGBA, gl.FLOAT, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.fieldN = n;
    } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RGBA, gl.FLOAT, data);
    this.fieldRect = [rect[0], rect[1], rect[2], 1 / rect[2]];
  }

  setWorld(p: Packed) {
    this.packed = p;
    this.orgTex.upload(p.data, p.dataH);
    this.cellTex.upload(p.cells, p.cellsH);
    this.listTex.upload(p.list, p.listH);
  }

  private ensureTargets(w: number, h: number) {
    const gl = this.gl;
    if (w === this.fw && h === this.fh && this.targets.length) return;
    for (const t of this.targets) gl.deleteTexture(t);
    this.targets = [0, 1, 2, 3].map(() => makeTex(gl, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, w, h));
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    const att = [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2, gl.COLOR_ATTACHMENT3];
    this.targets.forEach((t, k) => gl.framebufferTexture2D(gl.FRAMEBUFFER, att[k], gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(att);
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Scan framebuffer incomplete: 0x' + st.toString(16));
    this.fw = w;
    this.fh = h;
  }

  begin(spec: ScanSpec): ScanResult {
    this.ensureTargets(spec.w, spec.h);
    const n = spec.w * spec.h * 4;
    const o: Vec3 = [Math.fround(spec.origin[0]), Math.fround(spec.origin[1]), Math.fround(spec.origin[2])];
    const echoes = spec.haze !== false;
    return { spec, origin: o, a: new Uint32Array(n), b: new Uint32Array(n), c: echoes ? new Uint32Array(n) : null, d: echoes ? new Uint32Array(n) : null };
  }

  /** Trace rows [y0, y1) of the scan and read them back. */
  traceRows(r: ScanResult, y0: number, y1: number) {
    const gl = this.gl;
    const s = r.spec;
    const p = this.prog.use();
    const pk = this.packed;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, s.w, s.h);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, y0, s.w, y1 - y0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.orgTex.tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.cellTex.tex);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.listTex.tex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.fieldTex);
    p.i1('uOrg', 0);
    p.i1('uCells', 1);
    p.i1('uList', 2);
    p.i1('uField', 3);
    const fr = this.fieldRect;
    gl.uniform4f(p.loc('uFieldRect'), fr[0], fr[1], fr[2], fr[3]);
    p.i1('uHazeOn', s.haze === false ? 0 : 1);
    p.f1('uHazeK', this.hazeK);
    p.u1('uSeedU', this.worldSeed);
    p.i1('uEntries', pk ? pk.entries : 0);
    if (pk) {
      p.f3('uGridMin', pk.gridMin[0], pk.gridMin[1], pk.gridMin[2]);
      p.f1('uCell', pk.cell);
      p.i3('uDims', pk.dims[0], pk.dims[1], pk.dims[2]);
    } else {
      p.f3('uGridMin', 0, 0, 0);
      p.f1('uCell', 1);
      p.i3('uDims', 1, 1, 1);
    }
    p.f3('uOrigin', r.origin[0], r.origin[1], r.origin[2]);
    const [bx, by, bz] = s.basis;
    p.m3('uBasis', new Float32Array([...bx, ...by, ...bz]));
    p.i1('uPattern', s.pattern);
    p.f2('uHalf', s.half[0], s.half[1]);
    p.f2('uRes', s.w, s.h);
    p.f1('uAlpha', s.alpha);
    p.f1('uFootprint', s.footprint);
    p.f1('uJitter', s.jitter);
    p.u1('uScanSeed', s.seed);
    p.f1('uMaxT', s.maxT);
    p.i1('uMaxSteps', s.maxSteps);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);

    const rows = y1 - y0;
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, y0, s.w, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, r.a, y0 * s.w * 4);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.readPixels(0, y0, s.w, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, r.b, y0 * s.w * 4);
    if (r.c && r.d) {
      gl.readBuffer(gl.COLOR_ATTACHMENT2);
      gl.readPixels(0, y0, s.w, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, r.c, y0 * s.w * 4);
      gl.readBuffer(gl.COLOR_ATTACHMENT3);
      gl.readPixels(0, y0, s.w, rows, gl.RGBA_INTEGER, gl.UNSIGNED_INT, r.d, y0 * s.w * 4);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Trace a whole scan in one go. */
  scan(spec: ScanSpec): ScanResult {
    const r = this.begin(spec);
    this.traceRows(r, 0, spec.h);
    return r;
  }
}

/** Verifies the integer render-target path end to end. */
export function selfTest(gl: GL): string | null {
  try {
    const tex = makeTex(gl, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 2, 2);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return 'integer framebuffer incomplete';
    gl.clearBufferuiv(gl.COLOR, 0, new Uint32Array([0xdeadbeef, 7, 1 << 31, 42]));
    const out = new Uint32Array(16);
    gl.readPixels(0, 0, 2, 2, gl.RGBA_INTEGER, gl.UNSIGNED_INT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(tex);
    if (out[0] !== 0xdeadbeef || out[3] !== 42 || out[2] !== 2147483648) return 'integer readback mismatch';
    return null;
  } catch (e) {
    return String(e);
  }
}
