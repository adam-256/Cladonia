import { OrbitCamera } from './ui/camera';
import { Renderer } from './gl/renderer';
import { Scanner, ScanSpec } from './gl/scanner';
import { Chunk, Cloud, Pick, ViewParams } from './cloud/cloud';
import { packWorld, Packed } from './sim/pack';
import { emptySamples, EpochStats, Spirits } from './sim/spirits';
import { decodeTraits } from './sim/genome';
import { createFields, Fields, fieldTexture, rainAt, rainSpec, readLit, readRain, route, sampleField, updateFields, windAt } from './sim/fields';
import type { ArchiveRecord, PoolEntry, Relic, Sprite } from './sim/spirits';
import { accumulateLight, ChunkData, decodePoints, RayMap } from './scan/decode';
import { carveChunk, ScanGeom } from './scan/carve';
import { add, clamp, cross, norm, scale, Vec3 } from './math';
import { hash1 } from './sim/rng';

export interface Settings {
  deepTime: number;
  light: number; // 0 observe, 1 warm, 2 blazing
  quality: number; // 0..3
  pattern: number; // 0 frame, 1 sweep
  ptSize: number;
  edl: number;
  ghosts: boolean;
  lapse: boolean;
  save: boolean;
  palette: number;
}

export const DEFAULT_SETTINGS: Settings = {
  deepTime: 6,
  light: 1,
  quality: 1,
  pattern: 0,
  ptSize: 1,
  edl: 1,
  ghosts: true,
  lapse: false,
  save: false,
  palette: 0,
};

export const PALETTES = ['natural', 'lineage', 'epoch', 'intensity', 'height'];
/** Your lamp's irradiance at the point you orbit, against a sun of about 1. */
const LAMP = [0, 0.5, 2.2];
const QUALITY_RAYS = [60_000, 130_000, 260_000, 520_000];

export interface AppHooks {
  onStats(st: EpochStats): void;
  onPhase(phase: 'idle' | 'deep' | 'scan', progress: number, note?: string): void;
  onSnapshot(epoch: number): void;
  onToast(msg: string): void;
}

interface CarveJob {
  geom: ScanGeom;
  rays: RayMap;
  epoch: number;
  chunks: Chunk[];
  ci: number;
  start: number;
}

const FIELD_KEYS = ['top', 'H', 'ground', 'wet', 'fog', 'mineral', 'lit'] as const;

export interface SavedWorld {
  version: 1;
  seed: number;
  scanSeed: number;
  settings: Settings;
  cam: { target: Vec3; dist: number; yaw: number; pitch: number };
  snapshots: number[];
  world: { epoch: number; nextId: number; rng: number[]; sprites: Omit<Sprite, 't'>[]; relics: Relic[]; pool: PoolEntry[][]; archive: ArchiveRecord[] };
  fields: { n: number; cell: number; arrays: Record<string, Float32Array | Uint8Array> };
  chunks: { data: ChunkData; carved: Uint16Array; origin: Vec3; epoch: number; alpha: number; foot0: number; geom: ScanGeom | null }[];
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/**
 * The survey. Owns the world (sprites and their field), the LiDAR, the point
 * cloud of everything ever seen, and the camera you explore it with.
 *
 * A snapshot is: deep time passes (each epoch: rain scan → sun scan → your
 * lamp → every sprite lives one epoch → the field settles), then the LiDAR
 * looks from where you stand, and every older dot its rays pass through is
 * carved away — so the cloud stays one coherent world across all snapshots.
 */
export class App {
  cam = new OrbitCamera();
  renderer: Renderer;
  scanner: Scanner;
  cloud: Cloud;
  world!: Spirits;
  fields!: Fields;
  seed = 1;
  busy = false;
  /** Epoch being viewed; follows the newest unless the history is scrubbed. */
  viewEpoch = 0;
  follow = true;
  snapshots: number[] = [];
  lastPacked: Packed | null = null;
  lastStats: EpochStats | null = null;
  cssW = 1;
  cssH = 1;
  dpr = 1;
  private carveJobs: CarveJob[] = [];
  private scanSeed = 1;
  private lastFrame = 0;
  private lastLapse = 0;
  frameMs = 16;

  constructor(
    public gl: WebGL2RenderingContext,
    public canvas: HTMLCanvasElement,
    public hooks: AppHooks,
    public settings: Settings,
    public opts: { maxPoints: number; tiny: boolean; fieldN: number },
  ) {
    this.renderer = new Renderer(gl);
    this.scanner = new Scanner(gl, 1);
    this.cloud = new Cloud(gl, opts.maxPoints);
  }

  private nextSeed() {
    this.scanSeed = hash1(this.scanSeed + 0x9e3779b9);
    return this.scanSeed;
  }

  // -------------------------------------------------------------- world ---

  /** A new glade: rain measures the bare rock, the sun finds homes, chaos is sown. */
  newWorld(seed: number) {
    this.seed = seed >>> 0 || 1;
    this.scanSeed = hash1(this.seed);
    this.scanner.worldSeed = this.seed;
    this.cloud.clear();
    this.carveJobs = [];
    this.snapshots = [];
    this.follow = true;
    const n = this.opts.fieldN;
    const f = (this.fields = createFields(n, 48 / n));
    this.world = new Spirits(this.seed, f, this.opts.tiny ? { maxSprites: 400, maxEntries: 4000 } : {});
    const pk = packWorld(this.world);
    this.scanner.setWorld(pk);
    const rr = this.scanner.scan({ ...rainSpec(f, this.nextSeed()), haze: false });
    readRain(rr, f, new Float64Array(0), true);
    f.rain = rainAt(this.seed, 0);
    f.wind = windAt(this.seed, 0);
    route(f);
    const samples = emptySamples(40000);
    const sun = this.world.sunDir();
    const { spec, spacing } = this.sunSpec(sun);
    const sr = this.scanner.scan(spec);
    accumulateLight(sr, 0, new Float64Array(0), samples, 2);
    readLit(sr, f, spacing, sun[1]);
    for (let k = 0; k < 4; k++) updateFields(f);
    this.world.seedPrimordial(samples, this.opts.tiny ? 90 : 260);
    this.uploadField();
    const y = sampleField(f, f.H, 0, 0);
    this.cam.target = [0, y + 0.3, 0];
    this.cam.dist = 15;
    this.cam.yaw = 0.6;
    this.cam.pitch = 0.5;
    this.lastStats = this.world.stats();
    this.hooks.onStats(this.lastStats);
  }

  uploadField() {
    const f = this.fields;
    this.scanner.setField(fieldTexture(f), f.n, [f.x0, f.z0, f.n * f.cell]);
  }

  /** Sunlight: an orthographic scan along the sun's direction over the whole glade. */
  sunSpec(sun: Vec3): { spec: ScanSpec; spacing: number } {
    const f = this.fields;
    const back = norm(scale(sun, -1));
    const right = norm(cross([0, 1, 0], back));
    const up = cross(back, right);
    const ext = f.n * f.cell;
    const half = ext * 0.5 * Math.SQRT2 * 1.02;
    const res = this.opts.tiny ? 72 : 300;
    const spacing = (2 * half) / res;
    const centre: Vec3 = [f.x0 + ext / 2, 1.5, f.z0 + ext / 2];
    return {
      spec: {
        pattern: 2,
        origin: add(centre, scale(back, 60)),
        basis: [right, up, back],
        half: [half, half],
        w: res,
        h: res,
        alpha: 0,
        footprint: spacing * 0.5,
        maxT: 150,
        maxSteps: 180,
        seed: this.nextSeed(),
        jitter: 1,
        haze: true,
      },
      spacing,
    };
  }

  /** Your lamp: the scanner lights what it looks at, with constant irradiance at the orbit target. */
  lampSpec(): { spec: ScanSpec; energyPerRay: number } {
    const cam = this.cam;
    const th = cam.tanHalf(), asp = cam.aspect;
    const h = this.opts.tiny ? 32 : 128;
    const w = Math.max(8, Math.round(h * asp));
    const I = LAMP[this.settings.light] ?? 0;
    return {
      spec: {
        pattern: 0,
        origin: cam.pos(),
        basis: cam.basis(),
        half: [th * asp, th],
        w,
        h,
        alpha: (2 * th) / h,
        footprint: 0,
        maxT: 400,
        maxSteps: 160,
        seed: this.nextSeed(),
        jitter: 1,
        haze: true,
      },
      energyPerRay: (I * cam.dist * cam.dist * (2 * th * asp) * (2 * th)) / (w * h),
    };
  }

  /** One epoch of deep time. */
  epochStep(): EpochStats {
    const f = this.fields, w = this.world;
    f.rain = rainAt(this.seed, w.epoch);
    f.wind = windAt(this.seed, w.epoch);
    const pk = packWorld(w);
    this.scanner.setWorld(pk);
    const n = pk.sprites;
    const light = new Float64Array(n), caught = new Float64Array(n);
    const samples = emptySamples(30000);
    const rr = this.scanner.scan({ ...rainSpec(f, this.nextSeed()), haze: false });
    readRain(rr, f, caught);
    route(f);
    const sun = w.sunDir();
    const { spec, spacing } = this.sunSpec(sun);
    const sr = this.scanner.scan(spec);
    accumulateLight(sr, spacing * spacing, light, samples, 3);
    readLit(sr, f, spacing, sun[1]);
    if (this.settings.light > 0) {
      const lamp = this.lampSpec();
      accumulateLight(this.scanner.scan(lamp.spec), lamp.energyPerRay, light, samples, 4);
    }
    const st = w.step({ light, caught, samples });
    updateFields(f);
    this.uploadField();
    this.lastStats = st;
    return st;
  }

  // ----------------------------------------------------------- snapshot ---

  async snapshot(deep?: number) {
    if (this.busy) return;
    this.busy = true;
    try {
      const K = deep ?? (this.snapshots.length === 0 ? 0 : this.settings.deepTime);
      for (let k = 0; k < K; k++) {
        const st = this.epochStep();
        this.hooks.onStats(st);
        this.hooks.onPhase('deep', (k + 1) / K, `epoch ${st.epoch}`);
        await nextFrame();
      }
      await this.displayScan();
    } catch (e) {
      console.error(e);
      this.hooks.onToast('Scan failed: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      this.busy = false;
      this.hooks.onPhase('idle', 1);
    }
  }

  displaySpec(): ScanSpec {
    const cam = this.cam;
    const N = this.opts.tiny ? 9000 : QUALITY_RAYS[this.settings.quality] ?? QUALITY_RAYS[1];
    const th = cam.tanHalf(), asp = cam.aspect;
    if (this.settings.pattern === 1) {
      // A 360° sweep from a tripod just above the point you orbit.
      const elHalf = 1.25;
      const total = N * 2;
      const h = Math.max(16, Math.round(Math.sqrt(total / ((2 * Math.PI) / (2 * elHalf)))));
      const w = Math.round((h * (2 * Math.PI)) / (2 * elHalf));
      const back: Vec3 = [Math.sin(cam.yaw), 0, Math.cos(cam.yaw)];
      const right = norm(cross([0, 1, 0], back));
      const lift = clamp(cam.dist * 0.06, 0.02, 1.6);
      return {
        pattern: 1,
        origin: add(cam.target, [0, lift, 0]),
        basis: [right, [0, 1, 0], back],
        half: [Math.PI, elHalf],
        w,
        h,
        alpha: (2 * Math.PI) / w,
        footprint: 0,
        maxT: 500,
        maxSteps: 240,
        seed: this.nextSeed(),
        jitter: 0.85,
        haze: true,
      };
    }
    const h = Math.max(16, Math.round(Math.sqrt(N / asp)));
    const w = Math.max(16, Math.round(h * asp));
    return {
      pattern: 0,
      origin: cam.pos(),
      basis: cam.basis(),
      half: [th * asp, th],
      w,
      h,
      alpha: (2 * th) / h,
      footprint: 0,
      maxT: 500,
      maxSteps: 240,
      seed: this.nextSeed(),
      jitter: 0.85,
      haze: true,
    };
  }

  private async displayScan() {
    const pk = packWorld(this.world);
    this.scanner.setWorld(pk);
    this.lastPacked = pk;
    const spec = this.displaySpec();
    const r = this.scanner.begin(spec);
    let y = 0;
    let rows = this.opts.tiny ? spec.h : Math.max(4, Math.round(spec.h / 16));
    while (y < spec.h) {
      const y1 = Math.min(spec.h, y + rows);
      const t0 = performance.now();
      this.scanner.traceRows(r, y, y1);
      const dt = performance.now() - t0;
      y = y1;
      this.hooks.onPhase('scan', y / spec.h);
      rows = clamp(Math.round((rows * 28) / Math.max(dt, 1)), 2, spec.h);
      await nextFrame();
    }
    const { data, rays } = decodePoints(r, pk);
    const epoch = this.world.epoch;
    const geom: ScanGeom = { pattern: spec.pattern, origin: r.origin, basis: spec.basis, half: spec.half, w: spec.w, h: spec.h, alpha: spec.alpha };
    const now = performance.now();
    const older = this.cloud.chunks.slice();
    const chunk = new Chunk(data, r.origin, epoch, spec.alpha, 0, now, 1.3, geom);
    this.cloud.add(chunk);
    if (older.length) this.carveJobs.push({ geom, rays, epoch, chunks: older, ci: 0, start: 0 });
    this.streaks(r.origin, data, now);
    if (!this.snapshots.includes(epoch)) this.snapshots.push(epoch);
    this.follow = true;
    this.viewEpoch = epoch;
    this.hooks.onSnapshot(epoch);
  }

  private streaks(origin: Vec3, d: ChunkData, now: number) {
    const count = Math.min(600, d.n);
    const data = new Float32Array(count * 8);
    for (let k = 0; k < count; k++) {
      const i = Math.floor((k / count) * d.n + ((k * 7919) % 13));
      const j = Math.min(d.n - 1, i);
      data.set([0, 0, 0, 0, d.pos[j * 3], d.pos[j * 3 + 1], d.pos[j * 3 + 2], 1], k * 8);
    }
    this.renderer.setStreaks({ origin, data, count: count * 2, born: now });
  }

  /** Free-space carving, a slice per frame. */
  private pumpCarve(budgetMs: number) {
    const t0 = performance.now();
    while (this.carveJobs.length && performance.now() - t0 < budgetMs) {
      const j = this.carveJobs[0];
      if (j.ci >= j.chunks.length) {
        this.carveJobs.shift();
        continue;
      }
      const c = j.chunks[j.ci];
      if (!c.vao) {
        j.ci++;
        j.start = 0;
        continue;
      }
      const end = Math.min(c.n, j.start + 30000);
      if (carveChunk(c, j.geom, j.rays, j.epoch, j.start, end)) c.dirty = true;
      j.start = end;
      if (j.start >= c.n) {
        j.ci++;
        j.start = 0;
      }
    }
  }

  get carving() {
    return this.carveJobs.length > 0;
  }

  // ------------------------------------------------------------- render ---

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = this.canvas.clientWidth || 1, ch = this.canvas.clientHeight || 1;
    const w = Math.max(1, Math.round(cw * dpr)), h = Math.max(1, Math.round(ch * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.cssW = cw;
    this.cssH = ch;
    this.dpr = dpr;
    this.cam.aspect = cw / ch;
    this.renderer.resize(w, h);
  }

  get shownEpoch() {
    return this.follow ? this.world?.epoch ?? 0 : this.viewEpoch;
  }

  viewParams(now: number): ViewParams {
    const cam = this.cam;
    const th = cam.tanHalf();
    const nearS = Math.max(1e-8, cam.dist * 0.002);
    const far = Math.max(cam.dist * 2e4, 3000);
    return {
      camPos: cam.pos(),
      view: cam.viewMat(),
      focal: [1 / (th * cam.aspect), 1 / th],
      logF: 2 / Math.log2(1 + far / nearS),
      nearS,
      pxPerUnit: this.canvas.height / (2 * th),
      palette: this.settings.palette,
      viewEpoch: this.shownEpoch,
      maxEpoch: Math.max(1, this.world?.epoch ?? 1),
      ptScale: this.settings.ptSize,
      minPx: 1,
      maxPx: 48 * this.dpr,
      now,
      focusD: cam.dist,
    };
  }

  frame(now: number) {
    const dt = this.lastFrame ? Math.min(0.1, (now - this.lastFrame) / 1000) : 0.016;
    this.frameMs = this.frameMs * 0.92 + dt * 1000 * 0.08;
    this.lastFrame = now;
    this.cam.update(now, dt);
    this.resize();
    this.renderer.edlStrength = this.settings.edl;
    this.renderer.ghosts = this.settings.ghosts;
    this.renderer.frame(this.cloud, this.viewParams(now), this.dpr);
    this.pumpCarve(this.busy ? 3 : 7);
    if (this.settings.lapse && !this.busy && this.world && now - this.lastLapse > 4000) {
      this.lastLapse = now;
      void this.snapshot();
    }
  }

  // ------------------------------------------------------------ picking ---

  pick(x: number, y: number, radiusPx = 9): Pick | null {
    const rd = this.cam.ray(x, y, this.cssW, this.cssH);
    const pixAngle = (2 * this.cam.tanHalf()) / this.cssH;
    return this.cloud.pick(this.cam.pos(), rd, pixAngle, this.shownEpoch, radiusPx);
  }

  /** A point under the cursor to zoom toward: a dot if there is one, else the focal plane. */
  anchorAt(x: number, y: number): Vec3 {
    const p = this.pick(x, y, 14);
    if (p) return p.world;
    const rd = this.cam.ray(x, y, this.cssW, this.cssH);
    return add(this.cam.pos(), scale(rd, this.cam.dist));
  }

  /** Points in the cloud (live and ghost). */
  pointCount() {
    return { total: this.cloud.total, live: this.cloud.liveTotal };
  }

  traitsOf(genome: Float32Array) {
    return decodeTraits(genome);
  }

  // -------------------------------------------------------- persistence ---

  serialize(maxPoints = 1_500_000): SavedWorld {
    const w = this.world, f = this.fields, cam = this.cam;
    const chunks: SavedWorld['chunks'] = [];
    let budget = maxPoints;
    for (let k = this.cloud.chunks.length - 1; k >= 0 && budget > 0; k--) {
      const c = this.cloud.chunks[k];
      budget -= c.n;
      chunks.unshift({ data: { n: c.n, pos: c.pos, nat: c.nat, lin: c.lin, org: c.org }, carved: c.carved, origin: c.origin, epoch: c.epoch, alpha: c.alpha, foot0: c.foot0, geom: c.geom });
    }
    const arrays: Record<string, Float32Array | Uint8Array> = {};
    for (const k of FIELD_KEYS) arrays[k] = f[k];
    return {
      version: 1,
      seed: this.seed,
      scanSeed: this.scanSeed,
      settings: { ...this.settings },
      cam: { target: cam.target, dist: cam.dist, yaw: cam.yaw, pitch: cam.pitch },
      snapshots: this.snapshots.slice(),
      world: {
        epoch: w.epoch,
        nextId: w.nextId,
        rng: Array.from(w.rng.s),
        sprites: w.sprites.map(({ t: _t, ...rest }) => rest),
        relics: w.relics,
        pool: w.pool,
        archive: [...w.archive.values()].slice(-8000),
      },
      fields: { n: f.n, cell: f.cell, arrays },
      chunks,
    };
  }

  restore(s: SavedWorld) {
    this.seed = s.seed;
    this.scanSeed = s.scanSeed;
    this.scanner.worldSeed = s.seed;
    Object.assign(this.settings, s.settings);
    this.cloud.clear();
    this.carveJobs = [];
    const f = createFields(s.fields.n, s.fields.cell);
    for (const k of FIELD_KEYS) if (s.fields.arrays[k]) (f[k] as Float32Array | Uint8Array).set(s.fields.arrays[k]);
    f.rain = rainAt(s.seed, s.world.epoch);
    f.wind = windAt(s.seed, s.world.epoch);
    route(f);
    const w = new Spirits(s.seed, f, this.opts.tiny ? { maxSprites: 400, maxEntries: 4000 } : {});
    w.epoch = s.world.epoch;
    w.nextId = s.world.nextId;
    w.rng.s.set(s.world.rng);
    w.sprites = s.world.sprites.map((sp) => ({ ...sp, t: decodeTraits(sp.genome) }) as Sprite);
    w.byId = new Map(w.sprites.map((sp) => [sp.id, sp]));
    w.recount();
    w.relics = s.world.relics;
    w.pool = s.world.pool;
    w.archive = new Map(s.world.archive.map((a) => [a.id, a]));
    this.world = w;
    this.fields = f;
    this.uploadField();
    for (const c of s.chunks) this.cloud.add(new Chunk(c.data, c.origin, c.epoch, c.alpha, c.foot0, -1e9, 0, c.geom, c.carved));
    this.snapshots = s.snapshots;
    this.follow = true;
    this.cam.target = s.cam.target;
    this.cam.dist = s.cam.dist;
    this.cam.yaw = s.cam.yaw;
    this.cam.pitch = s.cam.pitch;
    this.lastStats = w.stats();
    this.hooks.onStats(this.lastStats);
  }
}
