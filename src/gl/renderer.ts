import { GL, makeTex, Program } from './glutil';
import { EDL_FS, FULLSCREEN_VS, LINES_FS, LINES_VS, POINTS_FS, POINTS_VS } from './shaders';
import type { Cloud, ViewParams } from '../cloud/cloud';
import type { Vec3 } from '../math';

/** Laser streaks drawn while a scan sweeps: a sparse fan of rays. */
export interface Streaks {
  origin: Vec3;
  data: Float32Array; // per vertex: x y z t (relative to origin)
  count: number;
  born: number;
}

export class Renderer {
  pts: Program;
  edl: Program;
  lines: Program;
  private fbo: WebGLFramebuffer;
  private color: WebGLTexture | null = null;
  private depth: WebGLTexture | null = null;
  private w = 0;
  private h = 0;
  private quad: WebGLVertexArrayObject;
  private lineVao: WebGLVertexArrayObject;
  private lineVbo: WebGLBuffer;
  streaks: Streaks | null = null;
  edlStrength = 1.0;
  ghosts = true;

  constructor(private gl: GL) {
    this.pts = new Program(gl, POINTS_VS, POINTS_FS, 'points');
    this.edl = new Program(gl, FULLSCREEN_VS, EDL_FS, 'edl');
    this.lines = new Program(gl, LINES_VS, LINES_FS, 'lines');
    this.fbo = gl.createFramebuffer()!;
    this.quad = gl.createVertexArray()!;
    this.lineVao = gl.createVertexArray()!;
    this.lineVbo = gl.createBuffer()!;
    gl.bindVertexArray(this.lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);
    gl.bindVertexArray(null);
  }

  resize(w: number, h: number) {
    if (w === this.w && h === this.h) return;
    const gl = this.gl;
    if (this.color) gl.deleteTexture(this.color);
    if (this.depth) gl.deleteTexture(this.depth);
    this.color = makeTex(gl, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, w, h);
    this.depth = makeTex(gl, gl.DEPTH_COMPONENT32F, gl.DEPTH_COMPONENT, gl.FLOAT, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.color, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.depth, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Point framebuffer incomplete: 0x' + st.toString(16));
    this.w = w;
    this.h = h;
  }

  setStreaks(s: Streaks | null) {
    this.streaks = s;
    if (!s) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
    gl.bufferData(gl.ARRAY_BUFFER, s.data.subarray(0, s.count * 4), gl.DYNAMIC_DRAW);
  }

  frame(cloud: Cloud, v: ViewParams, dpr: number) {
    const gl = this.gl;
    // 1. solid dots into an offscreen colour+depth target
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.w, this.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.BLEND);
    cloud.draw(this.pts, v, 0);

    // 2. glows that do not shape the surface: mist echoes, and history
    //    ghosts where free space is now (never through stone)
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.depthMask(false);
    cloud.draw(this.pts, v, 2);
    if (this.ghosts) cloud.draw(this.pts, v, 1);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // 3. eye-dome lighting to the screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.w, this.h);
    gl.disable(gl.DEPTH_TEST);
    const e = this.edl.use();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.color);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.depth);
    e.i1('uColor', 0);
    e.i1('uDepth', 1);
    e.f2('uTexel', 1 / this.w, 1 / this.h);
    e.f1('uStrength', 45 * this.edlStrength);
    e.f1('uRadius', 1.4 * dpr);
    e.f1('uLogF', v.logF);
    e.f3('uBg0', 0.035, 0.036, 0.045);
    e.f3('uBg1', 0.004, 0.004, 0.007);
    gl.bindVertexArray(this.quad);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    // 4. laser streaks, additive
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.depthMask(false);
    const s = this.streaks;
    if (s) {
      const age = (v.now - s.born) / 1000;
      const fade = Math.max(0, 1 - age / 1.4);
      if (fade <= 0) this.streaks = null;
      else {
        const l = this.lines.use();
        l.f3('uOffset', s.origin[0] - v.camPos[0], s.origin[1] - v.camPos[1], s.origin[2] - v.camPos[2]);
        l.m3('uView', v.view);
        l.f2('uFocal', v.focal[0], v.focal[1]);
        l.f1('uLogF', v.logF);
        l.f1('uNearS', v.nearS);
        l.f1('uFade', fade * fade * 0.55);
        l.f3('uTint', 1.0, 0.16, 0.1);
        gl.bindVertexArray(this.lineVao);
        gl.drawArrays(gl.LINES, 0, s.count);
        gl.bindVertexArray(null);
      }
    }
    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }
}
