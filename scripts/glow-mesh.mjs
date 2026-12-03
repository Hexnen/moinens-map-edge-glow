// The edge glow on the board: ONE mesh (4 quads round the map, reach squares wide, clipped to the scene's rect with its
// padding) and a small shader. Per frame it costs only the pixels of that ring: distance to the map, a position on the map's
// perimeter, one read of the baked edge texture (its rows are the blur levels, so the read itself blends near / far), the
// falloff, a mix with the background colour in linear light and 1/255 of dither. Nothing is computed per frame on the CPU.
//
// Layer A (plan §4.2): a child of canvas.primary, under the map (elevation -Infinity, zIndex 1 = just over Foundry's padding
// shade), so lighting, darkness, fog and weather treat it as the background. It is a SIBLING of the level background, never
// its child, so moinens-map-parallax's background filter does not wrap it. Layer B (players over the fog, phase 3) will
// parent the same mesh elsewhere and multiply by the ambient itself (uAmbient is here already, 1 in layer A).
import { EDGE_N, EDGE_ROWS } from "./analyse.mjs";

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
uniform sampler2D uEdge;
uniform vec4 uRect;       // the map on the scene: x0, y0, x1, y1 (scene px)
uniform float uReach;     // scene px
uniform float uRho;       // corner radius of the perimeter walk (scene px)
uniform float uStrength;
uniform float uAmount;    // 0..1: fades the glow in / out (transitions)
uniform float uFalloff;   // 0 linear, 1 smooth, 2 exp
uniform float uDither;    // 0 / 1
uniform vec3 uBase;       // the background colour (sRGB 0..1)
uniform vec3 uAmbient;    // layer B: the ambient colour; layer A: white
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
  float t = d / uReach;
  // rows: 0 near (a trace of the map), 1 middle, 2 far (soft patches); bilinear between row centres blends the levels
  // sqrt: the soft rows take over soon after the edge (a trace of the map only right next to it)
  vec3 edge = texture2D(uEdge, vec2(s / P, (sqrt(clamp(t, 0.0, 1.0)) * 2.0 + 0.5) / 3.0)).rgb;
  float k = uStrength * uAmount * fall(t);
  vec3 lin = mix(pow(uBase, vec3(2.2)), pow(edge, vec3(2.2)), k);
  vec3 col = pow(lin, vec3(1.0 / 2.2)) * uAmbient;
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) / 255.0 * uDither;
  gl_FragColor = vec4(col, 1.0);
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

/** The four bands round `map` (x, y, width, height), `reach` wide, clipped to `bounds`: [[x0, y0, x1, y1], ...] (empty ones dropped). */
export function ringRects(map, reach, bounds) {
  const x0 = map.x, y0 = map.y, x1 = map.x + map.width, y1 = map.y + map.height;
  const bx0 = bounds.x, by0 = bounds.y, bx1 = bounds.x + bounds.width, by1 = bounds.y + bounds.height;
  const clip = ([a, b, c, d]) => [Math.max(a, bx0), Math.max(b, by0), Math.min(c, bx1), Math.min(d, by1)];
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

export class GlowMesh {
  constructor() {
    const P = PIXI;
    this.edge = P.Texture.fromBuffer(new Uint8Array(EDGE_N * EDGE_ROWS * 4), EDGE_N, EDGE_ROWS, {
      scaleMode: P.SCALE_MODES.LINEAR, wrapMode: P.WRAP_MODES.REPEAT, mipmap: P.MIPMAP_MODES.OFF, alphaMode: P.ALPHA_MODES.NPM
    });
    this.uniforms = {
      uEdge: this.edge, uRect: new Float32Array(4), uReach: 1, uRho: 0, uStrength: 0.7, uAmount: 0, uFalloff: 1, uDither: 1,
      uBase: new Float32Array(3), uAmbient: new Float32Array([1, 1, 1])
    };
    this.shader = P.Shader.from(VERT, FRAG, this.uniforms);
    this.geometry = new P.Geometry().addAttribute("aVertexPosition", new Float32Array(8), 2).addIndex(new Uint16Array(6));
    this.mesh = new P.Mesh(this.geometry, this.shader);
    this.mesh.name = "moinens-map-edge-glow";
    this.mesh.state.blend = false;
    // primary's sort: (elevation, sortLayer, sort, zIndex); -Infinity ties with the padding shade, zIndex 1 puts us over it
    // and every real elevation (the level background's included) above us
    this.mesh.elevation = -Infinity;
    this.mesh.sort = -Infinity;
    this.mesh.sortLayer = 0;
    this.mesh.zIndex = 1;
    this.mesh.eventMode = "none";
    this.rects = [];
  }

  /** the baked edge texture (bakeEdge) */
  setEdge(data) {
    const bt = this.edge.baseTexture;
    bt.resource.data = data;
    bt.update();
  }

  /** the map rect, the reach (scene px) and the bounds to clip to (the scene with its padding) */
  setRect(map, reach, bounds) {
    const u = this.uniforms;
    u.uRect[0] = map.x; u.uRect[1] = map.y; u.uRect[2] = map.x + map.width; u.uRect[3] = map.y + map.height;
    u.uReach = Math.max(1, reach);
    u.uRho = Math.max(0, Math.min(reach * 0.5, map.width / 2, map.height / 2));
    this.rects = ringRects(map, reach, bounds);
    const { pos, idx } = ringGeometry(this.rects);
    const g = this.geometry;
    g.getBuffer("aVertexPosition").update(pos);
    g.getIndex().update(idx);
    this.mesh.visible = this.rects.length > 0;
  }

  /** look: {base "#rrggbb", strength, falloff index, dither bool} */
  setLook({ base, strength, falloff, dither }) {
    const u = this.uniforms;
    if (base) rgbInto(u.uBase, base);
    if (strength !== undefined) u.uStrength = strength;
    if (falloff !== undefined) u.uFalloff = falloff;
    if (dither !== undefined) u.uDither = dither ? 1 : 0;
  }

  set amount(v) { this.uniforms.uAmount = v; }
  get amount() { return this.uniforms.uAmount; }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    try {
      this.mesh.parent?.removeChild(this.mesh);
      this.mesh.destroy();
      this.geometry.destroy();
      this.shader.destroy();
      this.edge.destroy(true);
    } catch (e) { console.warn("moinens-map-edge-glow | glow mesh destroy", e); }
  }
}
