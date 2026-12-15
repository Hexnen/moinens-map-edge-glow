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
//   Every layer draws the same final colour, dithered once, into 8 bits: A divides and dithers so that the board holds, after L's
//   multiply, exactly the levels C and B write (paddingOut below; two independent roundings left a step at the reach and a
//   darker canvas rectangle). That colour: the map source's colours times the scene's ambient (darkness), the seen source's
//   (the edge as lit on screen, seen.mjs) as they are. The margin is the glow's alone (owner 2026-12-04, a TV backlight): while A
//   runs, Foundry's lighting (illumination with darkness and every light, coloration, darkness sources, vision alterations) is
//   kept on the map's own pixels (margin.mjs MapClip), so no light circle or darkness of Foundry's draws in the padding. Layer A
//   still passes two steps of the board, both undone:
//   - L, "light": the padding's own light, a MULTIPLY pass in the effects group over the padding only (the same rects as A), so
//     whatever stands in the padding (a token) is lit by the glow: need = max(the glow's brightest channel / the ambience's
//     dimming, / the background's albedo, the scene's ambient) (at most 1; 1 under global light). A draws its colour divided by
//     need: the product is the glow's colour exactly. The padding's albedo (A's colour) is so at most the background's daylight
//     colour (uBase, the toned flat average): a token in the padding is lit as bright as the glow looks against that colour,
//     never darker than the scene's ambient (an unlit spot of the map), full under global light. Foundry's lights never reach
//     it (a torch carried into the padding lights nothing there; the glow shows the torch where it is at the map's edge);
//   - the primary group's ambience filter (the scene's luminosity, saturation, shadows, tint for its darkness; Foundry's
//     default luminosity -0.25 at full darkness made A x0.83 at darkness 0.85: a seam at the canvas rectangle, measured
//     2026-12-03). A draws the filter's inverse (unAmbience), so after it the colour is the glow's again.
// A covers the whole padding (out to the canvas rectangle), so the glow never ends at a seam: past its reach A draws the
// background colour as Foundry does, over Foundry's faint padding shade, and meets layer C at the canvas rectangle.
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
uniform vec3 uAmbient;    // the map source: the scene's ambient colour (darkness); the seen source (lit already): white
uniform float uSeen;      // 1: the seen source (the background colour crossfades with the edges: uBase0 -> uBase1)
uniform vec3 uBase0;      // the seen source: the previous background colour (sRGB 0..1)
uniform vec3 uBase1;      // the seen source: the background colour now
uniform float uOut;       // 0 the colour; 1 "light" (mesh L: the padding's light, multiplied); 2 the colour divided by it (A)
uniform vec3 uIllum;      // the scene's ambient colour (A, L: the least light L gives the padding)
uniform float uForce;     // 1: L is white (global light: the padding fully lit, as the map is)
uniform vec4 uAmb;        // A: the primary group's ambience filter at the scene's darkness (core.mjs ambienceAt): luminosity,
uniform vec3 uAmbTint;    //   saturation, shadows, tint intensity; + the tint (linear). A draws its inverse: the filter undoes it
const vec3 BT709 = vec3(0.2126, 0.7152, 0.0722);

vec3 toLin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }
vec3 toSrgb(vec3 c) { return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)); }

// the colour X with Foundry's ambience filter (PrimaryCanvasGroupAmbienceFilter, run over the whole primary group, padding
// too) of X = y: its steps undone in reverse (tint and saturation keep the luminance, so both invert exactly)
vec3 unAmbience(vec3 y) {
  vec3 l = toLin(y);
  float c = dot(BT709, l);
  if (uAmb.w > 0.0 && uAmb.w < 1.0) {
    float t = dot(BT709, uAmbTint);
    vec3 g = c <= t ? uAmbTint * (c / max(t, 1e-4)) : mix(uAmbTint, vec3(1.0), (c - t) / max(1.0 - t, 1e-4));
    l = (l - uAmb.w * g) / (1.0 - uAmb.w);
  }
  if (uAmb.y > -1.0 && uAmb.y != 0.0) l = vec3(c) + (l - vec3(c)) / (1.0 + uAmb.y);
  vec3 x = toSrgb(clamp(l, 0.0, 1.0));
  if (uAmb.x != 0.0) x /= 1.0 + uAmb.x;
  if (uAmb.z > 0.0) {
    float l0 = dot(BT709, x * x);
    if (l0 > 0.0 && l0 < uAmb.z) x *= pow(uAmb.z / l0, 1.0 / 3.0);
  }
  return clamp(x, 0.0, 1.0);
}
const float HALF_PI = 1.5707963;

// linear and exp end with a slope: bent flat from 0.6 of the reach (no line round the glow); smooth ends flat itself
float fall(float t) {
  t = clamp(t, 0.0, 1.0);
  if (uFalloff > 0.5 && uFalloff < 1.5) return 1.0 - t * t * (3.0 - 2.0 * t);
  float e = clamp((t - 0.6) / 0.4, 0.0, 1.0);
  float end = 1.0 - e * e * (3.0 - 2.0 * e);
  if (uFalloff < 0.5) return (1.0 - t) * end;
  return (exp(-3.0 * t) - 0.0497871) / (1.0 - 0.0497871) * end;
}

// 0..1 rounding offset of this pixel: noise with the dither on, 0.5 (plain rounding) without
float dither() {
  // (kept off 0 and 1: an exact level stays that level despite the float's last bit)
  return uDither > 0.5 ? 0.001 + 0.998 * fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) : 0.5;
}

void main() {
  vec2 p = vPos;
  float x0 = uRect.x, y0 = uRect.y, x1 = uRect.z, y1 = uRect.w;
  float W = x1 - x0, H = y1 - y0, P = 2.0 * (W + H);
  float d = length(p - clamp(p, uRect.xy, uRect.zw));
  float t = d / uReach;
  float k = uStrength * uAmount * fall(t);
  vec3 base = uSeen > 0.5 ? mix(uBase0, uBase1, uMix) : uBase;
  vec3 col = base;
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
    vec3 lin = mix(pow(base, vec3(2.2)), pow(edge, vec3(2.2)), k);
    col = pow(lin, vec3(1.0 / 2.2));
  }
  col *= uAmbient;
  // the background itself lands on an exact 8-bit level (moved by at most half of one, less under the glow): it needs no dither,
  // so A inside primary stays equal to C outside it even where a filter on primary (a blur) averages the dither away
  vec3 bg = base * uAmbient;
  col += (floor(bg * 255.0 + 0.5) / 255.0 - bg) * (1.0 - k);
  if (uOut > 0.5) {
    // the padding's light (L multiplies the board there; Foundry's lighting stays on the map, margin.mjs): at least the scene's
    // ambient (a token in the padding never darker than an unlit spot of the map), at least the glow's brightest channel (so
    // the division stays <= 1), enough that undoing a darkening ambience (luminosity < 0: x 1 / (1 + it)) stays <= 1 too (no
    // clamp, no seam), and enough that the padding's albedo (col / need) stays at most the map's toned colour in daylight
    // (uBase: the flat average, unlit): a token there is lit as bright as the glow looks against that colour. The map source:
    // its colour is uBase x the ambient, need = the ambient.
    float dim = uAmb.x < 0.0 ? max(1.0 + uAmb.x, 0.05) : 1.0;
    float cmax = max(col.r, max(col.g, col.b)), imax = max(uIllum.r, max(uIllum.g, uIllum.b));
    float alb = clamp(max(uBase.r, max(uBase.g, uBase.b)), 1.0 / 255.0, 1.0);
    float need = uForce > 0.5 ? 1.0 : min(1.0, max(max(cmax / dim, cmax / alb), imax));
    // L multiplies an 8-bit board: need is one of its levels (rounded up), so A divides by exactly what L applies
    need = max(ceil(need * 255.0 - 0.001), 1.0) / 255.0;
    if (uOut < 1.5) { gl_FragColor = vec4(vec3(need), 1.0); return; }
    // the dither belongs to what is seen: first the level the board shows (as C and B round it), then the 8-bit value that L's
    // multiply turns into it (need <= 1: every level is reachable). Dithered before the multiply, its rounding undid the dither.
    vec3 shown = floor(col * 255.0 + dither()) / 255.0;
    col = floor(clamp(shown / need, 0.0, 1.0) * 255.0 + 0.5) / 255.0;
    gl_FragColor = vec4(unAmbience(col) * uAlpha, uAlpha);
    return;
  }
  col += (dither() - 0.5) / 255.0;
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
 * The end of the shader for layers A and L, in JS (tests), in 8-bit levels: colour (0..1) is what the padding shall show, need
 * L's multiplier before rounding, n the pixel's dither (0..1; 0.5 without). -> {need (L's level / 255), a (A's level), shown}:
 * L turns A's level into round(a x need) = shown = floor(colour x 255 + n), what layers C and B round colour to.
 */
export function paddingOut(colour, need, n = 0.5) {
  const m = Math.max(Math.ceil(need * 255 - 0.001), 1) / 255;
  const shown = Math.floor(colour * 255 + n);
  return { need: m, a: Math.floor(Math.min(1, shown / 255 / m) * 255 + 0.5), shown };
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
    this.base0 = new Float32Array(3);   // the seen source's background colour: the one faded from, the one shown (sRGB 0..1)
    this.base1 = new Float32Array(3);
    this.t0 = 0;
    this.ms = 0;
    this.has = false;
  }

  /** share of the new bake shown at time now (1: no fade running) */
  share(now = performance.now()) { return smoothShare(now - this.t0, this.ms); }

  /** base: the seen source's background colour ([r, g, b] sRGB 0..1), crossfaded with the edges; omitted: kept */
  set(data, ms = 0, now = performance.now(), base = null) {
    const from = this.from.baseTexture, to = this.to.baseTexture;
    if (this.has && ms > 0) {
      const m = this.share(now), a = from.resource.data, b = to.resource.data;
      if (m >= 1) a.set(b);
      else for (let i = 0; i < a.length; i++) a[i] = Math.round(a[i] + (b[i] - a[i]) * m);
      for (let k = 0; k < 3; k++) this.base0[k] += (this.base1[k] - this.base0[k]) * Math.min(1, m);
      from.update();
      this.t0 = now; this.ms = ms;
    } else { this.ms = 0; if (base) this.base0.set(base); }
    if (base) this.base1.set(base);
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
  constructor(edges, { over = false, beyond = false, light = false } = {}) {
    over ||= beyond;
    const P = PIXI;
    this.over = over;
    this.uniforms = {
      uEdge0: edges?.from ?? P.Texture.WHITE, uEdge1: edges?.to ?? P.Texture.WHITE, uMix: 1,
      uRect: new Float32Array(4), uReach: 1, uRho: 0, uStrength: edges ? 0.7 : 0, uAmount: 0, uFalloff: 1, uDither: 1,
      uAlpha: 1, uBase: new Float32Array(3), uAmbient: new Float32Array([1, 1, 1]),
      uSeen: 0, uBase0: edges?.base0 ?? new Float32Array(3), uBase1: edges?.base1 ?? new Float32Array(3),
      uOut: light ? 1 : 0, uIllum: new Float32Array([1, 1, 1]), uForce: 0,
      uAmb: new Float32Array([0, 0, 0, 0]), uAmbTint: new Float32Array([1, 1, 1])
    };
    this.edges = edges;
    this.shader = P.Shader.from(VERT, FRAG, this.uniforms);
    this.geometry = new P.Geometry().addAttribute("aVertexPosition", new Float32Array(8), 2).addIndex(new Uint16Array(6));
    this.mesh = new P.Mesh(this.geometry, this.shader);
    this.mesh.name = beyond ? "moinens-map-edge-glow-beyond" : over ? "moinens-map-edge-glow-over" : light ? "moinens-map-edge-glow-light" : "moinens-map-edge-glow";
    this.mesh.eventMode = "none";
    this.light = light;
    if (light) {
      // the padding's light: multiplies the board under it (as Foundry's illumination does on the map)
      this.mesh.state.blend = true;
      this.mesh.blendMode = P.BLEND_MODES.MULTIPLY;
      this.uniforms.uDither = 0;
    } else if (beyond) this.mesh.state.blend = false;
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

  /**
   * the map rect and the reach (scene px); layers B, C: everything outside the map, far out; layers A, L: everything outside the
   * map within `bounds` (the canvas rectangle: the whole padding, so the glow has no outer seam), or a ring reach wide without
   */
  setRect(map, reach, bounds = null) {
    const u = this.uniforms;
    u.uRect[0] = map.x; u.uRect[1] = map.y; u.uRect[2] = map.x + map.width; u.uRect[3] = map.y + map.height;
    u.uReach = Math.max(1, reach);
    u.uRho = Math.max(0, Math.min(reach * 0.5, map.width / 2, map.height / 2));
    const far = this.over || bounds ? frameReach(map) : u.uReach;
    this.rects = ringRects(map, far, this.over ? null : bounds);
    const { pos, idx } = ringGeometry(this.rects);
    const g = this.geometry;
    g.getBuffer("aVertexPosition").update(pos);
    g.getIndex().update(idx);
    this.mesh.visible = this.rects.length > 0;
  }

  /**
   * look: {base "#rrggbb", strength, falloff index, dither bool, ambient [r, g, b] 0..1, seen bool (the seen source's base
   * colours), illum [r, g, b] (A, L: the scene's ambient colour), force bool (L: raise to white, global light), amb {v [4],
   * tint [3]} (A: the ambience filter to undo, core.mjs ambienceAt)}
   */
  setLook({ base, strength, falloff, dither, ambient, seen, illum, force, amb }) {
    const u = this.uniforms;
    if (seen !== undefined) {
      u.uSeen = seen ? 1 : 0;
      // layer A always divides by the illumination L gives the padding (both sources: L is always there with A)
      if (!this.over && !this.light) u.uOut = 2;
    }
    if (illum) { u.uIllum[0] = illum[0]; u.uIllum[1] = illum[1]; u.uIllum[2] = illum[2]; }
    if (force !== undefined) u.uForce = force ? 1 : 0;
    if (amb) { u.uAmb.set(amb.v); u.uAmbTint.set(amb.tint); }
    if (base) rgbInto(u.uBase, base);
    if (strength !== undefined) u.uStrength = this.edges ? strength : 0;
    if (falloff !== undefined) u.uFalloff = falloff;
    if (dither !== undefined) u.uDither = dither && !this.light ? 1 : 0;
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
