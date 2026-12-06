// All GLSL lives here. The world exists only as a signed distance function;
// the scanner is the sole way anything becomes visible.

export const FULLSCREEN_VS = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;

uniform uint uSeedU;

uint hash1(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x;
}
float u2f(uint h) { return float(h >> 8) * (1.0 / 16777216.0); }
uint ih(int v) { return uint(v + 16777216); }
uint hash2i(ivec2 c) { return hash1(ih(c.x) ^ hash1(ih(c.y) ^ uSeedU)); }
uint hash3i(ivec3 c) { return hash1(ih(c.x) ^ hash1(ih(c.y) ^ hash1(ih(c.z) ^ uSeedU))); }

float vnoise2(vec2 p) {
  vec2 i = floor(p); vec2 f = p - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec2 c = ivec2(i);
  float a = u2f(hash2i(c)), b = u2f(hash2i(c + ivec2(1, 0)));
  float d = u2f(hash2i(c + ivec2(0, 1))), e = u2f(hash2i(c + ivec2(1, 1)));
  return mix(mix(a, b, u.x), mix(d, e, u.x), u.y);
}

float vnoise3(vec3 p) {
  vec3 i = floor(p); vec3 f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec3 c = ivec3(i);
  float a = u2f(hash3i(c)),                 b = u2f(hash3i(c + ivec3(1, 0, 0)));
  float d = u2f(hash3i(c + ivec3(0, 1, 0))), e = u2f(hash3i(c + ivec3(1, 1, 0)));
  float g = u2f(hash3i(c + ivec3(0, 0, 1))), h = u2f(hash3i(c + ivec3(1, 0, 1)));
  float k = u2f(hash3i(c + ivec3(0, 1, 1))), l = u2f(hash3i(c + ivec3(1, 1, 1)));
  return mix(mix(mix(a, b, u.x), mix(d, e, u.x), u.y), mix(mix(g, h, u.x), mix(k, l, u.x), u.y), u.z);
}

// F1, F2 cellular distances (in cell units); feature point and its hash out.
vec2 voronoi2(vec2 x, out vec2 feat, out uint cellH) {
  vec2 n = floor(x); vec2 f = x - n;
  float F1 = 64.0, F2 = 64.0;
  feat = n; cellH = 0u;
  for (int j = -1; j <= 1; j++)
  for (int i = -1; i <= 1; i++) {
    ivec2 c = ivec2(n) + ivec2(i, j);
    uint h = hash2i(c + ivec2(5003, -7919));
    vec2 o = vec2(u2f(h), u2f(hash1(h + 0x632be5abu))) * 0.8 + 0.1;
    vec2 r = vec2(float(i), float(j)) + o - f;
    float d = dot(r, r);
    if (d < F1) { F2 = F1; F1 = d; feat = n + vec2(float(i), float(j)) + o; cellH = h; }
    else if (d < F2) { F2 = d; }
  }
  return vec2(sqrt(F1), sqrt(F2));
}

float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float smax(float a, float b, float k) { return -smin(-a, -b, k); }
float dot2(vec2 v) { return dot(v, v); }

float sdEllipsoid(vec3 p, vec3 r) {
  float k0 = length(p / r);
  float k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / max(k1, 1e-9);
}

// Vertical capped cone centred at the origin, y in [-h, h], radius r1 at the
// bottom and r2 at the top (after Inigo Quilez).
float sdCappedCone(vec3 p, float h, float r1, float r2) {
  vec2 q = vec2(length(p.xz), p.y);
  vec2 k1 = vec2(r2, h);
  vec2 k2 = vec2(r2 - r1, 2.0 * h);
  vec2 ca = vec2(q.x - min(q.x, (q.y < 0.0) ? r1 : r2), abs(q.y) - h);
  vec2 cb = q - k1 + k2 * clamp(dot(k1 - q, k2) / dot2(k2), 0.0, 1.0);
  float s = (cb.x < 0.0 && ca.y < 0.0) ? -1.0 : 1.0;
  return s * sqrt(min(dot2(ca), dot2(cb)));
}

float sdSeg2(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

vec3 qrotInv(vec4 q, vec3 v) {
  vec3 u = -q.xyz;
  vec3 t = 2.0 * cross(u, v);
  return v + q.w * t + cross(u, t);
}

uint packOct(vec3 n) {
  n /= (abs(n.x) + abs(n.y) + abs(n.z));
  vec2 e = n.xy;
  if (n.z < 0.0) {
    vec2 s = vec2(e.x >= 0.0 ? 1.0 : -1.0, e.y >= 0.0 ? 1.0 : -1.0);
    e = (1.0 - abs(e.yx)) * s;
  }
  uvec2 u = uvec2(clamp(e * 0.5 + 0.5, 0.0, 1.0) * 65535.0 + 0.5);
  return u.x | (u.y << 16);
}
`;

const WORLD = /* glsl */ `
uniform sampler2D uOrg;
uniform usampler2D uCells;
uniform usampler2D uList;
uniform vec3 uGridMin;
uniform float uCell;
uniform ivec3 uDims;
uniform int uEntries;

// ---------------------------------------------------------------- rock ---
// A sandstone glade: gentle ground, half-buried "turtle" domes, polygonal
// plates split by joints, sub-plates, concentric terraces, weathering pits,
// iron (Liesegang-like) bands and a fractal grain that keeps resolving as
// the beam footprint shrinks.

const float DOME_CELL = 11.0;

float groundCoarse(vec2 xz) {
  return 0.9 * sin(xz.x * 0.071 + 1.3) * cos(xz.y * 0.063 - 0.4) + 0.5 * sin((xz.x + xz.y) * 0.037 + 2.0);
}

float groundH(vec2 xz) {
  return groundCoarse(xz) + 0.55 * (vnoise2(xz * 0.13 + 11.0) - 0.5) + 0.22 * (vnoise2(xz * 0.31 - 7.0) - 0.5);
}

float rockBase(vec3 p) {
  float d = (p.y - groundH(p.xz)) * 0.85;
  vec2 c = floor(p.xz / DOME_CELL);
  for (int j = -1; j <= 1; j++)
  for (int i = -1; i <= 1; i++) {
    ivec2 cc = ivec2(c) + ivec2(i, j);
    uint h = hash2i(cc + ivec2(913, 37));
    if (u2f(h) > 0.66) continue;
    vec2 o = vec2(u2f(hash1(h + 1u)), u2f(hash1(h + 2u)));
    vec2 ctr = (vec2(cc) + 0.25 + 0.5 * o) * DOME_CELL;
    float R = 2.0 + 3.2 * u2f(hash1(h + 3u));
    float k = 0.42 + 0.36 * u2f(hash1(h + 4u));
    vec3 q = p - vec3(ctr.x, groundCoarse(ctr) - R * k * 0.3, ctr.y);
    if (length(q) - R * 1.3 > d + 1.0) continue;
    float a = u2f(hash1(h + 5u)) * 6.2831853;
    float ca = cos(a), sa = sin(a);
    q.xz = vec2(ca * q.x + sa * q.z, -sa * q.x + ca * q.z);
    vec3 rad = vec3(R, R * k, R * (0.75 + 0.45 * u2f(hash1(h + 6u))));
    d = smin(d, sdEllipsoid(q, rad), 0.9);
  }
  return d;
}

struct RockI { float crack; float pit; float ring; float band; };

float rockDisp(vec3 p, float fp, out RockI ri) {
  vec2 q = p.xz + p.y * vec2(0.33, -0.27);
  vec2 feat; uint ch;
  vec2 v = voronoi2(q * 1.05, feat, ch);
  float e = v.y - v.x;
  float cr = 1.0 - smoothstep(0.0, 0.12, e); cr *= cr;
  float crack = cr * (1.0 - smoothstep(0.06, 0.22, fp));
  vec2 feat2; uint ch2;
  vec2 v2 = voronoi2(q * 3.4 + 17.3, feat2, ch2);
  float e2 = v2.y - v2.x;
  float cr2 = 1.0 - smoothstep(0.0, 0.14, e2); cr2 *= cr2;
  float sub = step(0.4, u2f(hash1(ch + 77u)));
  float crack2 = cr2 * sub * (1.0 - smoothstep(0.02, 0.08, fp));
  float hp = u2f(hash1(ch + 11u));
  float r = v.x / 1.05;
  float ring = 0.0, pit = 0.0, band = 0.0;
  if (hp < 0.17) {
    float sp = 0.07 + 0.06 * u2f(hash1(ch + 12u));
    float x = r / sp;
    float st = floor(x) + smoothstep(0.7, 1.0, fract(x));
    ring = min(st, 5.0) * 0.018 * (1.0 - smoothstep(0.03, 0.1, fp));
  } else if (hp < 0.34) {
    float pr = 0.16 + 0.24 * u2f(hash1(ch + 13u));
    float t = r / pr;
    pit = max(0.0, 1.0 - t * t);
    pit *= sqrt(pit);
  }
  if (hp > 0.6 && hp < 0.84) {
    band = smoothstep(0.55, 0.92, 0.5 + 0.5 * sin(r * (38.0 + 34.0 * hp) + vnoise2(q * 3.0) * 3.0));
  }
  float g = 0.0, amp = 0.010, wl = 0.22;
  vec3 pp = p * (1.0 / wl);
  for (int i = 0; i < 14; i++) {
    if (wl < fp * 1.5) break;
    g += amp * (vnoise3(pp) - 0.5);
    amp *= 0.5; wl *= 0.4926; pp *= 2.03;
  }
  ri.crack = max(crack, crack2 * 0.7);
  ri.pit = pit; ri.ring = ring; ri.band = band;
  return 0.065 * crack + 0.026 * crack2 + ring + 0.17 * pit + g;
}

float rockDist(vec3 p, float fp, out RockI ri) {
  ri = RockI(0.0, 0.0, 0.0, 0.0);
  float d = rockBase(p);
  if (d > 0.45) return d;
  return d + rockDisp(p, fp, ri);
}

// ----------------------------------------------------------- organisms ---
vec4 orgTex(int i, int k) {
  int t = i * 8 + k;
  return texelFetch(uOrg, ivec2(t % 2048, t / 2048), 0);
}

struct OrgHit { float level; float part; float scale; };

// Recursive body evaluated by folding space into one child per level, so the
// cost is O(depth) however many branches there are. Recursion stops when a
// subtree would be smaller than the beam footprint: zooming in and scanning
// again resolves deeper levels.
float orgDist(vec3 pw, int i, vec4 t0, float fp, float best, inout OrgHit oh) {
  vec4 t1 = orgTex(i, 1), t2 = orgTex(i, 2), t3 = orgTex(i, 3), t4 = orgTex(i, 4), t5 = orgTex(i, 5);
  float S = t2.x;
  vec3 p = qrotInv(t1, pw - t0.xyz) / S;
  float r0 = t2.y, r1 = t2.z, kids = t2.w;
  float ratio = t3.x, tilt = t3.y, twist = t3.z;
  int depth = int(t3.w + 0.5);
  float cupR = t4.x, cupH = t4.y, cupT = t4.z, capR = t4.w;
  float attach = t5.x, jit = t5.y, grain = t5.z;
  uint path = hash1(uint(fract(t5.w) * 262144.0) + 17u);
  float fpl = fp / S;
  float sc = 1.0;
  float dmin = 1e9;
  float sect = 6.2831853 / kids;
  float reach = 1.0 + jit * 0.5 + cupH + cupR + capR + r1 + 0.1;
  float subR = reach * ratio / (1.0 - ratio);
  vec2 cupA = vec2(r1 * 0.5, -cupT * 0.5), cupB = vec2(cupR, cupH);
  vec2 cupN = normalize(vec2(-(cupB.y - cupA.y), cupB.x - cupA.x));
  for (int lev = 0; lev < 12; lev++) {
    float L = 1.0 + (u2f(path) - 0.5) * jit;
    float ds = sdCappedCone(p - vec3(0.0, L * 0.5, 0.0), L * 0.5, r0, r1);
    float part = 1.0;
    if (cupR > 0.0) {
      vec2 q2 = vec2(length(p.xz), p.y - L);
      float dc = sdSeg2(q2, cupA, cupB) - cupT;
      if (dc < ds) part = dot(q2 - cupA, cupN) > 0.0 ? 2.0 : 3.0;
      ds = smin(ds, dc, 0.04);
    }
    bool last = lev + 1 >= depth;
    if (last && capR > 0.0) {
      float dcap = length(p - vec3(0.0, L + capR * 0.6, 0.0)) - capR;
      if (dcap < ds) part = 4.0;
      ds = smin(ds, dcap, 0.03);
    }
    if (grain > 0.0 && ds < r1) ds += grain * r1 * 0.6 * sin(p.x * 61.0) * sin(p.y * 57.0) * sin(p.z * 53.0);
    float dw = ds * sc;
    if (dw < dmin) {
      dmin = dw;
      oh.level = float(lev);
      oh.part = part;
      oh.scale = sc * S * 2.0 * max(r1, part > 1.5 && part < 3.5 ? cupR * 0.6 : r0);
    }
    if (last) break;
    if (sc * ratio * reach < fpl * 0.75) break;
    float a = atan(p.z, p.x) - twist;
    float ai = floor(a / sect + 0.5);
    float af = a - ai * sect;
    float rr = length(p.xz);
    p = vec3(rr * cos(af), p.y, rr * sin(af));
    path = hash1(path ^ (uint(int(ai) + 64) * 0x9E3779B9u) ^ uint(lev + 1));
    vec3 att = attach < 0.5 ? vec3(0.0, L, 0.0) : (attach < 1.5 ? vec3(cupR, L + cupH, 0.0) : vec3(0.0, L + cupH * 0.3, 0.0));
    p -= att;
    if ((length(p) - subR) * sc > dmin) break;
    float th = tilt * (1.0 + (u2f(hash1(path + 7u)) - 0.5) * jit);
    float c = cos(th), s = sin(th);
    p = vec3(c * p.x - s * p.y, s * p.x + c * p.y, p.z);
    p /= ratio;
    sc *= ratio;
  }
  return dmin * S;
}

// ---------------------------------------------------------------- scene ---
float sdBox(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }

// Round cone between arbitrary points (after iq).
float sdRoundCone(vec3 p, vec3 a, vec3 b, float r1, float r2) {
  vec3 ba = b - a;
  float l2 = dot(ba, ba);
  float rr = r1 - r2;
  float a2 = l2 - rr * rr;
  if (l2 < 1e-12 || a2 < 1e-12) return length(p - (r1 >= r2 ? a : b)) - max(r1, r2);
  float il2 = 1.0 / l2;
  vec3 pa = p - a;
  float y = dot(pa, ba);
  float z = y - l2;
  vec3 xv = pa * l2 - ba * y;
  float x2 = dot(xv, xv);
  float y2 = y * y * l2;
  float z2 = z * z * l2;
  float k = sign(rr) * rr * rr * x2;
  if (sign(z) * a2 * z2 > k) return sqrt(x2 + z2) * il2 - r2;
  if (sign(y) * a2 * y2 < k) return sqrt(x2 + y2) * il2 - r1;
  return (sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
}

// Fractal grain on built matter, evaluated in the element's own frame so it
// keeps resolving as the beam narrows.
float segGrain(vec3 q, float r, float amp, float fp, float seed) {
  float g = 0.0, a = amp * r, wl = r * 0.9;
  vec3 pp = q / wl + seed * 91.0;
  for (int i = 0; i < 9; i++) {
    if (wl < fp * 1.5) break;
    g += a * (vnoise3(pp) - 0.5);
    a *= 0.5; wl *= 0.5; pp *= 2.0;
  }
  return g;
}

uniform sampler2D uField;   // wet, mineral, drainage, sun
uniform vec4 uFieldRect;    // x0, z0, size, 1/size
uniform int uHazeOn;

vec4 fieldAt(vec2 xz) {
  vec2 uv = (xz - uFieldRect.xy) * uFieldRect.w;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return vec4(0.2, 0.0, 0.0, 1.0);
  return texture(uField, uv);
}

struct Scene { int ent; int carver; float haze; int hazeEnt; };

// Full scene. sc.ent = entry of the nearest solid element (-1 rock); sc.carver
// = entry of the carve that shaped the rock here; sc.haze = scattering density.
// Set once a ray has echoed in haze: it then passes through mist to the
// last return (multi-return LiDAR), so haze no longer limits its steps.
bool gHazeDone = false;

// lim = largest safe step given the acceleration grid and nearby haze.
// Within a cell, carves are listed first so the rock is final before solids
// are culled against it.
float mapScene(vec3 p, float fp, out float lim, inout OrgHit oh, out RockI ri, out Scene sc) {
  float rock = rockDist(p, fp, ri);
  sc = Scene(-1, -1, 0.0, -1);
  vec3 g = (p - uGridMin) / uCell;
  vec3 dimsF = vec3(uDims);
  if (uEntries == 0) { lim = 1e9; return rock; }
  if (any(lessThan(g, vec3(0.0))) || any(greaterThanEqual(g, dimsF))) {
    vec3 hb = dimsF * uCell * 0.5;
    lim = max(sdBox(p - (uGridMin + hb), hb), uCell * 0.5);
    return rock;
  }
  lim = uCell;
  ivec3 c = ivec3(g);
  int ci = c.x + uDims.x * (c.y + uDims.y * c.z);
  uvec2 cl = texelFetch(uCells, ivec2(ci % 1024, ci / 1024), 0).xy;
  float best = 1e9, hzBest = 0.0;
  for (uint k = 0u; k < cl.y; k++) {
    int li = int(cl.x + k);
    int idx = int(texelFetch(uList, ivec2(li % 2048, li / 2048), 0).x);
    vec4 t0 = orgTex(idx, 0);
    float bound = length(p - t0.xyz) - t0.w;
    float st = orgTex(idx, 5).w;
    int kind = int(st);
    if (kind == 6) {
      if (uHazeOn == 0 || gHazeDone) continue;
      float r = t0.w;
      vec3 dp = p - t0.xyz;
      float q = dot(dp, dp) / (r * r);
      if (q < 1.0) {
        float dn = orgTex(idx, 3).x * (1.0 - q) * (1.0 - q);
        sc.haze += dn;
        if (dn > hzBest) { hzBest = dn; sc.hazeEnt = idx; }
        lim = min(lim, 0.2 * r);
      } else lim = min(lim, max(bound, 0.2 * r));
      continue;
    }
    if (kind == 5) {
      float kb = orgTex(idx, 3).x;
      if (bound > kb) continue;
      vec4 t1 = orgTex(idx, 1), t2 = orgTex(idx, 2);
      float cs = sdRoundCone(p, t1.xyz, t2.xyz, t1.w, t2.w);
      if (-cs > rock) sc.carver = idx;
      rock = smax(rock, -cs, kb);
      continue;
    }
    if (bound > min(best, rock)) continue;
    if (kind >= 3) {
      vec4 t1 = orgTex(idx, 1), t2 = orgTex(idx, 2);
      float rm = max(t1.w, t2.w);
      float d = sdRoundCone(p, t1.xyz, t2.xyz, t1.w, t2.w);
      float ga = orgTex(idx, 3).x;
      if (ga > 0.0 && d < rm * 0.6) d += segGrain(p - t1.xyz, rm, ga, fp, fract(st));
      if (d < best) { best = d; sc.ent = idx; oh = OrgHit(0.0, 5.0, rm * 2.0); }
      continue;
    }
    OrgHit tmp = OrgHit(0.0, 0.0, 0.0);
    float od = orgDist(p, idx, t0, fp, best, tmp);
    if (od < best) { best = od; sc.ent = idx; oh = tmp; }
  }
  if (rock <= best) { sc.ent = -1; return rock; }
  sc.carver = -1;
  return best;
}

float mapD(vec3 p, float fp) {
  float lim; OrgHit oh = OrgHit(0.0, 0.0, 0.0); RockI ri; Scene sc;
  return mapScene(p, fp, lim, oh, ri, sc);
}

vec3 sceneNormal(vec3 p, float fp) {
  float h = max(fp * 0.35, 2e-6);
  const vec2 k = vec2(1.0, -1.0);
  return normalize(k.xyy * mapD(p + k.xyy * h, fp) + k.yyx * mapD(p + k.yyx * h, fp) +
                   k.yxy * mapD(p + k.yxy * h, fp) + k.xxx * mapD(p + k.xxx * h, fp));
}

// Rock wears the field: wet ground darkens, runoff leaves varnish streaks on
// steep faces, minerals settle as pale and rusty crusts, moss takes the wet shade.
vec3 rockColor(vec3 p, vec3 n, RockI ri, vec4 fld, float carved) {
  float up = smoothstep(0.1, 0.6, n.y);
  // Sandstone: pale tan-grey, warmer where iron has leached through.
  float nv = vnoise3(p * 1.7);
  vec3 c = mix(vec3(0.52, 0.48, 0.41), vec3(0.60, 0.49, 0.37), smoothstep(0.3, 0.8, nv));
  c = mix(c, vec3(0.66, 0.65, 0.61), smoothstep(0.55, 0.9, vnoise3(p * 0.6 + 3.1)) * 0.5);
  // Joints, pits and ring-cups expose fresher, warmer stone.
  c = mix(c, vec3(0.70, 0.55, 0.40), clamp(ri.crack * 0.45 + ri.pit * 0.3 + ri.ring * 6.0, 0.0, 0.7));
  // Iron bands (Liesegang rings) in rust.
  c = mix(c, vec3(0.66, 0.33, 0.15), ri.band * 0.65);
  // Black lichen rosettes on the open faces.
  float lich = smoothstep(0.5, 0.7, vnoise3(p * 0.9 + 7.3) * 0.65 + vnoise3(p * 5.3) * 0.35) * up * (1.0 - ri.crack);
  c = mix(c, vec3(0.12, 0.115, 0.105), lich * 0.8);
  // Pale weathering rind.
  float rind = smoothstep(0.55, 0.65, vnoise3(p * 2.3) * 0.65 + vnoise3(p * 7.1) * 0.35) * up * (1.0 - ri.crack);
  c = mix(c, vec3(0.78, 0.77, 0.72), rind * 0.35);
  // Desert-varnish streaks where water runs down steep faces.
  float steep = 1.0 - smoothstep(0.5, 0.9, n.y);
  float streak = smoothstep(0.35, 0.7, vnoise3(p * vec3(7.0, 0.6, 7.0)));
  c = mix(c, vec3(0.10, 0.08, 0.065), clamp(fld.z * steep * 1.5, 0.0, 0.8) * streak);
  // Mineral crusts where runoff left salts and iron.
  vec3 crust = mix(vec3(0.90, 0.88, 0.82), vec3(0.70, 0.36, 0.17), smoothstep(0.3, 0.7, vnoise3(p * 3.0 + 5.0)));
  c = mix(c, crust, clamp(fld.y * 0.9 - 0.05, 0.0, 0.75) * up);
  // Moss where water lingers out of the full sun.
  float wet = clamp(ri.crack * 0.5 + ri.pit * 0.6 + fld.x * 0.8 + carved * 0.25, 0.0, 1.0);
  c = mix(c, vec3(0.20, 0.33, 0.09), wet * (1.0 - 0.6 * fld.w) * smoothstep(0.4, 0.75, vnoise3(p * 4.0)) * 0.9);
  return c * (1.0 - 0.28 * wet);
}
`;

export const SCAN_FS = /* glsl */ `#version 300 es
${COMMON}
${WORLD}

uniform vec3 uOrigin;       // scanner position (world, float)
uniform mat3 uBasis;        // right, up, back
uniform int uPattern;       // 0 frame, 1 sweep, 2 ortho
uniform vec2 uHalf;         // frame: tan(half fov) x,y; sweep: (pi, elevation half range); ortho: half extents
uniform vec2 uRes;
uniform float uAlpha;       // angular spacing (rad) — beam divergence
uniform float uFootprint;   // ortho: constant footprint
uniform float uJitter;
uniform uint uScanSeed;
uniform float uMaxT;
uniform int uMaxSteps;
uniform float uHazeK;       // scattering per metre at density 1

layout(location = 0) out uvec4 o0;
layout(location = 1) out uvec4 o1;
// First return (a faint echo from haze), when there was one.
layout(location = 2) out uvec4 o2;
layout(location = 3) out uvec4 o3;

uint packColor(vec3 col, float inten) {
  col = clamp(col, 0.0, 1.0);
  return (uint(col.r * 255.0 + 0.5) << 24) | (uint(col.g * 255.0 + 0.5) << 16) | (uint(col.b * 255.0 + 0.5) << 8) | uint(clamp(inten, 0.0, 1.0) * 255.0 + 0.5);
}

uint packScale(float s) { return uint(clamp((log2(max(s, 1e-9)) + 14.0) * 10.0, 0.0, 255.0)); }

int ownerOf(int ent) { return int(orgTex(ent, 7).w + 0.5); }

void main() {
  ivec2 pix = ivec2(gl_FragCoord.xy);
  uint hs = hash1(uint(pix.x) * 0x8da6b343u ^ uint(pix.y) * 0xd8163841u ^ uScanSeed);
  vec2 jit = (vec2(u2f(hs), u2f(hash1(hs))) - 0.5) * uJitter;
  vec2 uv = (vec2(pix) + 0.5 + jit) / uRes;
  vec2 ndc = uv * 2.0 - 1.0;
  vec3 ro = uOrigin, rd;
  float fp0 = 0.0, alpha = uAlpha;
  if (uPattern == 0) {
    rd = uBasis * normalize(vec3(ndc.x * uHalf.x, ndc.y * uHalf.y, -1.0));
  } else if (uPattern == 1) {
    float az = ndc.x * 3.14159265;
    float el = ndc.y * uHalf.y;
    rd = uBasis * vec3(cos(el) * sin(az), sin(el), -cos(el) * cos(az));
  } else {
    ro = uOrigin + uBasis * vec3(ndc.x * uHalf.x, ndc.y * uHalf.y, 0.0);
    rd = -uBasis[2];
    fp0 = uFootprint; alpha = 0.0;
  }

  float t = 0.0, tPrev = 0.0, hazeT = 0.0;
  bool hit = false, hazed = false;
  int hazeEnt = -1;
  for (int i = 0; i < 400; i++) {
    if (i >= uMaxSteps) break;
    vec3 p = ro + rd * t;
    float fp = fp0 + t * alpha;
    float lim; OrgHit oh = OrgHit(0.0, 0.0, 0.0); RockI ri; Scene sc;
    float d = mapScene(p, fp, lim, oh, ri, sc);
    float eps = max(fp * 0.3, 1e-6 * (1.0 + t));
    if (d < eps) { hit = true; break; }
    float dt = min(d * 0.8, lim);
    if (sc.haze > 0.0 && !hazed) {
      // Fog and dust return light stochastically, as they do to real LiDAR.
      // The echo is the first return; the pulse goes on to the last.
      float ps = 1.0 - exp(-uHazeK * sc.haze * dt);
      uint hh = hash1(hs ^ (uint(i + 1) * 0x9E3779B9u));
      if (u2f(hh) < ps) {
        hazed = true;
        gHazeDone = true;
        hazeEnt = sc.hazeEnt;
        hazeT = t + u2f(hash1(hh + 1u)) * dt;
      }
    }
    tPrev = t;
    t += dt;
    if (t > uMaxT) break;
  }

  float range = uPattern == 2 ? 1.0 : 1.0 / (1.0 + (t * t) / 6400.0);
  vec3 rel = (ro - uOrigin) + rd * t;
  if (hazed && hazeEnt >= 0) {
    vec4 t6 = orgTex(hazeEnt, 6), t0 = orgTex(hazeEnt, 0);
    float hr = uPattern == 2 ? 1.0 : 1.0 / (1.0 + (hazeT * hazeT) / 6400.0);
    vec3 hrel = (ro - uOrigin) + rd * hazeT;
    uint idw = uint(ownerOf(hazeEnt) + 1) | (7u << 16) | (1u << 24);
    o2 = uvec4(floatBitsToUint(hrel.x), floatBitsToUint(hrel.y), floatBitsToUint(hrel.z), packColor(t6.rgb, 0.08 + 0.25 * hr));
    o3 = uvec4(idw, 200u | (packScale(t0.w) << 8), floatBitsToUint(hazeT), 0u);
  } else {
    o2 = uvec4(0u);
    o3 = uvec4(0u);
  }
  if (!hit) {
    o0 = uvec4(0u);
    o1 = uvec4(0u, 0u, 0u, floatBitsToUint(min(t, uMaxT)));
    return;
  }

  // Refine the crossing (displacement is not perfectly Lipschitz).
  float lo = tPrev, hiT = t;
  for (int k = 0; k < 6; k++) {
    float tm = 0.5 * (lo + hiT);
    float fp = fp0 + tm * alpha;
    if (mapD(ro + rd * tm, fp) < max(fp * 0.3, 1e-6 * (1.0 + tm))) hiT = tm; else lo = tm;
  }
  t = hiT;
  vec3 p = ro + rd * t;
  rel = (ro - uOrigin) + rd * t;
  float fp = fp0 + t * alpha;
  float lim; OrgHit oh = OrgHit(0.0, 0.0, 0.0); RockI ri; Scene sc;
  mapScene(p, fp, lim, oh, ri, sc);
  vec3 n = sceneNormal(p, fp);
  if (dot(n, rd) > 0.0) n = -n;

  vec3 col; float water; float refl; uint part = 0u; uint level = 0u; float scaleM = 1e6;
  uint dead = 0u;
  int owner = -1;
  if (sc.ent < 0) {
    vec4 fld = fieldAt(p.xz);
    float carved = sc.carver >= 0 ? 1.0 : 0.0;
    col = rockColor(p, n, ri, fld, carved);
    water = clamp(0.08 + 0.5 * ri.crack + 0.8 * ri.pit + 3.0 * ri.ring + fld.x * 0.8 + carved * 0.2, 0.0, 1.0) * (0.35 + 0.65 * max(0.0, n.y));
    refl = 0.25 + 0.9 * dot(col, vec3(0.3, 0.5, 0.2));
    if (sc.carver >= 0) { owner = ownerOf(sc.carver); part = 6u; }
  } else {
    int e = sc.ent;
    vec4 t6 = orgTex(e, 6), t7 = orgTex(e, 7);
    float st = orgTex(e, 5).w;
    int kind = int(st);
    dead = (kind == 0 || kind == 4) ? 1u : 0u;
    owner = int(t7.w + 0.5);
    part = uint(oh.part + 0.5);
    level = uint(min(oh.level, 15.0));
    col = t6.rgb;
    if (part == 2u) col = mix(col, vec3(0.82, 0.86, 0.62), 0.3);
    if (part == 4u && dead == 0u) col = t7.rgb;
    col *= 0.85 + 0.3 * vnoise3((p - orgTex(e, 0).xyz) * (40.0 / max(oh.scale, 1e-4)));
    water = part == 2u ? 0.85 : 0.12 + 0.25 * max(0.0, n.y);
    refl = clamp(t6.a + 0.35, 0.0, 1.0);
    scaleM = oh.scale;
  }
  // Natural colour carries the soft light of an open sky, as a photo-coloured survey does.
  col *= 0.66 + 0.34 * clamp(n.y * 0.5 + 0.5, 0.0, 1.0);
  float cosI = abs(dot(n, rd));
  float inten = refl * (0.25 + 0.75 * cosI) * range;
  uint idw = uint(owner + 1) | (part << 16) | (level << 20) | (1u << 24) | (dead << 25);
  uint misc = uint(clamp(water, 0.0, 1.0) * 255.0 + 0.5) | (packScale(scaleM) << 8) | (uint(clamp(ri.crack, 0.0, 1.0) * 255.0) << 16) | (uint(clamp(ri.pit, 0.0, 1.0) * 255.0) << 24);
  o0 = uvec4(floatBitsToUint(rel.x), floatBitsToUint(rel.y), floatBitsToUint(rel.z), packOct(n));
  o1 = uvec4(packColor(col, inten), idw, misc, floatBitsToUint(t));
}`;


// ------------------------------------------------------------ points ---
export const POINTS_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec4 aNat;
layout(location = 2) in vec4 aLin;
layout(location = 3) in uint aCarved;

uniform vec3 uOffset;      // chunk origin - camera (computed in double precision)
uniform mat3 uView;
uniform vec2 uFocal;       // ndc scale x, y
uniform float uLogF;
uniform float uNearS;
uniform float uPxPerUnit;  // pixels per world unit at depth 1
uniform float uAlpha;      // beam spacing of this chunk
uniform float uFoot0;      // constant footprint (ortho chunks)
uniform float uPtScale;
uniform float uMinPx, uMaxPx;
uniform int uPalette;      // 0 natural 1 lineage 2 epoch 3 intensity 4 height
uniform float uEpoch;      // epoch of this chunk
uniform float uViewEpoch;
uniform float uMaxEpoch;
uniform float uFresh;      // seconds since the chunk was revealed
uniform float uSweep;      // seconds the reveal sweep takes
uniform float uCount;
uniform int uGhost;        // pass: 0 solid dots, 1 ghosts (carved), 2 mist echoes
uniform float uOriginY;    // world y of chunk origin
uniform float uFocusD;     // camera distance to orbit target

out vec4 vCol;
out float vFlash;

vec3 turbo(float x) {
  x = clamp(x, 0.0, 1.0);
  vec4 kr = vec4(0.13572138, 4.61539260, -42.66032258, 132.13108234);
  vec4 kg = vec4(0.09140261, 2.19418839, 4.84296658, -14.18503333);
  vec4 kb = vec4(0.10667330, 12.64194608, -60.58204836, 110.36276771);
  vec2 kr2 = vec2(-152.94239396, 59.28637943), kg2 = vec2(4.27729857, 2.82956604), kb2 = vec2(-89.90310912, 27.34824973);
  vec4 v4 = vec4(1.0, x, x * x, x * x * x);
  vec2 v2 = v4.zw * v4.z;
  return vec3(dot(v4, kr) + dot(v2, kr2), dot(v4, kg) + dot(v2, kg2), dot(v4, kb) + dot(v2, kb2));
}

void hide() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vCol = vec4(0.0); vFlash = 0.0; }

void main() {
  int part = int(aLin.a * 255.0 + 0.5) & 7;
  bool carved = float(aCarved & 0x7fffu) <= uViewEpoch;
  if (uEpoch > uViewEpoch) { hide(); return; }
  // Mist is weather: drawn in its own pass, only in the epoch it was heard.
  if ((part == 7) != (uGhost == 2)) { hide(); return; }
  if (uGhost == 2 && (carved || uEpoch < uViewEpoch)) { hide(); return; }
  if (uGhost != 2 && (uGhost == 1) != carved) { hide(); return; }
  // Re-measured by a finer look: replaced, not lost. No ghost.
  if (uGhost == 1 && (aCarved & 0x8000u) != 0u) { hide(); return; }
  float reveal = float(gl_VertexID) / max(uCount, 1.0) * uSweep;
  float age = uFresh - reveal;
  if (age < 0.0) { hide(); return; }
  vec3 v = uView * (aPos + uOffset);
  float w = -v.z;
  if (w <= uNearS * 1e-3) { hide(); return; }
  float scanDist = length(aPos);
  float foot = max(scanDist * uAlpha, uFoot0) * 1.4;
  float px = foot * uPxPerUnit / w * uPtScale;
  gl_PointSize = clamp(uGhost == 1 ? px * 0.6 : uGhost == 2 ? px * 0.8 : px, uMinPx, uGhost == 2 ? uMaxPx * 0.5 : uMaxPx);
  gl_Position = vec4(v.x * uFocal.x, v.y * uFocal.y, (log2(1.0 + w / uNearS) * uLogF - 1.0) * w, w);

  vec3 c;
  if (uPalette == 0) c = aNat.rgb;
  else if (uPalette == 1) c = aLin.rgb;
  else if (uPalette == 2) c = turbo(0.08 + 0.84 * uEpoch / max(uMaxEpoch, 1.0)) * (0.55 + 0.6 * aNat.a);
  else if (uPalette == 3) c = mix(vec3(0.02, 0.03, 0.08), vec3(0.85, 0.95, 1.0), pow(aNat.a, 0.7));
  else c = turbo(fract((aPos.y + uOriginY) / 6.0 + 0.5) * 0.9 + 0.05);
  // Mist glows faintly and adds up where it is thick.
  if (part == 7) c = mix(c, vec3(0.66, 0.74, 0.86), 0.55) * 0.45;
  float flash = exp(-age * 3.0);
  vFlash = flash;
  c = mix(c, vec3(1.0, 0.92, 0.85), flash * 0.75);
  if (uGhost == 1) {
    float g = dot(c, vec3(0.3, 0.5, 0.2));
    c = mix(vec3(g), vec3(0.35, 0.55, 0.9), 0.5) * 0.16;
  }
  vCol = vec4(c, 1.0);
}`;

export const POINTS_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in vec4 vCol;
in float vFlash;
uniform int uGhost;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  if (uGhost != 0) {
    outColor = vec4(vCol.rgb * (1.0 - r2 * 4.0), 1.0);
  } else {
    outColor = vec4(vCol.rgb, 1.0);
  }
}`;

// Eye-dome lighting: shade each pixel by how much nearer its neighbours are
// (in log depth). Gives point clouds solid form without normals.
export const EDL_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;
uniform sampler2D uColor;
uniform sampler2D uDepth;
uniform vec2 uTexel;
uniform float uStrength;
uniform float uRadius;
uniform float uLogF;
uniform vec3 uBg0;
uniform vec3 uBg1;
out vec4 outColor;

float ld(float d) { return 2.0 * d / uLogF; }

void main() {
  float d = texture(uDepth, vUv).r;
  vec2 q = vUv - 0.5;
  vec3 bg = mix(uBg0, uBg1, smoothstep(0.0, 0.75, length(q * vec2(1.0, 0.8))));
  vec3 c = texture(uColor, vUv).rgb;
  if (d >= 1.0) { outColor = vec4(bg + c, 1.0); return; }
  float L = ld(d);
  float sum = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.78539816;
    vec2 off = vec2(cos(a), sin(a)) * uRadius * uTexel;
    float dn = texture(uDepth, vUv + off).r;
    if (dn < 1.0) sum += max(0.0, L - ld(dn));
  }
  float shade = exp(-sum * uStrength);
  outColor = vec4(c * shade, 1.0);
}`;

export const LINES_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec3 aPos;
layout(location = 1) in float aT;
uniform vec3 uOffset;
uniform mat3 uView;
uniform vec2 uFocal;
uniform float uLogF;
uniform float uNearS;
out float vT;
void main() {
  vec3 v = uView * (aPos + uOffset);
  float w = max(-v.z, uNearS * 1e-3);
  gl_Position = vec4(v.x * uFocal.x, v.y * uFocal.y, (log2(1.0 + w / uNearS) * uLogF - 1.0) * w, w);
  vT = aT;
}`;

export const LINES_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in float vT;
uniform float uFade;
uniform vec3 uTint;
out vec4 outColor;
void main() {
  outColor = vec4(uTint * (0.15 + 0.85 * vT) * uFade, 1.0);
}`;
