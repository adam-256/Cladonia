import type { App } from '../app';
import type { Pick } from '../cloud/cloud';
import type { Vec3 } from '../math';
import { OrbitCamera } from './camera';

interface Ptr {
  x: number;
  y: number;
  x0: number;
  y0: number;
  t0: number;
  button: number;
}

export interface InputHooks {
  inspect(p: Pick | null): void;
  scan(): void;
  key(k: string): boolean;
}

/**
 * One finger orbits (with inertia), two fingers pinch-zoom toward what is
 * under them, pan and twist; double-tap flies to a dot; long-press inspects
 * whoever left it. Mouse: drag orbits, right/middle/shift-drag pans, wheel
 * zooms to the cursor, double-click flies.
 */
export function attachInput(app: App, el: HTMLElement, hooks: InputHooks) {
  const cam = app.cam;
  const ptrs = new Map<number, Ptr>();
  let pinch: { d: number; mx: number; my: number; ang: number; anchor: Vec3 } | null = null;
  let longTimer = 0;
  let lastTap = { t: 0, x: 0, y: 0 };
  let moved = false;
  let samples: { t: number; dx: number; dy: number }[] = [];
  let wheelAnchor: { p: Vec3; x: number; y: number; t: number } | null = null;
  const ORBIT = 0.0055;

  const pos = (e: PointerEvent | WheelEvent | MouseEvent) => {
    const r = el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top] as const;
  };

  const startPinch = () => {
    const [a, b] = [...ptrs.values()];
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx, my, ang: Math.atan2(b.y - a.y, b.x - a.x), anchor: app.anchorAt(mx, my) };
  };

  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    const [x, y] = pos(e);
    ptrs.set(e.pointerId, { x, y, x0: x, y0: y, t0: performance.now(), button: e.button });
    cam.vyaw = cam.vpitch = 0;
    moved = false;
    samples = [];
    clearTimeout(longTimer);
    if (ptrs.size === 1) {
      longTimer = window.setTimeout(() => {
        if (!moved && ptrs.size === 1) hooks.inspect(app.pick(x, y, 14));
      }, 550);
    } else if (ptrs.size === 2) startPinch();
  });

  el.addEventListener('pointermove', (e) => {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    const [x, y] = pos(e);
    const dx = x - p.x, dy = y - p.y;
    p.x = x;
    p.y = y;
    if (Math.hypot(x - p.x0, y - p.y0) > 8) {
      moved = true;
      clearTimeout(longTimer);
    }
    if (ptrs.size === 1) {
      const pan = p.button === 1 || p.button === 2 || e.shiftKey || e.ctrlKey;
      if (pan) cam.pan(dx, dy, app.cssH);
      else {
        cam.orbit(dx * ORBIT, dy * ORBIT);
        samples.push({ t: performance.now(), dx, dy });
        if (samples.length > 6) samples.shift();
      }
    } else if (ptrs.size === 2 && pinch) {
      const [a, b] = [...ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      if (d > 1 && pinch.d > 1) cam.zoomAt(pinch.d / d, pinch.anchor);
      cam.pan(mx - pinch.mx, my - pinch.my, app.cssH);
      let da = ang - pinch.ang;
      if (da > Math.PI) da -= 2 * Math.PI;
      if (da < -Math.PI) da += 2 * Math.PI;
      cam.yaw += da;
      pinch.d = d;
      pinch.mx = mx;
      pinch.my = my;
      pinch.ang = ang;
    }
  });

  const end = (e: PointerEvent) => {
    const p = ptrs.get(e.pointerId);
    if (!p) return;
    ptrs.delete(e.pointerId);
    clearTimeout(longTimer);
    const now = performance.now();
    if (ptrs.size === 0 && !pinch) {
      if (!moved && now - p.t0 < 300) {
        if (now - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 36) {
          flyTo(p.x, p.y);
          lastTap.t = 0;
        } else lastTap = { t: now, x: p.x, y: p.y };
      } else if (moved) {
        // Fling: keep turning with the gesture's last velocity.
        const recent = samples.filter((s) => now - s.t < 90);
        if (recent.length >= 2) {
          const span = Math.max(16, now - recent[0].t) / 1000;
          const sx = recent.reduce((a, s) => a + s.dx, 0), sy = recent.reduce((a, s) => a + s.dy, 0);
          cam.vyaw = -(sx * ORBIT) / span;
          cam.vpitch = (sy * ORBIT) / span;
        }
      }
    }
    if (ptrs.size < 2) pinch = null;
    if (ptrs.size === 1) {
      const q = [...ptrs.values()][0];
      q.x0 = q.x;
      q.y0 = q.y;
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('contextmenu', (e) => e.preventDefault());

  const flyTo = (x: number, y: number) => {
    const p = app.pick(x, y, 16);
    if (!p) return;
    cam.flyTo(p.world, Math.max(OrbitCamera.MIN_D * 20, cam.dist * 0.3), performance.now());
  };

  el.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const [x, y] = pos(e);
      const now = performance.now();
      if (!wheelAnchor || now - wheelAnchor.t > 300 || Math.hypot(x - wheelAnchor.x, y - wheelAnchor.y) > 6) {
        wheelAnchor = { p: app.anchorAt(x, y), x, y, t: now };
      }
      wheelAnchor.t = now;
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      cam.zoomAt(Math.exp(dy * 0.0015), wheelAnchor.p);
    },
    { passive: false },
  );

  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    if (hooks.key(e.key)) {
      e.preventDefault();
      return;
    }
    const step = 40;
    switch (e.key) {
      case 'w': case 'ArrowUp': cam.pan(0, step, app.cssH); break;
      case 's': case 'ArrowDown': cam.pan(0, -step, app.cssH); break;
      case 'a': case 'ArrowLeft': cam.pan(step, 0, app.cssH); break;
      case 'd': case 'ArrowRight': cam.pan(-step, 0, app.cssH); break;
      case 'q': cam.orbit(-0.08, 0); break;
      case 'e': cam.orbit(0.08, 0); break;
      case 'r': case '+': case '=': cam.zoomAt(0.8, null); break;
      case 'f': case '-': cam.zoomAt(1.25, null); break;
      case ' ': hooks.scan(); break;
      case 'i': hooks.inspect(app.pick(app.cssW / 2, app.cssH / 2, 20)); break;
      default: return;
    }
    e.preventDefault();
  });
}
