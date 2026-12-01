// Wind tunnel for the 3D viewer: drives the air-flow solver (flow.js) and draws
// it in several styles. A toy: the flow is really simulated around the model,
// but at toy resolution, so do not design anything with it.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Flow, GRID_GLSL, VEL_GLSL, flowSupported } from './flow.js';
import { h, icon } from './ui.js';

export { flowSupported };

const STYLES = {
  laser: { label: 'Laser', title: 'Smoke threads lit by a green laser sheet', id: 0, bg: 0x010503, light: 0.16, bloom: 0.3, smoke: true, lines: true, width: 2.2, glow: true },
  smoke: { label: 'Smoke', title: 'White smoke from a row of nozzles', id: 1, bg: 0x0b0e12, light: 0.85, bloom: 0, smoke: true, volume: true, stretch: true },
  cfd: { label: 'CFD', title: 'Streams coloured by speed, model coloured by pressure', id: 2, bg: 0x04060a, light: 0.8, bloom: 0, lines: true, width: 2.6 },
  neon: { label: 'Neon', title: 'Glowing streams that turn orange where the air swirls', id: 3, bg: 0x02050c, light: 0.5, bloom: 0.3, lines: true, width: 1.5, glow: true, stretch: true },
  ink: { label: 'Ink', title: 'Rainbow dye that mixes in the wake', id: 4, bg: 0x07080c, light: 0.75, bloom: 0, smoke: true, volume: true },
};
const QUALITY = {
  low: { cells: 3.5e5, dye: 1.2e6, iterations: 20, rays: 72, res: 0.5 },
  medium: { cells: 1e6, dye: 3.5e6, iterations: 28, rays: 110, res: 0.75 },
  high: { cells: 2.2e6, dye: 8e6, iterations: 36, rays: 160, res: 1 },
};
const MAX_LINES = 900;
const DEFAULTS = { style: 'laser', quality: 'medium', speed: 120, swirl: 40, lines: 50, floor: true, rotate: 0, tall: 0, wide: 0 };
const LIMITS = { rotate: [-90, 90], tall: [-90, 100], wide: [0, 100] };
const MAX_SHEETS = 15;

const COLOR_GLSL = /* glsl */`
vec3 turbo(float x) {
  x = clamp(x, 0.0, 1.0);
  vec4 v4 = vec4(1.0, x, x * x, x * x * x);
  vec2 v2 = v4.zw * v4.z;
  vec3 c = vec3(
    dot(v4, vec4(0.13572138, 4.61539260, -42.66032258, 132.13108234)) + dot(v2, vec2(-152.94239396, 59.28637943)),
    dot(v4, vec4(0.09140261, 2.19418839, 4.84296658, -14.18503333)) + dot(v2, vec2(4.27729857, 2.82956604)),
    dot(v4, vec4(0.10667330, 12.64194608, -60.58204836, 110.36276771)) + dot(v2, vec2(-89.90310912, 27.34824973)));
  return pow(clamp(c, 0.0, 1.0), vec3(2.2));
}
`;

// ---------------------------------------------------------------- shaders
const LINE_VERT = /* glsl */`
uniform sampler2D A, V, W;
uniform ivec3 N; uniform ivec2 T;
uniform vec3 gMin; uniform vec3 sheetN; uniform float gH, width, sheetD; uniform vec2 view; uniform int points, ticks, style;
out float vSide, vAlpha, vSpeed, vSwirl, vPulse;
${GRID_GLSL}
${VEL_GLSL}
void main() {
  int k = int(position.x);
  vec4 a = texelFetch(A, ivec2(k, gl_InstanceID), 0);
  vec4 b = texelFetch(A, ivec2(max(k - 1, 0), gl_InstanceID), 0);
  vec4 c = texelFetch(A, ivec2(min(k + 1, points - 1), gl_InstanceID), 0);
  mat4 pv = projectionMatrix * viewMatrix;
  vec4 pa = pv * vec4(gMin + a.xyz * gH, 1.0);
  vec4 pb = pv * vec4(gMin + b.xyz * gH, 1.0);
  vec4 pc = pv * vec4(gMin + (c.w < 0.0 ? a.xyz : c.xyz) * gH, 1.0);
  bool dead = a.w < 0.0 || b.w < 0.0 || min(pa.w, min(pb.w, pc.w)) < 1e-4;
  if (dead) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vAlpha = 0.0; vSide = 0.0; vSpeed = 0.0; vSwirl = 0.0; vPulse = 0.0; return; }
  vec2 dir = (pc.xy / pc.w - pb.xy / pb.w) * view;
  dir = length(dir) > 1e-5 ? normalize(dir) : vec2(1.0, 0.0);
  // Threads thin out as they are stretched and blur as they meet swirls.
  float seg = max(distance(a.xyz, b.xyz), c.w < 0.0 ? 0.0 : distance(a.xyz, c.xyz));
  float spread = 1.0 - exp(-a.w * 0.12);
  float wide = width * (1.0 + (style == 0 ? 1.8 : 0.6) * spread);
  pa.xy += vec2(-dir.y, dir.x) * position.y * wide / view * pa.w;
  gl_Position = pa;
  vSide = position.y;
  vAlpha = (1.0 - smoothstep(1.8, 4.0, seg)) * mix(1.0, style == 2 ? 0.8 : style == 0 ? 0.18 : 0.4, spread);
  vAlpha *= smoothstep(0.0, 4.0, float(points - 1 - k)) * (1.0 - smoothstep(float(N.x) * 0.9, float(N.x) - 2.0, a.x));
  if (style == 0) { float d = (dot(a.xyz, sheetN) - sheetD) / 2.2; vAlpha *= exp(-d * d); }
  vSpeed = length(gVel(V, a.xyz, N, T));
  vSwirl = gTri(W, a.xyz - 0.5, N, T).a;
  float born = float(ticks - k) / 70.0 + fract(sin(float(gl_InstanceID) * 12.9898) * 43758.5453);
  float f = fract(born);
  vPulse = smoothstep(0.0, 0.06, f) * (1.0 - smoothstep(0.06, 0.075, f));
}`;

const LINE_FRAG = /* glsl */`
uniform int style; uniform float gain;
in float vSide, vAlpha, vSpeed, vSwirl, vPulse;
out vec4 o;
${COLOR_GLSL}
void main() {
  float s2 = vSide * vSide;
  if (vAlpha < 0.01) discard;
  if (style == 0) {
    float core = exp(-s2 * 9.0), halo = exp(-s2 * 2.5) * (1.0 - s2);
    o = vec4((vec3(0.02, 1.0, 0.25) * halo * 0.5 + vec3(0.25, 1.0, 0.55) * core) * 1.1 * vAlpha * gain, 1.0);
  } else if (style == 2) {
    float edge = 1.0 - smoothstep(0.75, 1.0, abs(vSide));
    if (edge * vAlpha < 0.35) discard;
    o = vec4(turbo((vSpeed - 0.15) * 0.65) * (0.35 + 0.75 * sqrt(max(1.0 - s2, 0.0))), 1.0);
  } else {
    float heat = smoothstep(0.12, 0.55, vSwirl);
    vec3 cool = mix(vec3(0.03, 0.14, 0.85), vec3(0.1, 0.75, 1.0), smoothstep(0.5, 1.35, vSpeed));
    vec3 col = mix(cool, vec3(1.0, 0.32, 0.04), heat) * (0.55 + 0.5 * heat) + vec3(0.8, 0.95, 1.0) * vPulse * 1.6;
    o = vec4(col * 0.95 * exp(-s2 * 4.0) * (1.0 - s2) * vAlpha * gain, 1.0);
  }
}`;

const SHEET_VERT = /* glsl */`
out vec3 vG;
uniform vec3 gMin; uniform float gH;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vG = (w.xyz - gMin) / gH;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
// The laser sheet: a lit slice through the smoke.
const SHEET_FRAG = /* glsl */`
in vec3 vG; out vec4 o;
uniform sampler2D Q; uniform ivec3 N, ND; uniform ivec2 TD; uniform float scale; uniform vec3 sheetN;
${GRID_GLSL}
void main() {
  float d = 0.0;
  for (int i = -1; i <= 1; i++) d += gTri(Q, (vG + sheetN * float(i)) * scale - 0.5, ND, TD).a / 3.0;
  vec3 e = min(vG, vec3(N - 1) - vG);
  // Fade by the distance to each wall measured along the sheet.
  float edge = smoothstep(0.0, 8.0, min(e.x, min(e.y / max(abs(sheetN.z), 1e-3), e.z / max(abs(sheetN.y), 1e-3))));
  o = vec4((vec3(0.02, 0.85, 0.25) * d * 0.55 + vec3(0.0, 0.006, 0.002)) * edge, 1.0);
}`;

const SMOKE_VERT = /* glsl */`
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const SMOKE_FRAG = /* glsl */`
in vec2 vUv; out vec4 o;
uniform sampler2D tDepth, Q;
uniform mat4 invPV; uniform vec3 eye, gMin; uniform float gH, scale, density; uniform ivec3 N, ND; uniform ivec2 TD; uniform int rays, style;
${GRID_GLSL}
vec4 dye(vec3 p) { return gTri(Q, p * scale - 0.5, ND, TD); }
void main() {
  vec4 w = invPV * vec4(vec3(vUv, textureLod(tDepth, vUv, 0.0).r) * 2.0 - 1.0, 1.0);
  vec3 ro = (eye - gMin) / gH, rd = (w.xyz / w.w - gMin) / gH - ro;
  float far = length(rd);
  rd /= far;
  rd += vec3(equal(rd, vec3(0.0))) * 1e-6;
  vec3 a = -ro / rd, b = (vec3(N - 1) - ro) / rd;
  vec3 lo = min(a, b), hi = max(a, b);
  float t0 = max(max(lo.x, max(lo.y, lo.z)), 0.0), t1 = min(min(hi.x, min(hi.y, hi.z)), far);
  o = vec4(0.0);
  if (t1 <= t0) return;
  float ds = max((t1 - t0) / float(rays), 0.35);
  float t = t0 + ds * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  vec3 L = normalize(vec3(-0.35, 1.0, 0.45));
  vec3 col = vec3(0.0); float through = 1.0;
  for (int i = 0; i < rays; i++) {
    if (t > t1 || through < 0.01) break;
    vec3 p = ro + rd * t;
    vec4 d = dye(p);
    if (d.a > 0.004) {
      float shade = dye(p + L * 1.5).a * 1.5 + dye(p + L * 4.0).a * 2.5 + dye(p + L * 8.0).a * 4.0;
      float lit = exp(-shade * density * 0.75);
      float take = 1.0 - exp(-d.a * density * ds);
      vec3 base = style == 4 ? d.rgb / max(d.a, 1e-3) : vec3(0.93, 0.96, 1.0);
      vec3 light = style == 4 ? vec3(0.45 + 0.95 * lit) : mix(vec3(0.13, 0.16, 0.2), vec3(1.15), lit);
      col += through * take * base * light;
      through *= 1.0 - take;
    }
    t += ds;
  }
  o = vec4(col, 1.0 - through);
}`;

/** Ray-marches the smoke at reduced size and lays it over the scene. */
class SmokePass extends Pass {
  constructor(uniforms) {
    super();
    this.res = 0.75;
    this.rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
    const base = { glslVersion: THREE.GLSL3, vertexShader: SMOKE_VERT, depthTest: false, depthWrite: false, toneMapped: false };
    this.march = new FullScreenQuad(new THREE.ShaderMaterial({ ...base, uniforms, fragmentShader: SMOKE_FRAG, blending: THREE.NoBlending }));
    this.mix = new FullScreenQuad(new THREE.ShaderMaterial({
      ...base, blending: THREE.NoBlending, uniforms: { scene: { value: null }, smoke: { value: this.rt.texture } },
      fragmentShader: 'in vec2 vUv; out vec4 o; uniform sampler2D scene, smoke; void main() { vec4 s = texture(smoke, vUv); o = vec4(texture(scene, vUv).rgb * (1.0 - s.a) + s.rgb, 1.0); }',
    }));
  }
  setSize(w, hh) { this.full = [w, hh]; this.rt.setSize(Math.max(1, Math.round(w * this.res)), Math.max(1, Math.round(hh * this.res))); }
  setRes(res) { this.res = res; if (this.full) this.setSize(...this.full); }
  render(renderer, writeBuffer, readBuffer) {
    this.march.material.uniforms.tDepth.value = readBuffer.depthTexture;
    renderer.setRenderTarget(this.rt);
    this.march.render(renderer);
    this.mix.material.uniforms.scene.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.mix.render(renderer);
  }
  dispose() {
    this.rt.dispose();
    for (const q of [this.march, this.mix]) { q.material.dispose(); q.dispose(); }
  }
}

// Added to the model's own material: laser stripe, pressure colours, glow.
const SURFACE_HEAD = /* glsl */`
varying vec3 vTunnel;
uniform highp sampler2D wtP, wtS;
uniform ivec3 wtN; uniform ivec2 wtT;
uniform vec3 wtMin, wtSheetN; uniform float wtH, wtSheet; uniform int wtStyle;
${GRID_GLSL}
${COLOR_GLSL}
// Pressure near the surface, using only cells that hold air.
vec2 wtAir(vec3 p) {
  vec3 i = clamp(p - 0.5, vec3(0.0), vec3(wtN) - 2.001);
  ivec3 c = ivec3(i); vec3 f = i - vec3(c);
  vec2 r = vec2(0.0);
  for (int q = 0; q < 8; q++) {
    ivec3 k = ivec3(q & 1, (q >> 1) & 1, q >> 2);
    ivec2 px = gTexel(c + k, wtN, wtT);
    vec3 m = mix(1.0 - f, f, vec3(k));
    float w = m.x * m.y * m.z * step(texelFetch(wtS, px, 0).a, 0.6);
    r += vec2(texelFetch(wtP, px, 0).x, 1.0) * w;
  }
  return r;
}
`;
const SURFACE_BODY = /* glsl */`
{
  vec3 wtG = (vTunnel - wtMin) / wtH;
  vec3 wtNrm = normalize(cross(dFdx(vTunnel), dFdy(vTunnel)));
  if (dot(wtNrm, cameraPosition - vTunnel) < 0.0) wtNrm = -wtNrm;
  if (wtStyle == 0) {
    float d = (dot(wtG, wtSheetN) - wtSheet) / 0.55;
    outgoingLight *= vec3(0.35, 1.0, 0.5);
    // Lit from above; a sheet lying flat is lit from both sides instead.
    float along = dot(wtNrm, vec3(0.0, wtSheetN.z, -wtSheetN.y));
    float face = 0.25 + 0.75 * max(max(mix(along, abs(along), abs(wtSheetN.y)), -wtNrm.x), 0.0);
    outgoingLight += (vec3(0.1, 1.0, 0.35) * exp(-d * d) * 2.2 + vec3(0.0, 0.10, 0.03) * exp(-abs(d) * 0.06)) * face;
  } else if (wtStyle == 2 || wtStyle == 3) {
    vec2 s = wtAir(wtG + wtNrm * 1.5) + wtAir(wtG + wtNrm * 2.5) * 0.5;
    float cp = s.y > 0.05 ? 2.0 * s.x / s.y : 0.0;
    float shade = 0.45 + 0.55 * clamp(dot(normalize(cameraPosition - vTunnel), wtNrm), 0.0, 1.0);
    if (wtStyle == 2) outgoingLight = turbo(0.5 + 0.42 * clamp(cp / (cp > 0.0 ? 1.0 : 1.6), -1.0, 1.0)) * shade * 0.95 + outgoingLight * 0.06;
    else outgoingLight = vec3(dot(outgoingLight, vec3(0.333))) * vec3(0.16, 0.19, 0.24)
      + vec3(1.0, 0.3, 0.03) * smoothstep(0.15, 1.0, cp) * shade * 1.2
      + vec3(0.08, 0.2, 1.0) * smoothstep(0.25, 1.6, -cp) * shade * 0.8;
  }
}
`;

// ---------------------------------------------------------------- tunnel
/**
 * @param {{renderer: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.PerspectiveCamera, controls: object,
 *          root: THREE.Object3D, lights: THREE.Light[], stageEl: HTMLElement, whole?: boolean}} env
 */
export function createWindTunnel(env) {
  const { renderer, scene, cam, controls, root, lights, stageEl } = env;
  let prefs = { ...DEFAULTS };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.windTunnel || '{}') }; } catch { /* use the defaults */ }
  if (!STYLES[prefs.style]) prefs.style = DEFAULTS.style;
  if (!QUALITY[prefs.quality]) prefs.quality = DEFAULTS.quality;
  for (const [key, [min, max]] of Object.entries(LIMITS)) prefs[key] = Number.isFinite(prefs[key]) ? THREE.MathUtils.clamp(prefs[key], min, max) : DEFAULTS[key];
  const save = () => { try { localStorage.windTunnel = JSON.stringify(prefs); } catch { /* storage unavailable */ } };

  const before = { background: scene.background, lights: lights.map((l) => l.intensity), cam: cam.position.clone(), target: controls.target.clone() };
  // Print plates often hold several things: start with the biggest one.
  const parts = listParts(root);
  let part = !env.whole && parts.length > 1 ? parts[0].item : null;
  const showPart = () => { for (const p of parts) for (const m of p.meshes) m.visible = part === null || p.item === part; };
  showPart();
  let points = samplePoints(root);
  // base = quarter turns that stand the model up; the sliders then apply on top:
  // roll about the model's length, turn about the vertical, tilt the nose.
  const pose = { base: new THREE.Quaternion(), turn: 0, tilt: 0, roll: 0 };
  const AXES = { turn: new THREE.Vector3(0, 1, 0), roll: new THREE.Vector3(1, 0, 0), tilt: new THREE.Vector3(0, 0, -1) };
  const rotation = () => new THREE.Quaternion()
    .setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(pose.roll), THREE.MathUtils.degToRad(pose.turn), -THREE.MathUtils.degToRad(pose.tilt), 'ZYX'))
    .multiply(pose.base);
  let rake = 0; // -1..1 across the model
  let paused = false;
  let pace = 1 / 60;
  let gap = 1; // space between neighbouring lines, in model units
  let layers = 1; // sheets of lines behind each other
  let flow = null;
  let ext = null; // size of the model as posed

  // Point the longest side into the wind to start with.
  const faceWind = () => {
    pose.base.identity();
    pose.turn = pose.tilt = pose.roll = 0;
    const e = placed().size;
    if (e.z > e.x * 1.15) pose.base.setFromAxisAngle(AXES.turn, Math.PI / 2);
  };
  faceWind();

  // ---- model pose
  function placed() {
    const m = new THREE.Matrix4().makeRotationFromQuaternion(rotation());
    const box = new THREE.Box3(), v = new THREE.Vector3();
    for (let i = 0; i < points.length; i += 3) box.expandByPoint(v.set(points[i], points[i + 1], points[i + 2]).applyMatrix4(m));
    return { box, size: box.getSize(new THREE.Vector3()) };
  }
  function pose3d() {
    const { box, size } = placed();
    const c = box.getCenter(new THREE.Vector3());
    root.quaternion.copy(rotation());
    root.position.set(-c.x, -box.min.y, -c.z);
    root.updateMatrixWorld(true);
    ext = size;
  }

  // ---- drawing
  const shared = {
    Q: { value: null }, A: { value: null }, V: { value: null }, W: { value: null },
    N: { value: null }, T: { value: null }, ND: { value: null }, TD: { value: null },
    gMin: { value: new THREE.Vector3() }, gH: { value: 1 }, scale: { value: 1 }, style: { value: 0 },
    sheetN: { value: new THREE.Vector3(0, 0, 1) }, sheetD: { value: 0 },
  };
  const surface = {
    wtP: { value: null }, wtS: { value: null }, wtN: shared.N, wtT: shared.T, wtMin: shared.gMin, wtH: shared.gH,
    wtSheet: shared.sheetD, wtSheetN: shared.sheetN, wtStyle: shared.style,
  };
  const group = new THREE.Group();
  scene.add(group);

  const lineMat = (extra) => new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: LINE_VERT, fragmentShader: LINE_FRAG, side: THREE.DoubleSide, toneMapped: false,
    uniforms: { ...shared, width: { value: 2 }, view: { value: new THREE.Vector2(1, 1) }, gain: { value: 1 }, points: { value: 2 }, ticks: { value: 0 } }, ...extra,
  });
  const glowMat = lineMat({ transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
  const solidMat = lineMat({});
  const lines = new THREE.Mesh(new THREE.BufferGeometry(), glowMat);
  lines.frustumCulled = false;
  lines.renderOrder = 3;
  const sheetMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: SHEET_VERT, fragmentShader: SHEET_FRAG, uniforms: shared, side: THREE.DoubleSide, toneMapped: false,
    transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  });
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), sheetMat);
  sheet.renderOrder = 2;
  const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: 0x3a4756, transparent: true, opacity: 0.55 }));
  group.add(lines, sheet, box);

  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType) });
  const composer = new EffectComposer(renderer, target);
  const smokeUniforms = { ...shared, tDepth: { value: null }, invPV: { value: new THREE.Matrix4() }, eye: { value: new THREE.Vector3() }, density: { value: 0.3 }, rays: { value: 100 } };
  const smokePass = new SmokePass(smokeUniforms);
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.5, 0.35, 0.25);
  const output = new OutputPass();
  composer.addPass(new RenderPass(scene, cam));
  composer.addPass(smokePass);
  composer.addPass(bloom);
  composer.addPass(output);

  // ---- model materials: patched copies, so the originals are never changed
  const patched = new Map();
  function patch(mat) {
    if (patched.has(mat)) return patched.get(mat);
    const m = mat.clone();
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, surface);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vTunnel;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvTunnel = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + SURFACE_HEAD)
        .replace('#include <opaque_fragment>', SURFACE_BODY + '\n#include <opaque_fragment>');
    };
    m.customProgramCacheKey = () => 'wind-tunnel';
    patched.set(mat, m);
    return m;
  }
  function holdMaterials() {
    root.traverse((o) => {
      if (!o.isMesh || o.userData.tunnelOriginal) return;
      o.userData.tunnelOriginal = o.material;
      o.material = Array.isArray(o.material) ? o.material.map(patch) : patch(o.material);
    });
  }
  function releaseMaterials() {
    root.traverse((o) => {
      if (!o.userData.tunnelOriginal) return;
      o.material = o.userData.tunnelOriginal;
      delete o.userData.tunnelOriginal;
    });
    for (const m of patched.values()) m.dispose();
    patched.clear();
  }

  // ---- the air
  function domain() {
    const big = Math.max(ext.x, ext.y, ext.z), cross = Math.max(ext.y, ext.z, big * 0.25);
    const up = 0.3 * ext.x + 0.7 * cross, down = 0.8 * ext.x + 2.2 * cross;
    const over = Math.max(0.9 * ext.y, 0.35 * big), side = Math.max(0.75 * ext.z, 0.32 * big);
    const under = prefs.floor ? 0 : over;
    return {
      min: new THREE.Vector3(-ext.x / 2 - up, -under, -ext.z / 2 - side),
      size: new THREE.Vector3(up + ext.x + down, under + ext.y + over, ext.z + 2 * side),
    };
  }
  function build() {
    const q = QUALITY[prefs.quality];
    const d = domain();
    const cell = Math.cbrt((d.size.x * d.size.y * d.size.z) / q.cells);
    const n = new THREE.Vector3(...['x', 'y', 'z'].map((a) => Math.max(24, Math.round(d.size[a] / cell)) + 1));
    if (flow) flow.dispose();
    flow = null;
    flow = new Flow(renderer, { n, min: d.min, h: cell, iterations: q.iterations, dyeCells: q.dye, points: Math.min(700, Math.round(n.x * 1.6)), maxLines: MAX_LINES });
    const real = n.clone().subScalar(1).multiplyScalar(cell);
    box.scale.copy(real);
    box.position.copy(d.min).addScaledVector(real, 0.5);
    sheet.scale.set(real.x, 2 * Math.hypot(real.y, real.z), 1); // reaches every wall at any angle; the shader trims it
    shared.N.value = flow.n; shared.T.value = flow.t; shared.ND.value = flow.nd; shared.TD.value = flow.td;
    shared.gMin.value.copy(flow.min); shared.gH.value = flow.h; shared.scale.value = flow.scale;
    smokeUniforms.rays.value = q.rays;
    smokePass.setRes(q.res);
    lines.geometry.dispose();
    lines.geometry = ribbon(flow.points);
    flow.voxelise(root);
    aim();
    flow.reset();
    info.textContent = `${flow.n.x} × ${flow.n.y} × ${flow.n.z} cells`;
  }

  /**
   * Places the nozzles for the current style. They sit on a flat pattern facing
   * the wind with two directions: "up" the sheet and "across" it. Rotate turns
   * both around the wind, so nothing about the model or the air changes.
   */
  function aim() {
    const f = flow, st = STYLES[prefs.style], k = prefs.lines / 50;
    const { clamp, lerp } = THREE.MathUtils;
    const cells = (v) => v / f.h;
    const floorY = -f.min.y / f.h;
    const midZ = -f.min.z / f.h;
    const tall = cells(ext.y), wide = cells(ext.z);
    const front = -f.min.x / f.h - cells(ext.x) / 2; // first x the model reaches
    const low = Math.max(prefs.floor ? floorY + 0.03 * tall + 0.6 : floorY - 0.4 * tall, 1.5);
    const high = Math.min(floorY + tall * 1.45 + 2, f.n.y - 3);
    const x0 = 1.5;

    // Positions across the wind are [y, z]. Upright: up = +y, across = +z.
    const angle = THREE.MathUtils.degToRad(prefs.rotate);
    const c = Math.cos(angle), s = Math.sin(angle), flat = Math.abs(s);
    const up = [c, -s], across = [s, c];
    const bounds = [[Math.min(low, 1.5), f.n.y - 3], [2, f.n.z - 3]];
    const mid = floorY + tall / 2;
    const slice = prefs.style === 'cfd' || prefs.style === 'ink' ? 0 : rake * (c * wide + flat * tall) * 0.5;
    const centre = [mid + across[0] * slice, midZ + across[1] * slice].map((v, i) => clamp(v, bounds[i][0] + 1, bounds[i][1] - 1));
    const spot = (u, v) => [centre[0] + up[0] * u + across[0] * v, centre[1] + up[1] * u + across[1] * v];
    const isInside = ([y, z]) => y >= bounds[0][0] - 0.01 && y <= bounds[0][1] + 0.01 && z >= bounds[1][0] - 0.01 && z <= bounds[1][1] + 0.01;
    /** How far from the centre to the tunnel wall, going one way. */
    const reach = (dir, sign) => Math.min(...dir.map((d, i) => {
      const step = d * sign;
      return Math.abs(step) < 1e-6 ? Infinity : ((step > 0 ? bounds[i][1] : bounds[i][0]) - centre[i]) / step;
    }));
    /** 0 = normal, 1 = out to the walls, below 0 = smaller. */
    const stretch = (from, to, amount, limitLow, limitHigh) => {
      from = Math.max(from, -limitLow); to = Math.min(to, limitHigh);
      return amount < 0 ? [from * (1 + amount), to * (1 + amount)] : [lerp(from, -limitLow, amount), lerp(to, limitHigh, amount)];
    };
    const tallBy = st.stretch ? prefs.tall / 100 : 0, wideBy = st.stretch ? prefs.wide / 100 : 0;
    const above = high - mid, below = low - mid, beside = wide * 0.725 + 2;
    const [u0, u1] = stretch(c * below - flat * beside, c * above + flat * beside, tallBy, reach(up, -1), reach(up, 1));
    // Styles that fill an area; the others start as a thin sheet.
    const area = (part) => stretch(
      -c * wide * part + (s > 0 ? s * below : s * above), c * wide * part + (s > 0 ? s * above : s * below), 0, reach(across, -1), reach(across, 1));
    const thin = (half) => stretch(-half, half, wideBy, reach(across, -1), reach(across, 1));
    const row = (i, count, from, to) => (count < 2 ? (from + to) / 2 : from + ((to - from) * i) / (count - 1));
    const put = [];
    const add = (u, v) => { const p = spot(u, v); if (isInside(p)) put.push([x0, p[0], p[1]]); };
    const nozzles = (x, u, v, gapU, gapV, countU, countV) => {
      const [y, z] = spot(u, v);
      f.dye.nozzle.set(x, y, z); f.dye.gap.set(gapU, gapV); f.dye.count.set(countU, countV); f.dye.turn.set(c, s);
    };
    layers = 1;
    let thick = 0.42; // how solid the smoke looks

    if (prefs.style === 'laser') {
      const count = Math.max(4, Math.round(22 * k));
      for (let i = 0; i < count; i++) add(row(i, count, u0, u1), 0);
      Object.assign(f.dye, { radius: Math.max(0.9, 1.3 / f.scale), rainbow: 0, puff: 0.15, fade: 0.997 });
      nozzles(x0 + 1, u0, 0, (u1 - u0) / (count - 1), 1, count, 1);
    } else if (prefs.style === 'cfd') {
      const [v0, v1] = area(0.62);
      const total = clamp(Math.round(90 * k), 12, MAX_LINES);
      const nu = Math.max(2, Math.round(Math.sqrt((total * (u1 - u0)) / (v1 - v0))));
      const nv = Math.max(2, Math.floor(total / nu));
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) add(row(i, nu, u0, u1), row(j, nv, v0, v1));
    } else if (prefs.style === 'neon') {
      const spacing = Math.max(0.05 * (c * wide + flat * tall), 0.6);
      const [v0, v1] = thin(2 * spacing);
      // A wider flow gets more sheets, sharing out the lines there are.
      const sheets = clamp(Math.round((v1 - v0) / spacing) + 1, 5, MAX_SHEETS);
      const count = Math.min(Math.floor(MAX_LINES / sheets), Math.max(6, Math.round(60 * k)));
      for (let j = 0; j < sheets; j++) for (let i = 0; i < count; i++) add(row(i + (j % 2) * 0.5, count + 1, u0, u1), row(j, sheets, v0, v1));
      layers = sheets;
    } else if (prefs.style === 'smoke') {
      const count = Math.max(3, Math.round(9 * k));
      const gapU = (u1 - u0) / (count - 1);
      const r = clamp(gapU * 0.2, 1.6 / f.scale, 0.06 * tall + 1.6);
      const [v0, v1] = thin(0);
      const rows = Math.max(1, Math.round((v1 - v0) / Math.max(gapU, r * 2.5)) + (wideBy > 0 ? 1 : 0));
      Object.assign(f.dye, { radius: r, rainbow: 0, puff: 0.3, fade: 0.9985 });
      nozzles(Math.max(3, front * 0.3), u0, rows > 1 ? v0 : 0, gapU, rows > 1 ? (v1 - v0) / (rows - 1) : 1, count, rows);
      f.dye.nozzle.y = Math.max(f.dye.nozzle.y, r);
      thick /= 1 + 0.75 * (rows - 1); // thinner as rows are added, or they hide the model
    } else {
      const cols = Math.max(3, Math.round(5 * Math.sqrt(k))), rows = Math.max(4, Math.round(11 * Math.sqrt(k)));
      const [v0, v1] = area(0.5);
      const gapU = (u1 - u0) / (rows - 1), gapV = (v1 - v0) / (cols - 1);
      const r = Math.max(Math.min(gapU, gapV) * 0.34, 1.5 / f.scale);
      Object.assign(f.dye, { radius: r, rainbow: 1, puff: 0.1, fade: 0.999 });
      nozzles(Math.max(3, front * 0.3), u0, v0, gapU, gapV, rows, cols);
    }
    gap = ((u1 - u0) * f.h * layers) / Math.max(put.length, 1);
    f.seedData.fill(0);
    put.slice(0, MAX_LINES).forEach((p, i) => f.seedData.set(p, i * 4));
    f.seeds.needsUpdate = true;
    lines.geometry.instanceCount = Math.min(put.length, MAX_LINES);

    smokeUniforms.density.value = prefs.style === 'ink' ? 0.16 * Math.cbrt(1e6 / (f.n.x * f.n.y * f.n.z)) ** -1 : thick;
    shared.sheetN.value.set(0, across[0], across[1]);
    shared.sheetD.value = centre[0] * across[0] + centre[1] * across[1];
    sheet.position.set(box.position.x, f.min.y + centre[0] * f.h, f.min.z + centre[1] * f.h);
    sheet.rotation.x = -angle;

    const bg = new THREE.Color(st.bg);
    scene.background = bg;
    shared.style.value = st.id;
    lines.visible = !!st.lines;
    lines.material = st.glow ? glowMat : solidMat;
    sheet.visible = prefs.style === 'laser';
    smokePass.enabled = !!st.volume;
    bloom.enabled = st.bloom > 0;
    bloom.strength = st.bloom;
  }

  function look() {
    const f = flow, w = f.n.x * f.h;
    const half = Math.tan((cam.fov * Math.PI) / 360);
    const dist = Math.max((w * 0.46) / (half * cam.aspect) * 1.08, (ext.y * 1.6) / half) + ext.z / 2;
    controls.target.set(f.min.x + w * 0.4, ext.y * 0.55, 0);
    cam.position.copy(controls.target).addScaledVector(new THREE.Vector3(-0.32, 0.26, 1).normalize(), dist);
    cam.far = Math.max(cam.far, dist * 8);
    cam.near = dist / 400;
    cam.updateProjectionMatrix();
    controls.update();
  }

  // ---- controls
  const info = h('span', {});
  const speedText = h('b', {});
  const showSpeed = () => speedText.replaceChildren(String(prefs.speed));
  const slider = (label, title, min, max, value, onInput, onChange) => {
    const out = h('output', {}, String(Math.round(value)));
    const input = h('input', { type: 'range', min, max, step: 1, value, 'aria-label': label,
      onInput: (e) => { out.textContent = e.target.value; onInput(Number(e.target.value)); }, onChange: () => onChange && onChange() });
    const row = h('label', { class: 'wt-row', title }, h('span', {}, label), input, out);
    row.set = (v) => { input.value = v; out.textContent = String(Math.round(v)); };
    return row;
  };
  const styleSeg = h('div', { class: 'seg wt-styles' }, Object.entries(STYLES).map(([id, s]) =>
    h('button', { title: s.title, dataset: { style: id }, onClick: () => { prefs.style = id; save(); flow.clearSmoke(); flow.clearLines(); restyle(); } }, s.label)));
  const restyle = () => {
    for (const b of styleSeg.children) b.classList.toggle('on', b.dataset.style === prefs.style);
    rakeRow.hidden = prefs.style === 'cfd' || prefs.style === 'ink';
    tallRow.hidden = wideRow.hidden = !STYLES[prefs.style].stretch;
    aim();
  };
  let posing = false;
  const turned = () => { posing = true; };
  // Once the slider is let go, refit the tunnel if the model's shape in it changed a lot.
  const settled = () => {
    posing = false;
    pose3d();
    const d = domain(), real = flow.n.clone().subScalar(1).multiplyScalar(flow.h);
    if (['x', 'y', 'z'].some((a) => Math.abs(d.size[a] / real[a] - 1) > 0.12)) rebuild();
    else { flow.voxelise(root); aim(); }
  };
  const turnRow = slider('Turn', 'Turn the model to face the wind', -180, 180, pose.turn, (v) => { pose.turn = v; turned(); }, settled);
  const tiltRow = slider('Tilt', 'Nose up or down (angle of attack)', -90, 90, 0, (v) => { pose.tilt = v; turned(); }, settled);
  const rollRow = slider('Roll', 'Lean the model sideways, around its own length', -180, 180, 0, (v) => { pose.roll = v; turned(); }, settled);
  const quarter = (axis, label, title) => h('button', { class: 'btn', title, onClick: () => {
    pose.base.premultiply(new THREE.Quaternion().setFromAxisAngle(AXES[axis], Math.PI / 2));
    settled();
  } }, label);
  const rakeRow = slider('Slice', 'Move the lines or smoke across the model (up and down when they lie flat)', -100, 100, 0, (v) => { rake = v / 100; aim(); });
  const airTo = (v) => { prefs.rotate = v; save(); showSheet(); aim(); };
  const rotateRow = slider('Rotate', 'Turn the lines, smoke or laser sheet around the wind. The model stays put', ...LIMITS.rotate, prefs.rotate, airTo);
  const uprightBtn = h('button', { class: 'btn', title: 'Stand the sheet upright, along the middle of the model', onClick: () => { rotateRow.set(0); airTo(0); } }, 'Upright');
  const flatBtn = h('button', { class: 'btn', title: 'Lay the sheet flat, across the width of the model', onClick: () => { rotateRow.set(90); airTo(90); } }, 'Flat');
  function showSheet() {
    uprightBtn.classList.toggle('on', prefs.rotate === 0);
    flatBtn.classList.toggle('on', Math.abs(prefs.rotate) === 90);
  }
  showSheet();
  const tallRow = slider('Height', 'Stretch the flow along its sheet: 0 is normal, 100 fills the tunnel. Turns with Rotate', ...LIMITS.tall, prefs.tall, (v) => { prefs.tall = v; save(); aim(); });
  const wideRow = slider('Width', 'Make the sheet thicker by adding more streams: 0 is normal, 100 fills the tunnel. Turns with Rotate', ...LIMITS.wide, prefs.wide, (v) => { prefs.wide = v; save(); aim(); });
  const windRow = slider('Wind', 'How fast the air moves', 10, 300, prefs.speed, (v) => { prefs.speed = v; showSpeed(); save(); });
  const swirlRow = slider('Swirl', 'How lively the wake and gusts are', 0, 100, prefs.swirl, (v) => { prefs.swirl = v; save(); });
  const linesRow = slider('Lines', 'How many streams or nozzles', 10, 150, prefs.lines, (v) => { prefs.lines = v; save(); aim(); });
  // Puts the air and flow back to normal. How the model is posed, the style,
  // the floor, the part and the detail level are left alone.
  const defaults = () => {
    for (const [key, row] of Object.entries({ speed: windRow, swirl: swirlRow, lines: linesRow, rotate: rotateRow, tall: tallRow, wide: wideRow })) {
      prefs[key] = DEFAULTS[key];
      row.set(DEFAULTS[key]);
    }
    rake = 0;
    rakeRow.set(0);
    save();
    showSpeed();
    showSheet();
    aim();
  };
  const pauseBtn = h('button', { class: 'btn', title: 'Freeze the air', onClick: () => {
    paused = !paused;
    pauseBtn.classList.toggle('on', paused);
    pauseBtn.replaceChildren(icon(paused ? 'play' : 'pause', 13), paused ? 'Resume' : 'Pause');
  } }, icon('pause', 13), 'Pause');
  const floorBtn = h('button', { class: 'btn' + (prefs.floor ? ' on' : ''), title: 'Stand the model on the tunnel floor, or let it fly', onClick: () => {
    prefs.floor = !prefs.floor; save();
    floorBtn.classList.toggle('on', prefs.floor);
    rebuild();
  } }, 'Floor');
  const detailSelect = h('select', { title: 'Finer grids look better and need a stronger graphics card', onChange: (e) => { prefs.quality = e.target.value; save(); rebuild(); } },
    h('option', { value: 'low' }, 'Low'), h('option', { value: 'medium' }, 'Medium'), h('option', { value: 'high' }, 'High'));
  detailSelect.value = prefs.quality;
  const partSelect = h('select', { onChange: (e) => {
    part = e.target.value === '' ? null : Number(e.target.value);
    showPart();
    points = samplePoints(root);
    faceWind();
    for (const row of [turnRow, rollRow, tiltRow]) row.set(0);
    pose3d();
    rebuild();
    look();
  } }, h('option', { value: '' }, env.whole ? 'Whole model' : 'Whole plate'), parts.map((p, i) => h('option', { value: p.item }, `Part ${i + 1} (${p.size.map((v) => Math.round(v)).join(' × ')} mm)`)));
  partSelect.value = part === null ? '' : String(part);
  const partRow = parts.length > 1 && h('label', { class: 'wt-row', title: 'Which thing on the plate to test' }, h('span', {}, 'Part'), partSelect);
  const panel = h('div', { class: 'wt-panel' },
    h('div', { class: 'wt-head' }, h('span', {}, 'Wind tunnel'), h('span', { class: 'wt-speed' }, speedText, ' km/h')),
    styleSeg, partRow,
    windRow, swirlRow, linesRow,
    h('div', { class: 'wt-sub' }, 'Flow'),
    rakeRow, rotateRow,
    h('div', { class: 'wt-row' }, h('span', {}, ''), h('div', { class: 'wt-quarters wt-pair' }, uprightBtn, flatBtn)),
    tallRow, wideRow,
    h('div', { class: 'wt-sub' }, 'Model'),
    turnRow, rollRow, tiltRow,
    h('div', { class: 'wt-row', title: 'Quarter turns: stand up a model that was laid down for printing' }, h('span', {}, '90°'),
      h('div', { class: 'wt-quarters' },
        quarter('turn', 'Turn', 'Quarter turn around the vertical'),
        quarter('roll', 'Roll', 'Quarter roll around the wind direction'),
        quarter('tilt', 'Tilt', 'Quarter tilt, nose up'))),
    h('div', { class: 'wt-buttons' },
      floorBtn, pauseBtn,
      h('button', { class: 'btn', title: 'Start again with clean air', onClick: () => flow.reset() }, 'Restart')),
    h('label', { class: 'wt-row' }, h('span', {}, 'Detail'), detailSelect),
    h('button', { class: 'btn wt-default', title: 'Reset the Wind, Swirl, Lines and Flow sliders. The model stays as you turned it', onClick: defaults }, icon('refresh', 13), 'Default'),
    h('div', { class: 'wt-note' }, info, h('br'), 'Simulated live, for fun. Not engineering data.'));

  function rebuild() {
    try { build(); } catch (e) {
      if (prefs.quality === 'low') throw e;
      prefs.quality = 'low'; save();
      detailSelect.value = 'low';
      build();
    }
    restyle();
  }

  // ---- lifecycle
  const viewSize = new THREE.Vector2();
  function resize() {
    renderer.getSize(viewSize);
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(viewSize.x, viewSize.y);
    renderer.getDrawingBufferSize(viewSize);
  }

  function frame(seconds) {
    if (posing) { pose3d(); flow.voxelise(root); }
    const st = STYLES[prefs.style];
    pace += (Math.min(seconds, 0.05) - pace) * 0.1; // smoothed frame time
    if (!paused) {
      const perSecond = flow.n.x * (0.1 + (prefs.speed / 300) * 0.95);
      const go = Math.min(perSecond * pace, 3.6);
      const steps = Math.max(1, Math.ceil(go / 1.2));
      const s = prefs.swirl / 100;
      for (let i = 0; i < steps; i++) flow.step(Math.max(go / steps, 0.02), { swirl: 0.12 * s, eddy: 0.16 - 0.14 * s, gust: 0.04 * s * s, smoke: !!st.smoke, lines: !!st.lines });
    }
    shared.Q.value = flow.Q.texture; shared.A.value = flow.A.texture; shared.V.value = flow.V.texture; shared.W.value = flow.W.texture;
    surface.wtP.value = flow.P[0].texture; surface.wtS.value = flow.S.texture;
    // Crowded lines add up to white, so dim them as they close up on screen.
    const pixels = (gap * viewSize.y) / (2 * Math.tan((cam.fov * Math.PI) / 360) * cam.position.distanceTo(controls.target));
    const gain = THREE.MathUtils.clamp(pixels / (st.width * renderer.getPixelRatio() * 5), 0.06, 1) / Math.sqrt(layers);
    for (const m of [glowMat, solidMat]) {
      m.uniforms.gain.value = gain;
      m.uniforms.width.value = st.width * renderer.getPixelRatio() * (st.glow ? 1.6 : 1);
      m.uniforms.view.value.copy(viewSize);
      m.uniforms.points.value = flow.points;
      m.uniforms.ticks.value = flow.ticks;
    }
    lights.forEach((l, i) => { l.intensity = before.lights[i] * st.light; });
    cam.updateMatrixWorld();
    smokeUniforms.invPV.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).invert();
    smokeUniforms.eye.value.copy(cam.position);
    composer.render(seconds);
  }

  function dispose() {
    panel.remove();
    releaseMaterials();
    scene.remove(group);
    for (const o of [lines, sheet, box]) { o.geometry.dispose(); }
    for (const m of [glowMat, solidMat, sheetMat, box.material]) m.dispose();
    for (const p of [smokePass, bloom, output]) p.dispose();
    composer.dispose();
    if (flow) flow.dispose();
    flow = null;
    scene.background = before.background;
    lights.forEach((l, i) => { l.intensity = before.lights[i]; });
    part = null;
    showPart();
    root.rotation.set(0, 0, 0, 'XYZ');
    root.position.set(0, 0, 0);
    cam.position.copy(before.cam);
    controls.target.copy(before.target);
    controls.update();
    renderer.setRenderTarget(null);
  }

  try {
    pose3d();
    showSpeed();
    rebuild();
    holdMaterials();
    resize();
    look();
    stageEl.append(panel);
  } catch (e) {
    dispose();
    throw e;
  }

  return {
    frame, resize, dispose, look,
    /** Run a change to the model's real materials while the tunnel is on. */
    withMaterials(fn) { releaseMaterials(); try { fn(); } finally { holdMaterials(); } },
    /** Solver self-check, used for testing. */
    measure: () => flow.measure(),
    get flow() { return flow; },
  };
}

/** A strip of two vertices per point, drawn once per line. x = point, y = side. */
function ribbon(points) {
  const pos = new Float32Array(points * 6);
  const index = new Uint32Array((points - 1) * 6);
  for (let k = 0; k < points; k++) pos.set([k, -1, 0, k, 1, 0], k * 6);
  for (let k = 0; k < points - 1; k++) { const a = k * 2; index.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], k * 6); }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.instanceCount = 0;
  return g;
}

/** The separate things in a print plate, biggest first (3MF only). */
function listParts(root) {
  const parts = new Map();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh || o.userData.item === undefined) return;
    if (!parts.has(o.userData.item)) parts.set(o.userData.item, { item: o.userData.item, meshes: [], box: new THREE.Box3() });
    const p = parts.get(o.userData.item);
    p.meshes.push(o);
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    p.box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
  });
  const list = [...parts.values()];
  for (const p of list) {
    const s = p.box.getSize(new THREE.Vector3());
    p.size = [s.x, s.z, s.y];
    p.volume = s.x * s.y * s.z;
  }
  return list.sort((a, b) => b.volume - a.volume);
}

/** Up to ~60k vertices plus each mesh's extremes: enough to size the model at any angle. */
function samplePoints(root) {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const meshes = [];
  let total = 0;
  root.traverse((o) => { if (o.isMesh && o.visible) { meshes.push(o); total += o.geometry.getAttribute('position').count; } });
  const stride = Math.max(1, Math.floor(total / 60000));
  const out = [];
  const v = new THREE.Vector3(), m = new THREE.Matrix4();
  for (const o of meshes) {
    const p = o.geometry.getAttribute('position');
    m.multiplyMatrices(inv, o.matrixWorld);
    const add = (i) => { v.fromBufferAttribute(p, i).applyMatrix4(m); out.push(v.x, v.y, v.z); };
    const best = new Array(6).fill(0), val = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.count; i++) {
      const c = [p.getX(i), p.getY(i), p.getZ(i)];
      for (let a = 0; a < 3; a++) {
        if (c[a] < val[a]) { val[a] = c[a]; best[a] = i; }
        if (c[a] > val[a + 3]) { val[a + 3] = c[a]; best[a + 3] = i; }
      }
      if (i % stride === 0) add(i);
    }
    if (p.count) best.forEach(add);
  }
  return new Float32Array(out);
}
