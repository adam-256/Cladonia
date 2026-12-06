import './style.css';
import { App, DEFAULT_SETTINGS, PALETTES, SavedWorld, Settings } from './app';
import { selfTest } from './gl/scanner';
import { Hud } from './ui/hud';
import { attachInput } from './ui/input';
import { OrbitCamera } from './ui/camera';
import { clearState, hasState, loadState, saveState } from './store/save';
import { buildPly, download, zipOne } from './export';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const TEST = params.has('test');
const SETTINGS_KEY = 'genius-loci.settings';

function fatal(msg: string) {
  $('intro').hidden = true;
  $('fatalMsg').textContent = msg;
  $('fatal').hidden = false;
}

function loadSettings(): Settings {
  const s = { ...DEFAULT_SETTINGS };
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) Object.assign(s, JSON.parse(raw));
  } catch {
    /* storage unavailable: defaults */
  }
  return s;
}

function storeSettings(s: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* not remembered */
  }
}

function isMobile() {
  return /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 900);
}

function boot() {
  const canvas = $<HTMLCanvasElement>('view');
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, alpha: false, preserveDrawingBuffer: TEST, powerPreference: 'high-performance' });
  if (!gl) return fatal('WebGL 2 is not available in this browser. Try a recent Chrome or Firefox on Android or desktop.');
  if (!gl.getExtension('EXT_color_buffer_float')) return fatal('This GPU cannot render to floating-point targets (EXT_color_buffer_float), which the LiDAR needs.');
  const err = selfTest(gl);
  if (err) return fatal(`The GPU failed the scanner self-test: ${err}.`);

  const settings = loadSettings();
  if (params.has('deep')) settings.deepTime = Math.max(0, Math.min(48, +params.get('deep')! || 0));
  const mobile = isMobile();
  let hud!: Hud;
  const app = new App(
    gl,
    canvas,
    {
      onStats: (st) => hud?.stats(st),
      onPhase: (ph, p, note) => hud?.phase(ph, p, note),
      onSnapshot: () => {
        hud.history();
        if (settings.save && !TEST) void persist();
      },
      onToast: (m) => hud?.toast(m),
    },
    settings,
    {
      maxPoints: TEST ? 400_000 : mobile ? 2_500_000 : 6_000_000,
      tiny: TEST,
      fieldN: TEST ? 48 : mobile ? 112 : 144,
    },
  );
  hud = new Hud(app);
  hud.bindHistory();
  app.resize();

  // ------------------------------------------------------------- survey ---
  const scan = () => {
    if (app.busy || !app.world) return;
    void app.snapshot();
  };

  let saving = false;
  const persist = async () => {
    if (saving) return;
    saving = true;
    try {
      const ok = await saveState(app.serialize(mobile ? 1_000_000 : 2_000_000));
      if (!ok) hud.toast('This device would not let the world be remembered.');
    } finally {
      saving = false;
    }
  };

  const begin = (seed?: number) => {
    const s = seed ?? (+(params.get('seed') ?? 0) || (Math.random() * 2 ** 32) >>> 0);
    app.newWorld(s);
    $<HTMLInputElement>('seedIn').value = String(app.seed);
    hud.history();
    void app.snapshot(0);
  };

  $('beginBtn').addEventListener('click', () => {
    $('intro').hidden = true;
    begin();
  });
  $('continueBtn').addEventListener('click', async () => {
    const s = await loadState<SavedWorld>();
    $('intro').hidden = true;
    if (s && s.version === 1) {
      try {
        app.restore(s);
        syncSettingsUi();
        $<HTMLInputElement>('seedIn').value = String(app.seed);
        hud.history();
        hud.toast(`Welcome back · epoch ${app.world.epoch}`);
        return;
      } catch (e) {
        console.error(e);
        hud.toast('The remembered world could not be read; starting fresh.');
      }
    }
    begin();
  });
  void hasState().then((has) => {
    if (has) $('continueBtn').hidden = false;
  });

  $('scanBtn').addEventListener('click', scan);

  // ------------------------------------------------------------ palette ---
  $('paletteBtn').addEventListener('click', () => {
    settings.palette = (settings.palette + 1) % PALETTES.length;
    hud.palette();
    storeSettings(settings);
  });

  // ------------------------------------------------------------ history ---
  $('historyBtn').addEventListener('click', () => {
    const h = $('history');
    h.hidden = !h.hidden;
    $('historyBtn').classList.toggle('on', !h.hidden);
    hud.history();
  });

  // ---------------------------------------------------------- inspector ---
  $('inspClose').addEventListener('click', () => ($('inspector').hidden = true));
  $('inspFly').addEventListener('click', () => {
    const t = hud.inspected;
    if (!t) return;
    app.cam.flyTo(t.world, Math.max(OrbitCamera.MIN_D * 20, Math.min(app.cam.dist, 2.5)), performance.now());
  });
  $('inspLineage').addEventListener('click', () => {
    settings.palette = 1;
    hud.palette();
    storeSettings(settings);
  });

  // --------------------------------------------------------- field kit ---
  const sheet = $('sheet');
  $('menuBtn').addEventListener('click', () => {
    sheet.hidden = !sheet.hidden;
    if (!sheet.hidden) $('inspector').hidden = true;
  });
  $('sheetClose').addEventListener('click', () => (sheet.hidden = true));

  const segs = [...document.querySelectorAll<HTMLElement>('.seg')];
  const ranges: [string, keyof Settings][] = [
    ['ptSize', 'ptSize'],
    ['edlStr', 'edl'],
  ];
  const toggles: [string, keyof Settings][] = [
    ['ghostTog', 'ghosts'],
    ['lapseTog', 'lapse'],
    ['saveTog', 'save'],
  ];
  function syncSettingsUi() {
    for (const g of segs) {
      const key = g.dataset.key as keyof Settings;
      for (const b of g.querySelectorAll<HTMLButtonElement>('button')) b.classList.toggle('on', +b.dataset.v! === settings[key]);
    }
    for (const [id, key] of ranges) $<HTMLInputElement>(id).value = String(settings[key]);
    for (const [id, key] of toggles) $<HTMLInputElement>(id).checked = !!settings[key];
    hud.palette();
  }
  for (const g of segs) {
    g.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b) return;
      (settings as unknown as Record<string, number>)[g.dataset.key!] = +b.dataset.v!;
      syncSettingsUi();
      storeSettings(settings);
    });
  }
  for (const [id, key] of ranges) {
    $<HTMLInputElement>(id).addEventListener('input', (e) => {
      (settings as unknown as Record<string, number>)[key] = +(e.target as HTMLInputElement).value;
      storeSettings(settings);
    });
  }
  for (const [id, key] of toggles) {
    $<HTMLInputElement>(id).addEventListener('change', (e) => {
      const on = (e.target as HTMLInputElement).checked;
      (settings as unknown as Record<string, boolean>)[key] = on;
      storeSettings(settings);
      if (key === 'save') {
        if (on) {
          void persist();
          hud.toast('This world will be remembered on this device.');
        } else void clearState();
      }
    });
  }
  syncSettingsUi();

  $('newWorld').addEventListener('click', () => {
    if (app.busy) return;
    const v = +$<HTMLInputElement>('seedIn').value;
    sheet.hidden = true;
    $('inspector').hidden = true;
    begin(v && v !== app.seed ? v : (Math.random() * 2 ** 32) >>> 0);
  });
  $('resetView').addEventListener('click', () => {
    const f = app.fields;
    if (!f) return;
    app.cam.flyTo(app.cam.target.slice() as [number, number, number], 15, performance.now());
    app.cam.yaw = 0.6;
    app.cam.pitch = 0.62;
    sheet.hidden = true;
  });
  // Export: the dots you see as a PLY point cloud. The hosted single-file
  // build hands it to the viewer through the page's downloads capability
  // (zipped, a type every host accepts); elsewhere it is an ordinary download.
  type Saver = { save(r: { filename: string; data: Blob }): Promise<{ status: string }> };
  let saver: Saver | null = null;
  let exporting = false;
  const exportBtn = $('exportBtn');
  if (__SINGLE__) {
    exportBtn.hidden = true;
    exportBtn.textContent = 'export .ply (zip)';
    const host = (window as unknown as { claude?: { use?(n: string): Promise<unknown> } }).claude;
    if (host?.use) {
      host
        .use('downloads')
        .then((d) => {
          saver = (d as Saver | null) ?? null;
          exportBtn.hidden = !saver;
        })
        .catch(() => undefined);
    }
  }
  exportBtn.addEventListener('click', async () => {
    if (!app.world || exporting) return;
    exporting = true;
    const base = `genius-loci-${app.seed}-epoch${app.shownEpoch}`;
    try {
      const { bytes, count } = buildPly(app);
      const n = count.toLocaleString();
      if (!__SINGLE__) {
        const ok = download(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }), base + '.ply');
        hud.toast(ok ? `Exported ${n} dots.` : 'Downloads are blocked here.');
        return;
      }
      if (!saver) return;
      hud.toast(`Packing ${n} dots…`);
      const zip = await zipOne(base + '.ply', bytes);
      try {
        await saver.save({ filename: base + '.zip', data: zip });
        hud.toast(`Saved ${n} dots: a PLY point cloud inside the zip.`);
      } catch (e) {
        const code = (e as { code?: string } | null)?.code;
        if (code === 'declined') hud.toast('Export cancelled.');
        else if (code === 'rate_limited') hud.toast('A save is already waiting for your answer.');
        else if (code === 'too_large') hud.toast('Too large to save here. Scrub the history to an earlier epoch for a smaller cloud.');
        else if (code === 'host_unavailable') {
          hud.toast('This app cannot save files. Open the survey in a browser to export it.');
          exportBtn.hidden = true;
        } else {
          hud.toast('Saving is not available here.');
          exportBtn.hidden = true;
        }
      }
    } catch (e) {
      hud.toast('Export failed: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      exporting = false;
    }
  });
  $('aboutBtn').addEventListener('click', () => {
    sheet.hidden = true;
    $('about').hidden = false;
  });
  $('aboutClose').addEventListener('click', () => ($('about').hidden = true));

  // -------------------------------------------------------------- input ---
  attachInput(app, canvas, {
    inspect: (p) => {
      sheet.hidden = true;
      hud.inspect(p);
    },
    scan,
    key: (k) => {
      if (k === 'Escape') {
        sheet.hidden = true;
        $('inspector').hidden = true;
        $('about').hidden = true;
        return true;
      }
      if (k === 'p') {
        $('paletteBtn').click();
        return true;
      }
      if (k === 'h') {
        $('historyBtn').click();
        return true;
      }
      return false;
    },
  });

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    fatal('The GPU reset (the browser took the graphics context back). Reload the page to continue; turn on "remember this world" to keep your survey across reloads.');
  });

  // --------------------------------------------------------------- loop ---
  let statsAt = 0;
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    if (!app.world) {
      app.resize();
      return;
    }
    app.frame(now);
    if (now - statsAt > 1000 && app.lastStats) {
      statsAt = now;
      hud.stats(app.lastStats);
    }
  };
  requestAnimationFrame(loop);

  if (!__SINGLE__ && !TEST && 'serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  }

  // A small handle for automated checks (and the curious, from the console).
  (window as unknown as { __gl: unknown }).__gl = {
    app,
    hud,
    begin,
    scan: () => app.snapshot(),
    ready: () => !app.busy,
  };
  if (params.has('autostart')) {
    $('intro').hidden = true;
    begin();
  }
}

try {
  boot();
} catch (e) {
  console.error(e);
  fatal(e instanceof Error ? e.message : String(e));
}
