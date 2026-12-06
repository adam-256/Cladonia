# Genius Loci

*The spirits of a place, surfacing as you look.*

Genius Loci is a LiDAR survey of a sandstone glade that keeps evolving.
You walk a scanner through it. Every scan is a fan of laser pulses that
returns a point cloud, and between scans deep time passes. The spirits of
the place build, carve and drift, and each new snapshot shows what they
have become. You can orbit, pan and zoom freely through everything you
have scanned, then take the next look.

It runs in the browser on WebGL 2, on Android and on desktop, and it can
be installed as an app.

## The idea

After Walter Wink, who read the ancient "powers" as the inner spirit of
every outward form, a **sprite** here is any process that holds a niche by
continuing to happen. That includes a lichen cup and a mineral crust, and
also a runoff channel, a pool of mist and a weathering pit. Not all of
them are alive. Each sprite has a genome that sets:

- a **verb**: *build* (grow a body out of the stone), *carve* (cut into
  it) or *drift* (haze that pools and moves);
- a **diet**: light, rain, runoff, minerals, fog, or a host;
- a **gait**, the way it reaches toward opportunity: toward light, upward,
  downhill, toward water, along the surface, or wandering;
- a **habit of spending**, weighed each epoch by a tiny neural net:
  extend, entrench, seed, split or store.

Copying is only one way to last. A sprite can also entrench, split,
merge with a neighbour and trade genes, live on a host as partner or
parasite, go dormant, or form again wherever its conditions return. When
runoff comes back, the gully reopens. A dead carver leaves a groove that
the land remembers.

Nobody names a sprite in advance. Its name is read from what it has
become: *runoff channel*, *clinging mist*, *sun-split tafoni*, *mineral
crust*, *partnered cup-bearer*.

## Every flux is a ray

Sun, rain and your scanner all use one GPU ray-marcher over the same
signed-distance world:

| flux | scan | what its rays do |
| --- | --- | --- |
| rain | straight down, orthographic | wet the stone they reach; the water then routes downhill into channels and ponds |
| sun | orthographic along the sun's direction, which moves across the sky with the epochs | feed the light-eaters they strike, and scorch those without pigment |
| your scanner | a frame or a 360° sweep from where you stand | makes the point cloud you see, and is also a second sun (*observe / warm / blazing*) |

The scanner is **multi-return**, like a real airborne LiDAR. A pulse that
grazes mist records a faint first echo and continues to the stone behind
it. Light is shared fairly between the two: a ray that echoes in the haze
feeds the haze, and the ground behind it stays in shade.

## The economy, in one line each

A sprite lives on its income, which is shared fairly where sprites crowd
together.

**What fraction of a cell's resource does each sprite get?**

  share = min(1, A_cell / D)

*A_cell is the area of one grid cell, and D is the total area all
sprites claim in that cell. One sprite alone gets the whole cell. When
claims add up to more than the cell holds, everyone's portion shrinks
in proportion.*

**How much does a sprite earn in one epoch?**

  income = A · Σₖ dₖ · gₖ · ρₖ

*A is the sprite's area. For each food k (light, rain, runoff, minerals,
fog, host), dₖ is how strongly its genome prefers that food, gₖ is how
nourishing that food is, and ρₖ is how much of it reaches the sprite
after sharing. Foods add together rather than multiply, so a sprite can
live on any mix, and missing one food doesn't starve it.*

**What does staying alive cost?**

  upkeep = c_A · A + c_V · V,  damage = k · A · max(0, L − τ)²

*Maintenance grows with the area A and the volume V that a builder holds
up. Light L above the tolerance τ burns it, and the harm grows with the
square of the excess. Pigment lowers L. Light is smoothed across epochs,
so one bright scan can't kill a sprite.*

A sprite whose income keeps falling short of its upkeep shrinks, goes
dormant and dies. The world also obeys a few conservation laws. Fog that
mist condenses becomes dew. Evaporation turns wet stone back into fog.
Carving releases minerals, which runoff carries downhill and drops.
Carvers route around solid bodies.

## Coherence between snapshots

Snapshots know about one another.

- **Free-space carving.** If a new scan's rays pass straight through
  where an old dot was, that dot no longer exists. It becomes a ghost in
  the history.
- **Superseding.** A dot on a body that has since grown past it retires.
- **Resolution.** When a much finer scan confirms a surface, the coarse
  dot that stood for it retires and the fine dots take its place. A
  coarse look can never overrule a close one.

Scrub the **history** bar to see the glade at any earlier epoch.

## Controls

| | touch | mouse / keyboard |
| --- | --- | --- |
| orbit | one-finger drag | drag, or Q / E |
| pan | two-finger drag | right-, middle- or shift-drag, or W A S D / arrow keys |
| zoom toward a point | pinch | wheel (zooms to the cursor), or R / F |
| twist | two-finger rotate | |
| fly to a dot | double-tap | double-click |
| meet the sprite that left a dot | long-press | long-press, or I for the dot at the centre |
| scan | the round button | Space |
| colour: natural, lineage, epoch, intensity, height | *palette* | P |
| history | *history* | H |
| close panels | | Esc |

The **field kit** (☰) sets deep time per snapshot, scanner light, scan
density, frame or 360° pattern, dot size, depth shading, ghosts and
time-lapse. It also has *Remember this world*, which saves the survey on
your device so you can continue it later, and **export**, which saves the
dots you are looking at as a binary PLY point cloud. Each vertex carries
its position, natural colour, LiDAR intensity and the id of the sprite
that left it, and Blender, MeshLab and CloudCompare all open it. The
hosted page hands the PLY over inside a zip.

## On Android

Open the hosted page in Chrome, then choose **⋮ → Add to Home screen**
(or **Install app**). The app runs fullscreen and works offline after
the first load. It needs WebGL 2 with `EXT_color_buffer_float`, which
most Android phones from the last several years have. On phones the
point budget is 2.5 M dots and the field is coarser; on desktop it is
6 M.

## Building

```sh
npm install
npm run dev          # local server (also reachable from a phone on the same network)
npm run build        # dist/: static site with the installable app (manifest, icons, service worker)
npm run build:single # dist-single/genius-loci.html: one self-contained file
npm run typecheck
npm test             # unit tests (Vitest)
npm run e2e          # headless Chromium smoke test (needs Playwright and a browser)
```

`dist/` can be served from any static host and any sub-path. The app
registers its service worker only over HTTPS.

URL parameters: `?seed=N` starts a particular world, `?deep=N` sets the
epochs that pass per snapshot, `?autostart` skips the intro, and `?test`
runs a tiny world for automated checks.

`tests/e2e/evolve.mjs` runs many epochs headlessly. It logs field means,
the economics of each verb, births and deaths by cause, and portraits of
sprites. Use it to tune the ecology from real GPU scans.

## Layout

```
src/
  app.ts          the survey: scans, deep time, carving jobs, save/restore
  main.ts         page wiring, settings, input hooks
  gl/             WebGL helpers, the ray-march scanner, shaders, point renderer (eye-dome lighting)
  scan/           decoding returns into dots, light accounting, free-space carving
  cloud/          the growing point cloud in chunks, with history
  sim/            fields (water, fog, minerals, light), genomes, the brain, the sprites
  ui/             camera, touch and mouse input, HUD and inspector
  store/          IndexedDB persistence
  export.ts       binary PLY export of the dots you see (zipped for hosted pages)
```

## Credits

The concept comes from Walter Wink's reading of the powers as the inner
spirit of outward forms. The project is inspired in part by Fraser
Price's evolving neural-particle worlds, and by the sandstone glades of
Petit Jean, Arkansas. All code and interpretation are original.
