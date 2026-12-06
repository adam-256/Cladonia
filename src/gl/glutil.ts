export type GL = WebGL2RenderingContext;

export function compile(gl: GL, type: number, src: string, label: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s) || '';
    const lines = src.split('\n');
    const m = /ERROR: \d+:(\d+)/.exec(log);
    const ctx = m ? lines.slice(Math.max(0, +m[1] - 4), +m[1] + 2).map((l, i) => `${Math.max(1, +m[1] - 3) + i}: ${l}`).join('\n') : '';
    throw new Error(`${label} shader failed:\n${log}\n${ctx}`);
  }
  return s;
}

export class Program {
  prog: WebGLProgram;
  private locs = new Map<string, WebGLUniformLocation | null>();
  constructor(public gl: GL, vs: string, fs: string, label: string) {
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs, label + ' vertex'));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs, label + ' fragment'));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${label} link failed: ${gl.getProgramInfoLog(p)}`);
    this.prog = p;
  }
  use() {
    this.gl.useProgram(this.prog);
    return this;
  }
  loc(name: string) {
    if (!this.locs.has(name)) this.locs.set(name, this.gl.getUniformLocation(this.prog, name));
    return this.locs.get(name)!;
  }
  f1(n: string, v: number) { this.gl.uniform1f(this.loc(n), v); }
  f2(n: string, a: number, b: number) { this.gl.uniform2f(this.loc(n), a, b); }
  f3(n: string, a: number, b: number, c: number) { this.gl.uniform3f(this.loc(n), a, b, c); }
  i1(n: string, v: number) { this.gl.uniform1i(this.loc(n), v); }
  i3(n: string, a: number, b: number, c: number) { this.gl.uniform3i(this.loc(n), a, b, c); }
  u1(n: string, v: number) { this.gl.uniform1ui(this.loc(n), v >>> 0); }
  m3(n: string, m: Float32Array) { this.gl.uniformMatrix3fv(this.loc(n), false, m); }
}

export function makeTex(gl: GL, internal: number, format: number, type: number, w: number, h: number, data: ArrayBufferView | null = null) {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
  return t;
}

/** A texture that is re-uploaded with a varying height. */
export class DataTex {
  tex: WebGLTexture;
  w: number;
  h = 0;
  constructor(private gl: GL, private internal: number, private format: number, private type: number, w: number) {
    this.w = w;
    this.tex = makeTex(gl, internal, format, type, w, 1);
  }
  upload(data: ArrayBufferView, h: number) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (h !== this.h) {
      gl.texImage2D(gl.TEXTURE_2D, 0, this.internal, this.w, h, 0, this.format, this.type, data);
      this.h = h;
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.w, h, this.format, this.type, data);
    }
  }
}
