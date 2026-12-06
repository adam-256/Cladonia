import type { App } from '../app';
import { PALETTES } from '../app';
import type { Pick } from '../cloud/cloud';
import type { ArchiveRecord, EpochStats, Sprite } from '../sim/spirits';
import { ACT_NAMES, decodeTraits, DIET_NAMES, G, GAIT_NAMES, lineageColor, nameOf, Traits, VERB_NAMES } from '../sim/genome';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const fmt = (n: number) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k' : String(Math.round(n)));
const pct = (x: number) => Math.round(x * 100) + '%';
const metres = (m: number) => (m >= 1 ? m.toFixed(2) + ' m' : m >= 0.01 ? (m * 100).toFixed(1) + ' cm' : (m * 1000).toFixed(1) + ' mm');
const rgb = (c: number[]) => `rgb(${c.map((v) => Math.round(Math.min(1, v) * 255)).join(',')})`;

function top2(w: ArrayLike<number>, names: readonly string[]) {
  const idx = Array.from({ length: w.length }, (_, i) => i).sort((a, b) => w[b] - w[a]);
  return idx
    .slice(0, 2)
    .filter((i) => w[i] > 0.12)
    .map((i) => `${names[i]} ${pct(w[i])}`)
    .join(' · ');
}

const ORIGIN_TEXT: Record<string, string> = {
  primordial: 'arose in the primordial chaos',
  spore: 'grew from a spore',
  split: 'split from',
  recurred: 're-formed where its conditions recurred',
  immigrant: 'blew in from beyond the glade',
};

/** Everything on screen that isn't the point cloud. */
export class Hud {
  private toastTimer = 0;
  private ring = $<SVGCircleElement & HTMLElement>('scanRing');
  private ringLen = 2 * Math.PI * 44;
  inspected: { id: number; world: [number, number, number] } | null = null;
  private playing = 0;

  constructor(private app: App) {
    this.ring.style.strokeDasharray = String(this.ringLen);
    this.setRing(0);
  }

  setRing(p: number) {
    this.ring.style.strokeDashoffset = String(this.ringLen * (1 - p));
  }

  toast(msg: string, ms = 2600) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => t.classList.remove('show'), ms);
  }

  phase(ph: 'idle' | 'deep' | 'scan', p: number, note?: string) {
    const btn = $('scanBtn');
    btn.classList.toggle('busy', ph !== 'idle');
    this.setRing(ph === 'idle' ? 0 : p);
    const deep = $('deep');
    if (ph === 'deep') {
      const st = this.app.lastStats;
      deep.textContent = `deep time · ${note ?? ''}${st ? ` · ${st.births} born · ${st.deaths} gone${st.recurred ? ` · ${st.recurred} re-formed` : ''}${st.splits ? ` · ${st.splits} split` : ''}${st.merges ? ` · ${st.merges} merged` : ''}` : ''}`;
      deep.classList.add('show');
    } else if (ph === 'scan') {
      deep.textContent = `scanning · ${pct(p)}`;
      deep.classList.add('show');
    } else deep.classList.remove('show');
  }

  stats(st: EpochStats) {
    const pts = this.app.pointCount();
    const rain = st.rain < 0.6 ? 'dry' : st.rain < 1.3 ? 'showers' : 'rains';
    $('status').innerHTML =
      `<b>epoch ${st.epoch}</b> · ${st.alive} sprites <span class="dim">(${st.byVerb[0]} build · ${st.byVerb[1]} carve · ${st.byVerb[2]} haze)</span>` +
      ` · ${rain} · ${fmt(pts.live)} dots`;
    const perf = $('perf');
    if (perf) {
      const pk = this.app.lastPacked;
      perf.textContent = `${fmt(pts.total)} dots stored · ${st.entries} body elements · ${st.relics} relic grooves${pk ? ` · grid ${pk.dims.join('×')}${pk.overflow ? ` (${pk.overflow} over)` : ''}` : ''} · ${this.app.frameMs.toFixed(0)} ms/frame` +
        (st.names.length ? `\nmost common: ${st.names.map(([n, k]) => `${n} ${k}`).join(', ')}` : '');
    }
  }

  palette() {
    $('paletteBtn').textContent = PALETTES[this.app.settings.palette];
  }

  // ------------------------------------------------------------ history ---

  history() {
    const a = this.app;
    const r = $<HTMLInputElement>('epochRange');
    const n = a.snapshots.length;
    r.max = String(Math.max(0, n - 1));
    const idx = a.follow ? n - 1 : Math.max(0, a.snapshots.indexOf(a.viewEpoch));
    r.value = String(idx);
    $('epochLabel').textContent = n ? `epoch ${a.snapshots[idx] ?? 0}${a.follow ? ' · now' : ''}` : '';
  }

  bindHistory() {
    const a = this.app;
    const r = $<HTMLInputElement>('epochRange');
    r.addEventListener('input', () => {
      const i = +r.value;
      a.follow = i >= a.snapshots.length - 1;
      a.viewEpoch = a.snapshots[i] ?? 0;
      this.history();
    });
    $('playBtn').addEventListener('click', () => {
      if (this.playing) {
        clearInterval(this.playing);
        this.playing = 0;
        return;
      }
      let i = 0;
      a.follow = false;
      a.viewEpoch = a.snapshots[0] ?? 0;
      this.history();
      this.playing = window.setInterval(() => {
        i++;
        if (i >= a.snapshots.length) {
          clearInterval(this.playing);
          this.playing = 0;
          a.follow = true;
        } else a.viewEpoch = a.snapshots[i];
        this.history();
      }, 750);
    });
  }

  // ---------------------------------------------------------- inspector ---

  inspect(p: Pick | null) {
    const sheet = $('inspector');
    if (!p) {
      this.toast('No dot there — try long-pressing right on one.');
      return;
    }
    const w = this.app.world;
    const id = p.org;
    this.inspected = { id, world: p.world };
    const list = $('inspList');
    const rows: [string, string][] = [];
    const sw = $('inspSwatch');
    const lin = p.chunk.lin;
    sw.style.background = rgb([lin[p.index * 4] / 255, lin[p.index * 4 + 1] / 255, lin[p.index * 4 + 2] / 255]);
    const part = lin[p.index * 4 + 3] & 7;
    const partName = ['bare rock', 'stalk', 'inside a cup', 'outside of a cup', 'cap', 'body', 'carved rock', 'haze'][part];
    const nat = p.chunk.nat;
    const intensity = nat[p.index * 4 + 3] / 255;
    if (!id) {
      $('inspTitle').textContent = 'Sandstone';
      $('inspSub').textContent = 'bare rock — the oldest spirit here, shaped by every other';
      const f = this.app.fields;
      rows.push(['dot', `${partName} · intensity ${intensity.toFixed(2)}`]);
      rows.push(['position', p.world.map((v) => v.toFixed(3)).join(', ')]);
      if (f) {
        const c = Math.floor((p.world[2] - f.z0) / f.cell) * f.n + Math.floor((p.world[0] - f.x0) / f.cell);
        if (c >= 0 && c < f.n * f.n) {
          rows.push(['water here', `${pct(f.wet[c])} wet · ${f.pond[c] > 0.005 ? metres(f.pond[c]) + ' standing' : 'no standing water'}`]);
          rows.push(['runoff', `${f.power[c].toFixed(2)} stream power`]);
          rows.push(['air', `${pct(f.fog[c])} fog · ${pct(f.lit[c])} sun`]);
        }
      }
      this.fill(list, rows);
      sheet.hidden = false;
      return;
    }
    const s: Sprite | ArchiveRecord | undefined = w.lookup(id);
    if (!s) {
      $('inspTitle').textContent = `#${id}`;
      $('inspSub').textContent = 'long gone; even the archive has forgotten it';
      this.fill(list, [['dot', partName]]);
      sheet.hidden = false;
      return;
    }
    const live = 'blobs' in s;
    const t: Traits = live ? (s as Sprite).t : decodeTraits(s.genome);
    const name = live ? (s as Sprite).name : (s as ArchiveRecord).name || nameOf(t);
    const alive = live && (s as Sprite).alive;
    $('inspTitle').textContent = name;
    const age = live ? (s as Sprite).age : (s as ArchiveRecord).died - s.born;
    const state = alive ? ((s as Sprite).dormant ? 'dormant' : 'living') : `gone since epoch ${live ? w.epoch - (s as Sprite).deadAge : (s as ArchiveRecord).died}`;
    $('inspSub').textContent = `#${s.id} · ${VERB_NAMES[t.verb]}er · ${state} · age ${age} · generation ${s.gen}`;
    sw.style.background = rgb(lineageColor(s.genome[G.HUE], 0, alive));

    let origin = ORIGIN_TEXT[s.origin] ?? s.origin;
    if (s.origin === 'split' || s.origin === 'spore') origin += ` of #${s.parent}`;
    if (s.origin === 'recurred' && s.echo) {
      const e = w.lookup(s.echo);
      origin += `, in the image of #${s.echo}${e ? ` (${'name' in e ? e.name : ''})` : ''}`;
    }
    rows.push(['story', origin + (s.founder && s.founder !== s.id ? ` · lineage of #${s.founder}` : '')]);
    rows.push(['lives on', top2(t.diet, DIET_NAMES)]);
    rows.push(['moves', top2(t.gait, GAIT_NAMES) + (t.step === 0 ? ' (stays put)' : '')]);
    if (live) {
      const sp = s as Sprite;
      const al = sp.alloc;
      rows.push(['spends on', Array.from(al).map((v, i) => [v, i] as const).sort((a, b) => b[0] - a[0]).slice(0, 3).map(([v, i]) => `${ACT_NAMES[i]} ${pct(v)}`).join(' · ')]);
      rows.push(['vitality', `integrity ${pct(Math.max(0, sp.integrity))} · income ${sp.income.toFixed(3)} / upkeep ${sp.upkeep.toFixed(3)}${sp.damage > 1e-4 ? ` · damage ${sp.damage.toFixed(3)}` : ''}`]);
      rows.push(['body', `${sp.blobs.length} elements · ${metres(Math.cbrt(Math.max(0, sp.volume)))} cubed · element radius ${metres(t.r)}`]);
      if (sp.host) {
        const h = w.lookup(sp.host);
        rows.push(['lives upon', `#${sp.host}${h ? ` ${'name' in h ? h.name : ''}` : ''} as ${t.mutual >= 0 ? 'a partner' : 'a parasite'}`]);
      }
    }
    rows.push(['legacy', `${s.offspring} offspring · ${s.splits} splits · ${s.merges} merges · persisted ${s.persistence.toFixed(0)}`]);
    if (!alive) rows.push(['end', live ? (s as Sprite).cause : (s as ArchiveRecord).cause]);
    rows.push(['this dot', `${partName} · intensity ${intensity.toFixed(2)}`]);
    this.fill(list, rows);
    sheet.hidden = false;
  }

  private fill(list: HTMLElement, rows: [string, string][]) {
    list.replaceChildren();
    for (const [k, v] of rows) {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      list.append(dt, dd);
    }
  }
}
