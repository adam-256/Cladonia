import { add, clamp, cross, norm, scale, sub, Vec3 } from '../math';

/**
 * Orbit camera kept in double precision. Distance is unbounded below (down
 * to 10 µm) so you can keep diving into fractal detail.
 */
export class OrbitCamera {
  target: Vec3 = [0, 0.5, 0];
  dist = 22;
  yaw = 0.6;
  pitch = 0.55;
  fovY = (58 * Math.PI) / 180;
  aspect = 1;
  vyaw = 0;
  vpitch = 0;
  private anim: { t0: number; dur: number; fromT: Vec3; toT: Vec3; fromD: number; toD: number } | null = null;

  static MIN_D = 1e-5;
  static MAX_D = 600;

  back(): Vec3 {
    const cp = Math.cos(this.pitch);
    return [cp * Math.sin(this.yaw), Math.sin(this.pitch), cp * Math.cos(this.yaw)];
  }

  basis(): [Vec3, Vec3, Vec3] {
    const b = this.back();
    const r = norm(cross([0, 1, 0], b));
    const u = cross(b, r);
    return [r, u, b];
  }

  pos(): Vec3 {
    return add(this.target, scale(this.back(), this.dist));
  }

  tanHalf() {
    return Math.tan(this.fovY / 2);
  }

  /** Column-major world→view rotation. */
  viewMat(): Float32Array {
    const [r, u, b] = this.basis();
    return new Float32Array([r[0], u[0], b[0], r[1], u[1], b[1], r[2], u[2], b[2]]);
  }

  /** Ray through a pixel (css px relative to the canvas). */
  ray(x: number, y: number, w: number, h: number): Vec3 {
    const th = this.tanHalf();
    const nx = (x / w) * 2 - 1, ny = 1 - (y / h) * 2;
    const [r, u, b] = this.basis();
    return norm([
      r[0] * nx * th * this.aspect + u[0] * ny * th - b[0],
      r[1] * nx * th * this.aspect + u[1] * ny * th - b[1],
      r[2] * nx * th * this.aspect + u[2] * ny * th - b[2],
    ]);
  }

  orbit(dx: number, dy: number) {
    this.yaw -= dx;
    this.pitch = clamp(this.pitch + dy, -1.45, 1.53);
  }

  /** Move the orbit target in the view plane by screen pixels. */
  pan(dxPx: number, dyPx: number, viewH: number) {
    const [r, u] = this.basis();
    const k = (this.dist * 2 * this.tanHalf()) / viewH;
    this.target = add(this.target, add(scale(r, -dxPx * k), scale(u, dyPx * k)));
  }

  /** Zoom by factor f keeping the world point `anchor` fixed on screen. */
  zoomAt(f: number, anchor: Vec3 | null) {
    const nd = clamp(this.dist * f, OrbitCamera.MIN_D, OrbitCamera.MAX_D);
    f = nd / this.dist;
    if (anchor) this.target = add(anchor, scale(sub(this.target, anchor), f));
    this.dist = nd;
  }

  flyTo(t: Vec3, d: number, now: number, dur = 700) {
    this.anim = { t0: now, dur, fromT: this.target, toT: t, fromD: this.dist, toD: clamp(d, OrbitCamera.MIN_D, OrbitCamera.MAX_D) };
  }

  get animating() {
    return !!this.anim;
  }

  update(now: number, dt: number) {
    if (this.anim) {
      const a = this.anim;
      const k = clamp((now - a.t0) / a.dur, 0, 1);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.target = add(a.fromT, scale(sub(a.toT, a.fromT), e));
      this.dist = Math.exp(Math.log(a.fromD) + (Math.log(a.toD) - Math.log(a.fromD)) * e);
      if (k >= 1) this.anim = null;
    }
    if (Math.abs(this.vyaw) + Math.abs(this.vpitch) > 1e-5) {
      this.orbit(this.vyaw * dt, this.vpitch * dt);
      const damp = Math.exp(-dt * 4.5);
      this.vyaw *= damp;
      this.vpitch *= damp;
    }
  }
}
