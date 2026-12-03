// moinen-color: the library's one GPU adapter (Foundry / PIXI 7). Reads a PIXI texture back as small RGBA bytes for the pure
// functions (suggest, mean, borderTrim, edgeStrips): the texture is box-filtered down ON THE GPU into a small RenderTexture
// (a chain of passes of at most 4x each, every pass a box filter of bilinear taps, so a 8k map is averaged, not point-sampled,
// and the texture cache stays coherent) and read with
// renderer.extract.pixels (WebGL readback: no "tainted canvas", whatever host the picture came from; unpremultiplied).
// Nothing runs at import: the PIXI globals are touched only inside the functions, so node and workers can import the index.
//   readSize(w, h, maxSide)                 -> {w, h}: the read size (aspect kept, the longer side <= maxSide, never upscaled)
//   readTaps(srcPx, dstPx)                  -> {n, step}: bilinear taps per axis and their spacing in source texels
//   readTexture(texture, {maxSide, renderer, frame, cache, opaque}) -> {data, w, h} (Uint8Array RGBA, row 0 = top) or null
//                                           opaque: the texture's alpha is not a coverage (a copy of the screen): every pixel
//                                           is read as opaque (alpha 255, the colour as stored)
//   readTextureAsync(texture, {maxSide, renderer, frame, opaque}) -> Promise of the same: the same reduction, then the read back
//                                           through a pixel buffer and a fence (WebGL2), picked up a frame or two later, so the
//                                           page never waits for the GPU (a synchronous read back costs ~5 ms of round trip
//                                           in Chrome); without WebGL2 fences it is readTexture (no cache)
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
uniform float uOpaque;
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
  s /= max(n, 1.0);
  gl_FragColor = uOpaque > 0.5 ? vec4(s.rgb, 1.0) : s;
}`;

let reader = null;          // {mesh, shader} built on the first read, reused
const CACHE = new WeakMap(); // baseTexture -> Map(key -> {data, w, h})

function readerOf() {
  if (reader && !reader.mesh.destroyed) return reader;
  const P = globalThis.PIXI;
  const geometry = new P.Geometry().addAttribute("aVertexPosition", [0, 0, 1, 0, 1, 1, 0, 1], 2).addIndex([0, 1, 2, 0, 2, 3]);
  const shader = P.Shader.from(VERT, FRAG, { uSampler: P.Texture.EMPTY, uFrame: new Float32Array(4), uStep: new Float32Array(2), uN: new Float32Array(2), uOut: new Float32Array(2), uOpaque: 0 });
  const mesh = new P.Mesh(geometry, shader);
  mesh.state.blend = false;
  reader = { mesh, shader, geometry };
  return reader;
}

/** what a read is asked: {P, r (renderer), bt, f (frame), key} or null when there is nothing to read */
function ask(texture, maxSide, renderer, frame, opaque = false) {
  const P = globalThis.PIXI;
  const r = renderer ?? globalThis.canvas?.app?.renderer;
  const bt = texture?.baseTexture;
  if (!P || !r || !bt || !bt.valid || texture === P.Texture.EMPTY) return null;
  const f = frame ?? texture.frame;
  if (!(f?.width > 0 && f?.height > 0)) return null;
  return { P, r, bt, f, opaque: !!opaque, key: `${maxSide}|${f.x},${f.y},${f.width},${f.height}${opaque ? "|o" : ""}` };
}

/**
 * The reduction chain (see the header): draws `texture` (part f) down to at most maxSide into small RenderTextures and hands
 * the last one to take(rt, w, h) (its result is returned); every other target is freed; the last one too unless take returns
 * keep: true in {keep, value}.
 */
function reduce({ P, r, bt, f, opaque }, texture, maxSide, take) {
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
      u.uOpaque = opaque ? 1 : 0;   // the first pass makes it opaque; the later ones average opaque texels
      const rt = P.RenderTexture.create({ width: nw, height: nh });
      temps.push(rt);
      r.render(mesh, { renderTexture: rt, clear: true });
      if (last) {
        const t = take(rt, w, h);
        if (t?.keep) temps.pop();
        out = t?.value ?? null;
        break;
      }
      src = rt; sf = rt.frame; sw = nw; sh = nh;
    }
  } finally {
    u.uSampler = P.Texture.EMPTY;   // hold no reference to the read picture
    for (const rt of temps) rt.destroy(true);
  }
  return out;
}

/**
 * A texture's pixels, box-filtered on the GPU to at most maxSide on the longer side. `frame` ({x, y, width, height} in the
 * texture's px) reads a part; default the texture's own frame. Cached per baseTexture (cache: false for a video frame).
 * opaque: alpha ignored, every pixel read as opaque with its stored colour (a copy of the screen, whose alpha is not coverage).
 * renderer: default the board's (canvas.app.renderer). -> {data: Uint8Array RGBA unpremultiplied, w, h}, null when the
 * texture is not ready or no renderer is around.
 */
export function readTexture(texture, { maxSide = READ.maxSide, renderer = null, frame = null, cache = true, opaque = false } = {}) {
  const a = ask(texture, maxSide, renderer, frame, opaque);
  if (!a) return null;
  const { r, bt, key } = a;
  const hit = cache ? CACHE.get(bt)?.get(key) : null;
  if (hit) return hit;
  const out = reduce(a, texture, maxSide, (rt, w, h) => ({ value: { data: r.extract.pixels(rt), w, h } }));
  if (cache) {
    let m = CACHE.get(bt);
    if (!m) CACHE.set(bt, (m = new Map()));
    m.set(key, out);
  }
  return out;
}

/** RGBA bytes read straight from the GPU (premultiplied) -> unpremultiplied, in place (as PIXI's extract does) */
export function unpremultiply(data) {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 0 || a === 255) continue;
    const k = 255 / a;
    data[i] = Math.min(255, Math.round(data[i] * k));
    data[i + 1] = Math.min(255, Math.round(data[i + 1] * k));
    data[i + 2] = Math.min(255, Math.round(data[i + 2] * k));
  }
  return data;
}

/**
 * the next look at a fence: a short timer, not an animation frame (a fence is not tied to drawing, and a page whose frames are
 * throttled - a hidden pane - must still finish its reads)
 */
const later = (fn) => setTimeout(fn, 8);

/**
 * readTexture without waiting for the GPU: the reduction is drawn now, its last target is read into a pixel buffer behind a
 * fence, and the bytes are taken when the fence has passed (usually the next frame). Never cached (it is for pictures that
 * change: a video, the map with its tiles). The texture may change or go meanwhile: the pixels are those of the moment of the
 * call. -> Promise<{data, w, h} | null> (null: nothing to read, the context lost). Without WebGL2 fences: readTexture.
 */
export function readTextureAsync(texture, { maxSide = READ.maxSide, renderer = null, frame = null, opaque = false } = {}) {
  const a = ask(texture, maxSide, renderer, frame, opaque);
  if (!a) return Promise.resolve(null);
  const gl = a.r.gl;
  if (!gl || typeof gl.fenceSync !== "function" || typeof gl.getBufferSubData !== "function" || gl.PIXEL_PACK_BUFFER === undefined) {
    return Promise.resolve(readTexture(texture, { maxSide, renderer: a.r, frame, cache: false, opaque }));
  }
  let job = null;
  try {
    job = reduce(a, texture, maxSide, (rt, w, h) => {
      a.r.renderTexture.bind(rt);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      return { keep: true, value: { rt, buf, sync, w, h } };
    });
  } catch (e) { return Promise.reject(e); }
  if (!job) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (value) => {
      try { gl.deleteSync(job.sync); gl.deleteBuffer(job.buf); job.rt.destroy(true); } catch { /* gone with the context */ }
      resolve(value);
    };
    const look = () => {
      try {
        if (gl.isContextLost?.()) return done(null);
        const st = gl.clientWaitSync(job.sync, 0, 0);
        if (st === gl.TIMEOUT_EXPIRED) return later(look);
        if (st === gl.WAIT_FAILED) return done(null);
        const data = new Uint8Array(job.w * job.h * 4);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, job.buf);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        done({ data: unpremultiply(data), w: job.w, h: job.h });
      } catch (e) { console.warn("moinen-color | readTextureAsync", e); done(null); }
    };
    later(look);
  });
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
