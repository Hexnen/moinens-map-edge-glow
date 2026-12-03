// moinen-color: the library's one GPU adapter (Foundry / PIXI 7). Reads a PIXI texture back as small RGBA bytes for the pure
// functions (suggest, mean, borderTrim, edgeStrips): the texture is box-filtered down ON THE GPU into a small RenderTexture
// (a chain of passes of at most 4x each, every pass a box filter of bilinear taps, so a 8k map is averaged, not point-sampled,
// and the texture cache stays coherent) and read with
// renderer.extract.pixels (WebGL readback: no "tainted canvas", whatever host the picture came from; unpremultiplied).
// Nothing runs at import: the PIXI globals are touched only inside the functions, so node and workers can import the index.
//   readSize(w, h, maxSide)                 -> {w, h}: the read size (aspect kept, the longer side <= maxSide, never upscaled)
//   readTaps(srcPx, dstPx)                  -> {n, step}: bilinear taps per axis and their spacing in source texels
//   readTexture(texture, {maxSide, renderer, frame, cache}) -> {data, w, h} (Uint8Array RGBA, row 0 = top) or null
//   forgetTexture(texture)                  drop a cached read (a video frame moved on, the picture was replaced)
//   disposeReader()                         free the reader's shader and quad (a module tearing down for good)

/** readTexture()'s defaults: 128 px on the longer side (the flat-colour read); max 16 taps per axis; at most a 4x reduction a pass */
export const READ = Object.freeze({ maxSide: 128, maxTaps: 16, passStep: 4 });

/** The read size of a w x h picture: the aspect kept, the longer side at most maxSide, never upscaled, at least 1 x 1. */
export function readSize(w, h, maxSide = READ.maxSide) {
  w = Math.max(1, Math.round(w) || 1); h = Math.max(1, Math.round(h) || 1);
  const k = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/**
 * The taps of one axis: an output pixel covers srcPx / dstPx source texels; bilinear taps 2 texels apart each average a 2 x 2
 * block, so ceil(footprint / 2) taps (capped at maxTaps) spaced footprint / n apart cover it evenly.
 */
export function readTaps(srcPx, dstPx, maxTaps = READ.maxTaps) {
  const foot = Math.max(1, srcPx / Math.max(1, dstPx));
  const n = Math.max(1, Math.min(maxTaps, Math.ceil(foot / 2)));
  return { n, step: foot / n };
}

const VERT = `
attribute vec2 aVertexPosition;
uniform mat3 projectionMatrix;
uniform vec2 uOut;
varying vec2 vUv;
void main() {
  vUv = aVertexPosition;
  gl_Position = vec4((projectionMatrix * vec3(aVertexPosition * uOut, 1.0)).xy, 0.0, 1.0);
}`;
const FRAG = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uSampler;
uniform vec4 uFrame;
uniform vec2 uStep;
uniform vec2 uN;
void main() {
  vec2 c = uFrame.xy + vUv * (uFrame.zw - uFrame.xy);
  vec4 s = vec4(0.0);
  float n = 0.0;
  for (int j = 0; j < ${READ.maxTaps}; j++) {
    if (float(j) >= uN.y) break;
    for (int i = 0; i < ${READ.maxTaps}; i++) {
      if (float(i) >= uN.x) break;
      s += texture2D(uSampler, c + (vec2(float(i), float(j)) - (uN - 1.0) * 0.5) * uStep);
      n += 1.0;
    }
  }
  gl_FragColor = s / max(n, 1.0);
}`;

let reader = null;          // {mesh, shader} built on the first read, reused
const CACHE = new WeakMap(); // baseTexture -> Map(key -> {data, w, h})

function readerOf() {
  if (reader && !reader.mesh.destroyed) return reader;
  const P = globalThis.PIXI;
  const geometry = new P.Geometry().addAttribute("aVertexPosition", [0, 0, 1, 0, 1, 1, 0, 1], 2).addIndex([0, 1, 2, 0, 2, 3]);
  const shader = P.Shader.from(VERT, FRAG, { uSampler: P.Texture.EMPTY, uFrame: new Float32Array(4), uStep: new Float32Array(2), uN: new Float32Array(2), uOut: new Float32Array(2) });
  const mesh = new P.Mesh(geometry, shader);
  mesh.state.blend = false;
  reader = { mesh, shader, geometry };
  return reader;
}

/**
 * A texture's pixels, box-filtered on the GPU to at most maxSide on the longer side. `frame` ({x, y, width, height} in the
 * texture's px) reads a part; default the texture's own frame. Cached per baseTexture (cache: false for a video frame).
 * renderer: default the board's (canvas.app.renderer). -> {data: Uint8Array RGBA unpremultiplied, w, h}, null when the
 * texture is not ready or no renderer is around.
 */
export function readTexture(texture, { maxSide = READ.maxSide, renderer = null, frame = null, cache = true } = {}) {
  const P = globalThis.PIXI;
  const r = renderer ?? globalThis.canvas?.app?.renderer;
  const bt = texture?.baseTexture;
  if (!P || !r || !bt || !bt.valid || texture === P.Texture.EMPTY) return null;
  const f = frame ?? texture.frame;
  if (!(f?.width > 0 && f?.height > 0)) return null;
  const key = `${maxSide}|${f.x},${f.y},${f.width},${f.height}`;
  const hit = cache ? CACHE.get(bt)?.get(key) : null;
  if (hit) return hit;
  const res = bt.resolution || 1;
  const { w, h } = readSize(f.width * res, f.height * res, maxSide);
  const { mesh, shader } = readerOf();
  const u = shader.uniforms;
  const temps = [];
  let out = null;
  try {
    // a reduction chain: at most a 4x step a pass (2 x 2 bilinear taps, neighbouring outputs read neighbouring texels), so a
    // huge map is never sampled sparsely in one pass (one 26x pass over a 5k x 6k map cost 37 ms of GPU; the chain ~2 ms)
    let src = texture, sf = f, sw = f.width * res, sh = f.height * res;
    for (;;) {
      const last = sw / w <= READ.passStep && sh / h <= READ.passStep;
      const nw = last ? w : Math.max(w, Math.ceil(sw / READ.passStep)), nh = last ? h : Math.max(h, Math.ceil(sh / READ.passStep));
      const sb = src.baseTexture, sr = sb.resolution || 1;
      const tx = readTaps(sw, nw), ty = readTaps(sh, nh);
      u.uSampler = src;
      u.uFrame[0] = sf.x / sb.width; u.uFrame[1] = sf.y / sb.height;
      u.uFrame[2] = (sf.x + sf.width) / sb.width; u.uFrame[3] = (sf.y + sf.height) / sb.height;
      u.uStep[0] = tx.step / (sb.width * sr); u.uStep[1] = ty.step / (sb.height * sr);
      u.uN[0] = tx.n; u.uN[1] = ty.n;
      u.uOut[0] = nw; u.uOut[1] = nh;
      const rt = P.RenderTexture.create({ width: nw, height: nh });
      temps.push(rt);
      r.render(mesh, { renderTexture: rt, clear: true });
      if (last) { out = { data: r.extract.pixels(rt), w, h }; break; }
      src = rt; sf = rt.frame; sw = nw; sh = nh;
    }
  } finally {
    u.uSampler = P.Texture.EMPTY;   // hold no reference to the read picture
    for (const rt of temps) rt.destroy(true);
  }
  if (cache) {
    let m = CACHE.get(bt);
    if (!m) CACHE.set(bt, (m = new Map()));
    m.set(key, out);
  }
  return out;
}

/** Forget the cached reads of a texture (all sizes and frames). */
export function forgetTexture(texture) {
  const bt = texture?.baseTexture ?? texture;
  if (bt) CACHE.delete(bt);
}

/** Free the reader's GPU objects (they are built again on the next read). */
export function disposeReader() {
  if (!reader) return;
  try { reader.mesh.destroy(); reader.geometry.destroy(); reader.shader.destroy(); } catch { /* already gone with the context */ }
  reader = null;
}
