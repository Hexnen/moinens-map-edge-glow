// The edge glow on the board: one mesh and a small shader. Per frame it costs only the pixels it covers: distance to the map, a
// position on the map's perimeter, a read of the baked edge texture (its rows are the blur levels, so the read itself blends
// near / far; while a live change fades in, a second read of the previous bake), the falloff, a mix with the background colour
// in linear light and 1/255 of dither. Past the reach the shader returns the background colour without any texture read.
// Nothing is computed per frame on the CPU (a live change or a fade sets one uniform a frame while it runs).
//
// Three layers (plan §4.2):
//   A, "ring": a child of canvas.primary, under the map (elevation -Infinity, zIndex 1 = just over Foundry's padding shade), so
//      lighting, darkness, fog and weather treat it as the background. A SIBLING of the level background, never its child, so
//      moinens-map-parallax's background filter does not wrap it. 4 quads round the map, reach wide. Foundry masks primary to
//      the canvas rectangle (scene + padding), so A shows in the padding only.
//   C, "beyond": past the canvas rectangle Foundry draws nothing at all (the board is cleared black). The first child of the
//      rendered group (under everything, unmasked), a frame round the map like B, opaque, multiplied by the ambient colour;
//      inside the canvas rectangle primary covers it, so it shows only where the view reaches past the scene and its padding
//      (on a scene without padding: everywhere past the map).
//   B, "frame": players over the fog. A child of the rendered group right after the visibility group (over the fog, under the
//      interface: grid, drawings, templates, token borders), 4 quads covering everything outside the map (far out), multiplied
//      by the scene's ambient colour itself (darkness), alpha-blended so it can fade when a player's token walks into the padding.
// All of them read the same EdgeTextures.
import { EDGE_N, EDGE_ROWS } from "./analyse.mjs";
import { smoothShare } from "./core.mjs";

const VERT = `
attribute vec2 aVertexPosition;
uniform mat3 projectionMatrix;
uniform mat3 translationMatrix;
varying vec2 vPos;
void main() {
  vPos = aVertexPosition;
  gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);
}`;

export const FRAG = `
precision highp float;
varying vec2 vPos;
uniform sampler2D uEdge0;  // the previous bake (while a live change fades in)
uniform sampler2D uEdge1;  // the bake shown
uniform float uMix;        // 0..1: share of uEdge1 (1 = no fade running: one read)
uniform vec4 uRect;       // the map on the scene: x0, y0, x1, y1 (scene px)
uniform float uReach;     // scene px
uniform float uRho;       // corner radius of the perimeter walk (scene px)
uniform float uStrength;  // 0 in a flat mode (layer B): the background colour only
uniform float uAmount;    // 0..1: fades the glow in / out (transitions)
uniform float uFalloff;   // 0 linear, 1 smooth, 2 exp
uniform float uDither;    // 0 / 1
uniform float uAlpha;     // layer B: fades the whole layer; layer A: 1
uniform vec3 uBase;       // the background colour (sRGB 0..1)
uniform vec3 uAmbient;    // layer B: the ambient colour (darkness); layer A: white
const float HALF_PI = 1.5707963;

float fall(float t) {
  t = clamp(t, 0.0, 1.0);
  if (uFalloff < 0.5) return 1.0 - t;
  if (uFalloff < 1.5) return 1.0 - t * t * (3.0 - 2.0 * t);
  return (exp(-3.0 * t) - 0.0497871) / (1.0 - 0.0497871);
}

void main() {
  vec2 p = vPos;
  float x0 = uRect.x, y0 = uRect.y, x1 = uRect.z, y1 = uRect.w;
  float W = x1 - x0, H = y1 - y0, P = 2.0 * (W + H);
  float d = length(p - clamp(p, uRect.xy, uRect.zw));
  float t = d / uReach;
  float k = uStrength * uAmount * fall(t);
  vec3 col = uBase;
  if (k > 0.0) {
    // the perimeter position: straight along the sides, round the corners on an arc of radius uRho (continuous, clockwise
    // from the top-left corner; the bake uses the same walk)
    vec2 lo = uRect.xy + uRho, hi = uRect.zw - uRho;
    float s;
    if (p.x >= lo.x && p.x <= hi.x) s = p.y < y0 ? p.x - x0 : W + H + (x1 - p.x);
    else if (p.y >= lo.y && p.y <= hi.y) s = p.x > x1 ? W + (p.y - y0) : 2.0 * W + H + (y1 - p.y);
    else {
      vec2 v = p - clamp(p, lo, hi);
      float f, c;
      if (v.x < 0.0 && v.y < 0.0) { f = atan(-v.y, -v.x); c = 0.0; }
      else if (v.y < 0.0) { f = atan(v.x, -v.y); c = W; }
      else if (v.x > 0.0) { f = atan(v.y, v.x); c = W + H; }
      else { f = atan(-v.x, v.y); c = 2.0 * W + H; }
      s = c + (2.0 * clamp(f / HALF_PI, 0.0, 1.0) - 1.0) * uRho;
    }
    // rows: 0 near (a trace of the map), 1 middle, 2 far (soft patches); bilinear between row centres blends the levels
    // sqrt: the soft rows take over soon after the edge (a trace of the map only right next to it)
    vec2 uv = vec2(s / P, (sqrt(clamp(t, 0.0, 1.0)) * 2.0 + 0.5) / 3.0);
    vec3 edge = texture2D(uEdge1, uv).rgb;
    if (uMix < 1.0) edge = mix(texture2D(uEdge0, uv).rgb, edge, uMix);
    vec3 lin = mix(pow(uBase, vec3(2.2)), pow(edge, vec3(2.2)), k);
    col = pow(lin, vec3(1.0 / 2.2));
  }
  col *= uAmbient;
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) / 255.0 * uDither;
  gl_FragColor = vec4(col * uAlpha, uAlpha);
}`;

/**
 * The shader's perimeter walk, line for line in JS (tests, the CPU preview): the distance of (px, py) from the map rect
 * [x0, y0, x1, y1] and its perimeter position s (0..2(W + H), clockwise from the top-left corner; round the corners on an
 * arc of radius rho). -> {d, s}
 */
export function perimeterPos(px, py, [x0, y0, x1, y1], rho) {
  const W = x1 - x0, H = y1 - y0;
  const cx = Math.min(x1, Math.max(x0, px)), cy = Math.min(y1, Math.max(y0, py));
  const d = Math.hypot(px - cx, py - cy);
  const lox = x0 + rho, loy = y0 + rho, hix = x1 - rho, hiy = y1 - rho;
  let s;
  if (px >= lox && px <= hix) s = py < y0 ? px - x0 : W + H + (x1 - px);
  else if (py >= loy && py <= hiy) s = px > x1 ? W + (py - y0) : 2 * W + H + (y1 - py);
  else {
    const vx = px - Math.min(hix, Math.max(lox, px)), vy = py - Math.min(hiy, Math.max(loy, py));
    let f, c;
    if (vx < 0 && vy < 0) { f = Math.atan2(-vy, -vx); c = 0; }
    else if (vy < 0) { f = Math.atan2(vx, -vy); c = W; }
    else if (vx > 0) { f = Math.atan2(vy, vx); c = W + H; }
    else { f = Math.atan2(-vx, vy); c = 2 * W + H; }
    s = c + (2 * Math.min(1, Math.max(0, f / (Math.PI / 2))) - 1) * rho;
  }
  return { d, s };
}

/**
 * The four bands round `map` (x, y, width, height), `reach` wide, clipped to `bounds` when given: [[x0, y0, x1, y1], ...]
 * (empty ones dropped).
 */
export function ringRects(map, reach, bounds = null) {
  const x0 = map.x, y0 = map.y, x1 = map.x + map.width, y1 = map.y + map.height;
  const clip = bounds ? ([a, b, c, d]) => [Math.max(a, bounds.x), Math.max(b, bounds.y), Math.min(c, bounds.x + bounds.width), Math.min(d, bounds.y + bounds.height)] : (r) => r;
  return [
    [x0 - reach, y0 - reach, x1 + reach, y0],
    [x0 - reach, y1, x1 + reach, y1 + reach],
    [x0 - reach, y0, x0, y1],
    [x1, y0, x1 + reach, y1]
  ].map(clip).filter(([a, b, c, d]) => c > a && d > b);
}

/** vertices (x, y pairs) and indices of the rects */
export function ringGeometry(rects) {
  const pos = [], idx = [];
  rects.forEach(([a, b, c, d], i) => {
    pos.push(a, b, c, b, c, d, a, d);
    const o = i * 4;
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  });
  return { pos: new Float32Array(pos), idx: new Uint16Array(idx) };
}

/** RGB 0..1 of "#rrggbb" into a Float32Array(3) */
function rgbInto(arr, hex) {
  const n = parseInt(String(hex).slice(1), 16) || 0;
  arr[0] = ((n >> 16) & 255) / 255; arr[1] = ((n >> 8) & 255) / 255; arr[2] = (n & 255) / 255;
}

/** How far layer B's frame reaches round the map: past anything a view can show (the camera stops 0.4 screens past the scene). */
export const frameReach = (rect) => 20 * Math.max(rect.width, rect.height, 1000);

/**
 * The baked edge colours on the GPU, shared by both layers: two EDGE_N x EDGE_ROWS textures, the bake shown (1) and the one it
 * fades from (0). set(data, ms): a new bake; with ms > 0 the colours shown now (mid-fade included) become the "from" and the new
 * bake fades in over ms (a linear crossfade restarted by each bake: continuous motion however often bakes come).
 */
export class EdgeTextures {
  constructor() {
    const P = PIXI, n = EDGE_N * EDGE_ROWS * 4;
    const make = () => P.Texture.fromBuffer(new Uint8Array(n), EDGE_N, EDGE_ROWS, {
      scaleMode: P.SCALE_MODES.LINEAR, wrapMode: P.WRAP_MODES.REPEAT, mipmap: P.MIPMAP_MODES.OFF, alphaMode: P.ALPHA_MODES.NPM
    });
    this.from = make();
    this.to = make();
    this.t0 = 0;
    this.ms = 0;
    this.has = false;
  }

  /** share of the new bake shown at time now (1: no fade running) */
  share(now = performance.now()) { return smoothShare(now - this.t0, this.ms); }

  set(data, ms = 0, now = performance.now()) {
    const from = this.from.baseTexture, to = this.to.baseTexture;
    if (this.has && ms > 0) {
      const m = this.share(now), a = from.resource.data, b = to.resource.data;
      if (m >= 1) a.set(b);
      else for (let i = 0; i < a.length; i++) a[i] = Math.round(a[i] + (b[i] - a[i]) * m);
      from.update();
      this.t0 = now; this.ms = ms;
    } else { this.ms = 0; }
    to.resource.data.set(data);
    to.update();
    this.has = true;
  }

  destroy() {
    try { this.from.destroy(true); this.to.destroy(true); } catch (e) { console.warn("moinens-map-edge-glow | edge textures destroy", e); }
  }
}

export class GlowMesh {
  /** edges: EdgeTextures (null: the background colour only, a flat mode); over: a frame round the map, far out (B, C);
   *  beyond: layer C (opaque, under everything) */
  constructor(edges, { over = false, beyond = false } = {}) {
    over ||= beyond;
    const P = PIXI;
    this.over = over;
    this.uniforms = {
      uEdge0: edges?.from ?? P.Texture.WHITE, uEdge1: edges?.to ?? P.Texture.WHITE, uMix: 1,
      uRect: new Float32Array(4), uReach: 1, uRho: 0, uStrength: edges ? 0.7 : 0, uAmount: 0, uFalloff: 1, uDither: 1,
      uAlpha: 1, uBase: new Float32Array(3), uAmbient: new Float32Array([1, 1, 1])
    };
    this.edges = edges;
    this.shader = P.Shader.from(VERT, FRAG, this.uniforms);
    this.geometry = new P.Geometry().addAttribute("aVertexPosition", new Float32Array(8), 2).addIndex(new Uint16Array(6));
    this.mesh = new P.Mesh(this.geometry, this.shader);
    this.mesh.name = beyond ? "moinens-map-edge-glow-beyond" : over ? "moinens-map-edge-glow-over" : "moinens-map-edge-glow";
    this.mesh.eventMode = "none";
    if (beyond) this.mesh.state.blend = false;
    else if (over) {
      this.mesh.state.blend = true;
      this.mesh.blendMode = P.BLEND_MODES.NORMAL;
    } else {
      this.mesh.state.blend = false;
      // primary's sort: (elevation, sortLayer, sort, zIndex); -Infinity ties with the padding shade, zIndex 1 puts us over it
      // and every real elevation (the level background's included) above us
      this.mesh.elevation = -Infinity;
      this.mesh.sort = -Infinity;
      this.mesh.sortLayer = 0;
      this.mesh.zIndex = 1;
    }
    this.rects = [];
  }

  /** the map rect and the reach (scene px); layer A: a ring reach wide; layer B: everything outside the map, far out */
  setRect(map, reach) {
    const u = this.uniforms;
    u.uRect[0] = map.x; u.uRect[1] = map.y; u.uRect[2] = map.x + map.width; u.uRect[3] = map.y + map.height;
    u.uReach = Math.max(1, reach);
    u.uRho = Math.max(0, Math.min(reach * 0.5, map.width / 2, map.height / 2));
    const far = this.over ? frameReach(map) : u.uReach;
    this.rects = ringRects(map, far);
    const { pos, idx } = ringGeometry(this.rects);
    const g = this.geometry;
    g.getBuffer("aVertexPosition").update(pos);
    g.getIndex().update(idx);
    this.mesh.visible = this.rects.length > 0;
  }

  /** look: {base "#rrggbb", strength, falloff index, dither bool, ambient [r, g, b] 0..1} */
  setLook({ base, strength, falloff, dither, ambient }) {
    const u = this.uniforms;
    if (base) rgbInto(u.uBase, base);
    if (strength !== undefined) u.uStrength = this.edges ? strength : 0;
    if (falloff !== undefined) u.uFalloff = falloff;
    if (dither !== undefined) u.uDither = dither ? 1 : 0;
    if (ambient) { u.uAmbient[0] = ambient[0]; u.uAmbient[1] = ambient[1]; u.uAmbient[2] = ambient[2]; }
  }

  set amount(v) { this.uniforms.uAmount = v; }
  get amount() { return this.uniforms.uAmount; }
  set alpha(v) { this.uniforms.uAlpha = v; this.mesh.renderable = v > 0; }
  get alpha() { return this.uniforms.uAlpha; }
  set mix(v) { this.uniforms.uMix = v; }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    try {
      this.mesh.parent?.removeChild(this.mesh);
      this.mesh.destroy();
      this.geometry.destroy();
      this.shader.destroy();
    } catch (e) { console.warn("moinens-map-edge-glow | glow mesh destroy", e); }
  }
}
