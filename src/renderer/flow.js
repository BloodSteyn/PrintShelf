// Real-time 3D air flow on the GPU (WebGL2).
//
// An incompressible solver on a staggered grid: each cell stores the velocity
// through its left, bottom and back faces. One step is
//   advect (MacCormack) -> swirl boost + inlet -> pressure solve -> project.
// The model becomes a solid by "cut cells": every face knows how open it is
// (0..1), so curved surfaces do not turn into staircases.
//
// 3D grids live in 2D textures as a sheet of z-slices. Units: lengths are grid
// cells and the incoming wind is always 1; wind speed only changes how much
// time passes per frame. The last layer on each axis is a border, so the air
// fills [0, N-1] on each axis. Wind blows along +x.
import * as THREE from 'three';

/** Shared GLSL: addressing a 3D grid stored as a sheet of slices. */
export const GRID_GLSL = /* glsl */`
ivec2 gTexel(ivec3 c, ivec3 n, ivec2 t) { return ivec2((c.z % t.x) * n.x + c.x, (c.z / t.x) * n.y + c.y); }
ivec3 gCell(ivec2 p, ivec3 n, ivec2 t) { ivec2 k = p / n.xy; return ivec3(p - k * n.xy, k.y * t.x + k.x); }
// Trilinear read at a (clamped) index-space position. Work the position out in
// a variable first: with a function call inside the argument, ANGLE/D3D
// returned zeros.
vec4 gTri(sampler2D s, vec3 at_, ivec3 n, ivec2 t) {
  vec3 i = clamp(at_, vec3(0.0), vec3(n - 1));
  float z0 = min(floor(i.z), float(n.z - 2));
  int a = int(z0);
  vec2 size = vec2(n.xy * t);
  vec2 o0 = vec2(float((a % t.x) * n.x), float((a / t.x) * n.y));
  vec2 o1 = vec2(float(((a + 1) % t.x) * n.x), float(((a + 1) / t.x) * n.y));
  return mix(textureLod(s, (o0 + i.xy + 0.5) / size, 0.0), textureLod(s, (o1 + i.xy + 0.5) / size, 0.0), i.z - z0);
}
`;

/** Shared GLSL: velocity at any point, from the staggered components. */
export const VEL_GLSL = /* glsl */`
vec3 gVel(sampler2D v, vec3 p, ivec3 n, ivec2 t) {
  vec3 hi = vec3(n - 1);
  return vec3(
    gTri(v, clamp(p - vec3(0.0, 0.5, 0.5), vec3(0.0), hi - vec3(0.0, 1.0, 1.0)), n, t).x,
    gTri(v, clamp(p - vec3(0.5, 0.0, 0.5), vec3(0.0), hi - vec3(1.0, 0.0, 1.0)), n, t).y,
    gTri(v, clamp(p - vec3(0.5, 0.5, 0.0), vec3(0.0), hi - vec3(1.0, 1.0, 0.0)), n, t).z);
}
`;

const VERT = /* glsl */`
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const HEAD = /* glsl */`
precision highp float; precision highp int; precision highp sampler2D;
uniform ivec3 N; uniform ivec2 T;
out vec4 o;
${GRID_GLSL}
${VEL_GLSL}
vec4 at(sampler2D s, ivec3 c) { return texelFetch(s, gTexel(c, N, T), 0); }
#define CELL gCell(ivec2(gl_FragCoord.xy), N, T)
const ivec3 X = ivec3(1, 0, 0), Y = ivec3(0, 1, 0), Z = ivec3(0, 0, 1);
`;

// Where each velocity component sits inside its cell.
const ADVECT = /* glsl */`
uniform sampler2D V; uniform float dt;
const vec3 OFF[3] = vec3[3](vec3(0.0, 0.5, 0.5), vec3(0.5, 0.0, 0.5), vec3(0.5, 0.5, 0.0));
vec3 trace(vec3 p, float s) {
  vec3 mid = p + 0.5 * s * gVel(V, p, N, T);
  return p + s * gVel(V, mid, N, T);
}
vec3 idx(vec3 p, int k) {
  vec3 hi = vec3(N - 2); hi[k] += 1.0;
  return clamp(p - OFF[k], vec3(0.0), hi);
}
`;

const SHADERS = {
  // First-order advection of all three components.
  advect: `${ADVECT}
    void main() {
      ivec3 c = CELL; vec3 r;
      for (int k = 0; k < 3; k++) {
        vec3 from = idx(trace(vec3(c) + OFF[k], -dt), k);
        r[k] = gTri(V, from, N, T)[k];
      }
      o = vec4(r, 0.0);
    }`,
  // MacCormack correction. Where it overshoots the nearby values it falls back
  // to the plain result.
  correct: `${ADVECT}
    uniform sampler2D P1, S; uniform float sharp;
    void main() {
      ivec3 c = CELL;
      vec3 first = at(P1, c).xyz, now = at(V, c).xyz, open = at(S, c).xyz, r;
      for (int k = 0; k < 3; k++) {
        if (open[k] < 0.999) { r[k] = first[k]; continue; }
        vec3 p = vec3(c) + OFF[k];
        vec3 ahead = idx(trace(p, dt), k), from = idx(trace(p, -dt), k);
        float back = gTri(P1, ahead, N, T)[k];
        ivec3 b = ivec3(from);
        float lo = 1e9, hi = -1e9;
        for (int q = 0; q < 8; q++) {
          float s = at(V, min(b + ivec3(q & 1, (q >> 1) & 1, q >> 2), N - 1))[k];
          lo = min(lo, s); hi = max(hi, s);
        }
        float v = first[k] + sharp * 0.5 * (now[k] - back);
        r[k] = v < lo || v > hi ? first[k] : v;
      }
      o = vec4(r, 0.0);
    }`,
  curl: `
    uniform sampler2D V, S;
    void main() {
      ivec3 c = CELL; vec3 p = vec3(c) + 0.5;
      vec3 dx = gVel(V, p + vec3(1, 0, 0), N, T) - gVel(V, p - vec3(1, 0, 0), N, T);
      vec3 dy = gVel(V, p + vec3(0, 1, 0), N, T) - gVel(V, p - vec3(0, 1, 0), N, T);
      vec3 dz = gVel(V, p + vec3(0, 0, 1), N, T) - gVel(V, p - vec3(0, 0, 1), N, T);
      vec3 w = 0.5 * vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x);
      w *= 1.0 - at(S, c).a;
      o = vec4(w, length(w));
    }`,
  // Vorticity confinement: puts back the small swirls the grid smears out.
  swirl: `
    uniform sampler2D W, S; uniform float swirl;
    float m(ivec3 c) { return at(W, clamp(c, ivec3(0), N - 1)).a; }
    void main() {
      ivec3 c = CELL;
      vec3 g = vec3(m(c + X) - m(c - X), m(c + Y) - m(c - Y), m(c + Z) - m(c - Z));
      // Only air that is already spinning: clean air upstream must stay smooth.
      vec4 w = at(W, c);
      vec3 f = swirl * smoothstep(0.08, 0.3, w.a) * cross(g / (length(g) + 1e-3), w.xyz);
      float lim = length(f);
      if (lim > 0.25) f *= 0.25 / lim;
      o = vec4(at(S, c).a > 0.01 ? vec3(0.0) : f, 0.0);
    }`,
  forces: `
    uniform sampler2D V, F, S, W; uniform float dt, time, gust, eddy;
    vec3 diffuse(ivec3 c, vec3 v, vec3 open) {
      // Stand-in for the swirls too small for the grid (Smagorinsky-style, from
      // the local spin). Solid faces are skipped, so this adds no wall drag.
      vec3 sum = vec3(0.0);
      for (int k = 0; k < 6; k++) {
        ivec3 d = ivec3(0); d[k / 2] = (k & 1) * 2 - 1;
        ivec3 q = clamp(c + d, ivec3(0), N - 1);
        sum += (at(V, q).xyz - v) * step(vec3(0.02), at(S, q).xyz);
      }
      return sum * min(eddy * at(W, c).a, 0.15) * step(vec3(0.02), open);
    }
    void main() {
      ivec3 c = CELL; vec3 v = at(V, c).xyz, open = at(S, c).xyz;
      vec3 f = at(F, c).xyz;
      v += dt * diffuse(c, v, open);
      v += dt * 0.5 * vec3(f.x + at(F, max(c - X, ivec3(0))).x, f.y + at(F, max(c - Y, ivec3(0))).y, f.z + at(F, max(c - Z, ivec3(0))).z);
      if (c.x == 0) {
        float y = float(c.y), z = float(c.z);
        vec2 n = vec2(sin(y * 0.31 + time * 0.11) + sin(z * 0.23 - time * 0.17 + 1.7) + sin((y + z) * 0.17 + time * 0.07),
                      sin(z * 0.29 - time * 0.13 + 4.1) + sin(y * 0.21 + time * 0.19) + sin((y - z) * 0.19 - time * 0.05));
        v = vec3(1.0, n * gust / 3.0);
      }
      // Calm the last stretch so swirls leave without bouncing back.
      float out_ = smoothstep(0.93, 1.0, float(c.x) / float(N.x - 1));
      v = mix(v, vec3(1.0, 0.0, 0.0), out_ * 0.12);
      if (c.x > N.x - 4) v.x = max(v.x, 0.0);
      v = clamp(v, vec3(-4.0), vec3(4.0));
      o = vec4(v * step(vec3(0.02), open), 0.0);
    }`,
  // Divided by dt, so the pressure kept from the last step stays valid when the
  // frame time changes.
  divergence: `
    uniform sampler2D V, S; uniform float dt;
    void main() {
      ivec3 c = CELL;
      if (any(equal(c, N - 1))) { o = vec4(0.0); return; }
      vec3 a = at(V, c).xyz * at(S, c).xyz;
      float r = at(V, c + X).x * at(S, c + X).x + at(V, c + Y).y * at(S, c + Y).y + at(V, c + Z).z * at(S, c + Z).z;
      o = vec4((r - a.x - a.y - a.z) / dt, 0.0, 0.0, 1.0);
    }`,
  // One Jacobi sweep with Chebyshev acceleration (PP = the iterate before P).
  pressure: `
    uniform sampler2D P, PP, D, S; uniform float omega;
    void main() {
      ivec3 c = CELL;
      if (any(equal(c, N - 1))) { o = vec4(0.0); return; }
      vec3 a = at(S, c).xyz;
      vec3 b = vec3(at(S, c + X).x, at(S, c + Y).y, at(S, c + Z).z);
      if (c.x == 0) a.x = 0.0;
      float sum = a.x + a.y + a.z + b.x + b.y + b.z;
      if (sum < 0.01) { o = vec4(0.0); return; }
      float r = -at(D, c).x;
      if (a.x > 0.0) r += a.x * at(P, c - X).x;
      if (a.y > 0.0) r += a.y * at(P, c - Y).x;
      if (a.z > 0.0) r += a.z * at(P, c - Z).x;
      r += b.x * at(P, c + X).x + b.y * at(P, c + Y).x + b.z * at(P, c + Z).x;
      float prev = at(PP, c).x;
      o = vec4(prev + omega * (r / sum - prev), 0.0, 0.0, 1.0);
    }`,
  project: `
    uniform sampler2D V, P, S; uniform float dt;
    void main() {
      ivec3 c = CELL; vec3 v = at(V, c).xyz, open = at(S, c).xyz;
      float p = at(P, c).x;
      if (c.x > 0) v.x -= dt * (p - at(P, c - X).x);
      if (c.y > 0) v.y -= dt * (p - at(P, c - Y).x);
      if (c.z > 0) v.z -= dt * (p - at(P, c - Z).x);
      o = vec4(v * step(vec3(0.02), open), 0.0);
    }`,
  start: `
    uniform sampler2D S;
    void main() {
      vec3 open = at(S, CELL).xyz;
      o = vec4(vec3(1.0, 0.0, 0.0) * step(vec3(0.02), open), 0.0);
    }`,
  fill: 'uniform vec4 value; void main() { o = value; }',
  // Grow the silhouette by one texel so very thin parts are not missed.
  dilate: `
    uniform sampler2D M;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy), hi = textureSize(M, 0) - 1;
      vec2 m = vec2(-1e4);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) m = max(m, texelFetch(M, clamp(p + ivec2(x, y), ivec2(0), hi), 0).xy);
      o = vec4(m, 0.0, 1.0);
    }`,
  // A point is solid when it lies between the first and last surface along all
  // three axes. Copes with messy, non-watertight meshes and keeps openings
  // that can be seen straight on.
  solid: `
    uniform sampler2D MX, MY, MZ;
    bool span(sampler2D m, vec2 q, float a) {
      vec2 r = texelFetch(m, clamp(ivec2(q * 2.0), ivec2(0), textureSize(m, 0) - 1), 0).xy;
      return a > -r.x - 0.5 && a < r.y + 0.5;
    }
    float inside(vec3 g) { return span(MX, g.yz, g.x) && span(MY, g.xz, g.y) && span(MZ, g.xy, g.z) ? 1.0 : 0.0; }
    void main() {
      ivec3 c = CELL; vec3 b = vec3(c), f = vec3(0.0); float s = 0.0;
      for (int j = 0; j < 3; j++) for (int i = 0; i < 3; i++) {
        vec2 q = (vec2(i, j) + 0.5) / 3.0;
        f += vec3(inside(b + vec3(0.0, q)), inside(b + vec3(q.x, 0.0, q.y)), inside(b + vec3(q, 0.0)));
        for (int k = 0; k < 2; k++) s += inside(b + vec3(q, (float(k) + 0.5) / 2.0));
      }
      vec3 open = 1.0 - f / 9.0;
      open *= step(vec3(0.15), open);
      if (c.y == 0 || c.y == N.y - 1) open.y = 0.0;
      if (c.z == 0 || c.z == N.z - 1) open.z = 0.0;
      if (c.y == N.y - 1 || c.z == N.z - 1) open = vec3(0.0);
      o = vec4(open, s / 18.0);
    }`,
  // Dye (smoke) runs on its own, finer grid ND.
  dyeAdvect: `
    uniform sampler2D V, Q; uniform ivec3 ND; uniform ivec2 TD; uniform float dt, scale;
    vec3 trace(vec3 p, float s) { return p + s * gVel(V, p + 0.5 * s * gVel(V, p, N, T), N, T); }
    void main() {
      ivec3 c = gCell(ivec2(gl_FragCoord.xy), ND, TD);
      vec3 from = trace((vec3(c) + 0.5) / scale, -dt) * scale - 0.5;
      o = gTri(Q, from, ND, TD);
    }`,
  dyeCorrect: `
    uniform sampler2D V, Q, Q1, S; uniform ivec3 ND; uniform ivec2 TD; uniform float dt, scale, fade, time;
    uniform vec3 nozzle; uniform vec2 gap, count, turn; uniform float radius, rainbow, puff;
    vec3 trace(vec3 p, float s) { return p + s * gVel(V, p + 0.5 * s * gVel(V, p, N, T), N, T); }
    vec3 hue(float h) { return clamp(abs(fract(h + vec3(0.0, 2.0, 1.0) / 3.0) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }
    void main() {
      ivec2 px = ivec2(gl_FragCoord.xy);
      ivec3 c = gCell(px, ND, TD);
      vec3 p = (vec3(c) + 0.5) / scale;
      vec4 first = texelFetch(Q1, px, 0), now = texelFetch(Q, px, 0);
      vec3 ahead = trace(p, dt) * scale - 0.5, from = trace(p, -dt) * scale - 0.5;
      vec4 back = gTri(Q1, ahead, ND, TD);
      ivec3 b = ivec3(clamp(from, vec3(0.0), vec3(ND - 2)));
      vec4 lo = vec4(1e9), hi = vec4(-1e9);
      for (int q = 0; q < 8; q++) {
        vec4 s = texelFetch(Q, gTexel(b + ivec3(q & 1, (q >> 1) & 1, q >> 2), ND, TD), 0);
        lo = min(lo, s); hi = max(hi, s);
      }
      vec4 d = clamp(first + 0.5 * (now - back), lo, hi) * fade;
      d *= 1.0 - smoothstep(0.6, 1.0, gTri(S, p - 0.5, N, T).a);
      vec2 rel = p.yz - nozzle.yz;
      rel = vec2(turn.x * rel.x - turn.y * rel.y, turn.y * rel.x + turn.x * rel.y);
      vec2 id = clamp(floor(rel / gap + 0.5), vec2(0.0), count - 1.0);
      float r = length(rel - id * gap);
      float src = (1.0 - smoothstep(radius * 0.45, radius, r)) * (1.0 - smoothstep(1.0, 2.0, abs(p.x - nozzle.x)));
      src *= 1.0 - puff * (0.5 + 0.5 * sin(time * 0.21 + id.x * 2.4 + id.y * 1.3));
      vec3 tint = mix(vec3(1.0), 0.15 + 0.85 * hue(0.02 + 0.83 * id.x / max(count.x - 1.0, 1.0)), rainbow);
      o = mix(d, vec4(tint, 1.0), src);
    }`,
  // Streak lines: point k of a line was released k ticks ago, exactly like a
  // thread of smoke leaving a nozzle. w = how much swirl it has met (-1 = none).
  streak: `
    uniform sampler2D V, W, S, A, SEED; uniform float dt; uniform int shift;
    void main() {
      ivec2 px = ivec2(gl_FragCoord.xy);
      vec4 seed = texelFetch(SEED, ivec2(0, px.y), 0);
      if (px.x == 0) { o = vec4(seed.xyz, 0.0); return; }
      vec4 q = texelFetch(A, ivec2(px.x - shift, px.y), 0);
      if (q.w < 0.0) { o = vec4(seed.xyz, -1.0); return; }
      vec3 p = q.xyz;
      p += dt * gVel(V, p + 0.5 * dt * gVel(V, p, N, T), N, T);
      vec3 i = p - 0.5;
      float s = gTri(S, i, N, T).a;
      if (s > 0.25) {
        vec3 g = vec3(gTri(S, i + vec3(1, 0, 0), N, T).a - gTri(S, i - vec3(1, 0, 0), N, T).a,
                      gTri(S, i + vec3(0, 1, 0), N, T).a - gTri(S, i - vec3(0, 1, 0), N, T).a,
                      gTri(S, i + vec3(0, 0, 1), N, T).a - gTri(S, i - vec3(0, 0, 1), N, T).a);
        p -= g / (length(g) + 1e-3) * (s - 0.25) * 0.6;
      }
      float w = q.w + dt * gTri(W, p - 0.5, N, T).a;
      p = max(p, vec3(0.05));
      p.yz = min(p.yz, vec2(N.yz) - 1.05);
      if (p.x > float(N.x) - 1.5) { o = vec4(p, -1.0); return; }
      o = vec4(p, w);
    }`,
};

const VOXEL_VERT = /* glsl */`
uniform vec3 gMin, gN; uniform float gH; uniform int axis;
out float vA;
void main() {
  vec3 g = ((modelMatrix * vec4(position, 1.0)).xyz - gMin) / gH;
  vec2 q = axis == 0 ? g.yz / gN.yz : axis == 1 ? g.xz / gN.xz : g.xy / gN.xy;
  vA = g[axis];
  gl_Position = vec4(q * 2.0 - 1.0, 0.0, 1.0);
}`;

function sheet(n) {
  const cols = Math.max(1, Math.min(n.z, Math.round(Math.sqrt((n.z * n.y) / n.x))));
  return new THREE.Vector2(cols, Math.ceil(n.z / cols));
}

export function flowSupported(renderer) {
  const gl = renderer.getContext();
  return !!(gl.getExtension('EXT_color_buffer_float') && gl.getExtension('OES_texture_float_linear') && gl.getExtension('EXT_float_blend'));
}

export class Flow {
  /** @param {{n: THREE.Vector3, min: THREE.Vector3, h: number, iterations: number, dyeCells: number, points: number, maxLines: number}} opt */
  constructor(renderer, opt) {
    this.r = renderer;
    this.n = opt.n; this.min = opt.min; this.h = opt.h;
    this.t = sheet(this.n);
    this.iterations = opt.iterations;
    this.points = opt.points; this.maxLines = opt.maxLines;
    const cells = this.n.x * this.n.y * this.n.z;
    this.scale = Math.min(2, Math.cbrt(opt.dyeCells / cells));
    this.nd = new THREE.Vector3(...['x', 'y', 'z'].map((a) => Math.ceil((this.n[a] - 1) * this.scale)));
    this.td = sheet(this.nd);
    this.targets = []; this.mats = {};
    this.time = 0; this.ticks = 0; this.travel = 0; this.dt = 1;

    const W = this.n.x * this.t.x, H = this.n.y * this.t.y;
    const max = renderer.capabilities.maxTextureSize;
    if (Math.max(W, H, this.nd.x * this.td.x, this.nd.y * this.td.y) > max) throw new Error('This graphics card cannot hold a grid that size. Try a lower quality.');
    const four = (w = W, hh = H, type = THREE.FloatType, filter = THREE.LinearFilter) => this.#target(w, hh, type, THREE.RGBAFormat, filter);
    const one = () => this.#target(W, H, THREE.FloatType, THREE.RedFormat, THREE.NearestFilter);
    this.V = four(); this.V1 = four(); this.V2 = four();
    this.W = four(); this.F = four();
    this.S = four();
    this.D = one(); this.P = [one(), one(), one()];
    const dw = this.nd.x * this.td.x, dh = this.nd.y * this.td.y;
    this.Q = four(dw, dh, THREE.HalfFloatType); this.Q1 = four(dw, dh, THREE.HalfFloatType); this.Q2 = four(dw, dh, THREE.HalfFloatType);
    this.A = four(this.points, this.maxLines, THREE.FloatType, THREE.NearestFilter);
    this.A2 = four(this.points, this.maxLines, THREE.FloatType, THREE.NearestFilter);
    this.maps = [['y', 'z'], ['x', 'z'], ['x', 'y']].map(([a, b]) => [0, 1].map(() => four(this.n[a] * 2, this.n[b] * 2, THREE.FloatType, THREE.NearestFilter)));

    this.seedData = new Float32Array(this.maxLines * 4);
    this.seeds = new THREE.DataTexture(this.seedData, 1, this.maxLines, THREE.RGBAFormat, THREE.FloatType);
    this.seeds.needsUpdate = true;

    // turn = cos and sin of how far the grid of nozzles is turned around the wind
    this.dye = { nozzle: new THREE.Vector3(), turn: new THREE.Vector2(1, 0), gap: new THREE.Vector2(1, 1), count: new THREE.Vector2(1, 1), radius: 1, rainbow: 0, puff: 0, fade: 0.998 };

    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(tri, null);
    this.quad.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.quad);
    this.cam = new THREE.Camera();
    this.voxCam = new THREE.OrthographicCamera(-1e7, 1e7, 1e7, -1e7, -1e7, 1e7);
    this.voxMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VOXEL_VERT,
      fragmentShader: 'in float vA; out vec4 o; void main() { o = vec4(-vA, vA, 0.0, 1.0); }',
      uniforms: { gMin: { value: this.min }, gN: { value: this.n }, gH: { value: this.h }, axis: { value: 0 } },
      side: THREE.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false,
      blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
  }

  #target(w, hh, type, format, filter) {
    const rt = new THREE.WebGLRenderTarget(w, hh, { type, format, minFilter: filter, magFilter: filter, depthBuffer: false, generateMipmaps: false });
    this.targets.push(rt);
    return rt;
  }

  #run(name, target, values = {}) {
    let m = this.mats[name];
    if (!m) {
      const uniforms = { N: { value: this.n }, T: { value: this.t } };
      for (const k of Object.keys(values)) uniforms[k] = { value: null };
      m = this.mats[name] = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: HEAD + SHADERS[name], uniforms,
        depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
      });
    }
    for (const [k, v] of Object.entries(values)) m.uniforms[k].value = v && v.isWebGLRenderTarget ? v.texture : v;
    this.quad.material = m;
    this.r.setRenderTarget(target);
    this.r.render(this.scene, this.cam);
  }

  /** Runs fn with renderer state that suits off-screen passes, then restores it. */
  #offscreen(fn) {
    const target = this.r.getRenderTarget(), auto = this.r.autoClear;
    this.r.autoClear = false;
    try { fn(); } finally { this.r.setRenderTarget(target); this.r.autoClear = auto; }
  }

  /** Turns the model (as currently placed) into the solid the air flows around. */
  voxelise(root) {
    this.#offscreen(() => {
      const gl = this.r.getContext();
      const scene = new THREE.Scene();
      const parent = root.parent;
      scene.overrideMaterial = this.voxMat;
      scene.add(root);
      try {
        for (let axis = 0; axis < 3; axis++) {
          this.voxMat.uniforms.axis.value = axis;
          this.r.setRenderTarget(this.maps[axis][0]);
          gl.clearBufferfv(gl.COLOR, 0, [-1e4, -1e4, 0, 1]);
          this.r.render(scene, this.voxCam);
          this.#run('dilate', this.maps[axis][1], { M: this.maps[axis][0] });
        }
      } finally { if (parent) parent.add(root); else scene.remove(root); }
      this.#run('solid', this.S, { MX: this.maps[0][1], MY: this.maps[1][1], MZ: this.maps[2][1] });
    });
  }

  /** Back to clean, uniform wind with no smoke. */
  reset() {
    this.time = 0; this.ticks = 0; this.travel = 0; this.dt = 1;
    this.#offscreen(() => {
      const zero = new THREE.Vector4(0, 0, 0, 0);
      this.#run('start', this.V, { S: this.S });
      for (const p of this.P) this.#run('fill', p, { value: zero });
      this.#run('fill', this.W, { value: zero });
      this.#project(260, 0.9995);
      for (const p of this.P) this.#run('fill', p, { value: zero });
    });
    this.clearSmoke();
    this.clearLines();
  }

  clearSmoke() { this.#offscreen(() => this.#run('fill', this.Q, { value: new THREE.Vector4(0, 0, 0, 0) })); }
  clearLines() { this.#offscreen(() => this.#run('fill', this.A, { value: new THREE.Vector4(0, 0, 0, -1) })); }

  #project(iterations, rho) {
    this.#run('divergence', this.D, { V: this.V, S: this.S, dt: this.dt });
    let [cur, prev, next] = this.P;
    let omega = 1;
    for (let i = 0; i < iterations; i++) {
      omega = i === 0 ? 1 : i === 1 ? 1 / (1 - (rho * rho) / 2) : 1 / (1 - (rho * rho * omega) / 4);
      this.#run('pressure', next, { P: cur, PP: i ? prev : cur, D: this.D, S: this.S, omega });
      [cur, prev, next] = [next, cur, prev];
    }
    this.P = [cur, prev, next];
    this.#run('project', this.V1, { V: this.V, P: cur, S: this.S, dt: this.dt });
    [this.V, this.V1] = [this.V1, this.V];
  }

  /** Advance by dt: the number of cells the free wind travels (keep it under ~1.3). */
  step(dt, { swirl = 0.05, gust = 0.02, sharp = 0.85, eddy = 0.08, smoke = true, lines = true } = {}) {
    this.dt = dt;
    this.time += dt;
    this.#offscreen(() => {
      this.#run('advect', this.V1, { V: this.V, dt });
      this.#run('correct', this.V2, { V: this.V, P1: this.V1, S: this.S, dt, sharp });
      this.#run('curl', this.W, { V: this.V2, S: this.S });
      this.#run('swirl', this.F, { W: this.W, S: this.S, swirl });
      this.#run('forces', this.V, { V: this.V2, F: this.F, S: this.S, W: this.W, dt, time: this.time, gust, eddy });
      this.#project(this.iterations, 0.996);

      if (smoke) {
        const grid = { ND: this.nd, TD: this.td, dt, scale: this.scale };
        const { fade, ...dye } = this.dye;
        this.#run('dyeAdvect', this.Q1, { V: this.V, Q: this.Q, ...grid });
        this.#run('dyeCorrect', this.Q2, { V: this.V, Q: this.Q, Q1: this.Q1, S: this.S, ...grid, time: this.time, fade: Math.pow(fade, dt), ...dye });
        [this.Q, this.Q2] = [this.Q2, this.Q];
      }
      if (lines) {
        this.travel += dt;
        const shift = this.travel >= 1 ? 1 : 0;
        if (shift) { this.travel -= 1; this.ticks++; }
        this.#run('streak', this.A2, { V: this.V, W: this.W, S: this.S, A: this.A, SEED: this.seeds, dt, shift });
        [this.A, this.A2] = [this.A2, this.A];
      }
    });
  }

  /** Numbers for checking the solver: slow (reads textures back), never called while running. */
  measure() {
    const W = this.n.x * this.t.x, H = this.n.y * this.t.y;
    const read = (rt, channels) => { const b = new Float32Array(W * H * channels); this.r.readRenderTargetPixels(rt, 0, 0, W, H, b); return b; };
    const v = read(this.V, 4), s = read(this.S, 4);
    const { x: nx, y: ny, z: nz } = this.n;
    const at = (b, x, y, z, k) => b[(((Math.floor(z / this.t.x) * ny + y) * W) + (z % this.t.x) * nx + x) * 4 + k];
    let sq = 0, worst = 0, count = 0, solid = 0, fast = 0, back = 0, bad = 0;
    const flux = new Float64Array(nx);
    for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
      const u = at(v, x, y, z, 0);
      if (!Number.isFinite(u)) bad++;
      flux[x] += u * at(s, x, y, z, 0);
      solid += at(s, x, y, z, 3);
      fast = Math.max(fast, u); back = Math.min(back, u);
      const f = (X, Y, Z, k) => at(v, X, Y, Z, k) * at(s, X, Y, Z, k);
      const d = f(x + 1, y, z, 0) - f(x, y, z, 0) + f(x, y + 1, z, 1) - f(x, y, z, 1) + f(x, y, z + 1, 2) - f(x, y, z, 2);
      sq += d * d; worst = Math.max(worst, Math.abs(d)); count++;
    }
    const inlet = flux[0];
    return {
      grid: [nx, ny, nz], solidCells: Math.round(solid), rmsDivergence: Math.sqrt(sq / count), worstDivergence: worst,
      fluxSpread: (Math.max(...flux.slice(0, nx - 1)) - Math.min(...flux.slice(0, nx - 1))) / inlet, fastest: fast, mostReversed: back, notFinite: bad,
    };
  }

  dispose() {
    for (const t of this.targets) t.dispose();
    for (const m of Object.values(this.mats)) m.dispose();
    this.voxMat.dispose();
    this.seeds.dispose();
    this.quad.geometry.dispose();
  }
}
