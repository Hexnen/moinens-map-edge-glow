// Pure analysis of a map's small read (RGBA bytes from the GPU reader) and the edge glow's bake (no Foundry, no PIXI):
//   analyse(pix)                      -> {w, h, trim, palette, mean}: the map without its border bars, its telling colours
//                                        and its mean light (the flat modes)
//   edgesOf(pix, trim, depth)         -> {top, right, bottom, left}: linear-light colours of the band along each side
//   bakeEdge(edges, W, H, opts)       -> Uint8Array RGBA N x 3: the glow's edge texture (the perimeter clockwise from the
//                                        top-left corner, rows = blur levels near / middle / far), toned for a background
//   perimeterAt(s, W, H)              -> {side, f}: where a perimeter position lies (the bake's and the shader's map)
import { suggest, mean, borderTrim, edgeStrips, toOklab, fromOklab, tone, srgbToLinear, linearToSrgb } from "./shared/color/index.mjs";

/** texels round the perimeter, blur levels (rows), segments a side read from the map */
export const EDGE_N = 512, EDGE_ROWS = 3, SEGMENTS = 128;

/** the part `rect` {x0, y0, x1, y1} of an RGBA picture as its own picture */
export function crop(data, w, h, rect) {
  const x0 = Math.max(0, rect.x0 | 0), y0 = Math.max(0, rect.y0 | 0), x1 = Math.min(w, rect.x1 | 0), y1 = Math.min(h, rect.y1 | 0);
  const cw = Math.max(0, x1 - x0), ch = Math.max(0, y1 - y0);
  if (x0 === 0 && y0 === 0 && cw === w && ch === h) return { data, w, h };
  const out = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y++) out.set(data.subarray((((y + y0) * w) + x0) * 4, (((y + y0) * w) + x1) * 4), y * cw * 4);
  return { data: out, w: cw, h: ch };
}

/**
 * The flat-mode analysis: border bars trimmed (black / white / clear rows and columns, at most 15 % a side), then the telling
 * colours (linear-light bins, near-black and near-white demoted) and the mean light of what is left. -> {w, h, trim,
 * palette: [{lab, hex, share}], mean: {lab, hex} | null}. {palette: false}: the palette left empty (the mean costs far less).
 */
export function analyse({ data, w, h }, { palette: withPalette = true } = {}) {
  const trim = borderTrim(data, w, h);
  const c = crop(data, w, h, trim);
  // (palette false: the mean only, for continuous live reads of the glow, whose background is the average colour)
  const palette = withPalette ? suggest(c.data, c.w, c.h, { count: 3, average: "linear", extremes: "demote" }).map((p) => ({ lab: p.lab, hex: p.hex, share: p.share })) : [];
  const m = mean(c.data, c.w, c.h, { space: "linear" });
  return { w, h, trim, palette, mean: m ? { lab: m.lab, hex: m.hex } : null };
}

/** one side's segments as linear light: Float32Array 3 a segment, NaN where nothing was opaque */
function sideLinear(list) {
  const out = new Float32Array(list.length * 3);
  list.forEach((m, i) => {
    for (let k = 0; k < 3; k++) out[i * 3 + k] = m ? srgbToLinear(m.rgb[k] / 255) : NaN;
  });
  return out;
}

/** The band colours along each side (depth = share of the shorter side), linear light; top / bottom left to right, left / right top to bottom. */
export function edgesOf({ data, w, h }, trim, depth) {
  const s = edgeStrips(data, w, h, { depth, segments: SEGMENTS, rect: trim, space: "linear" });
  return { top: sideLinear(s.top), right: sideLinear(s.right), bottom: sideLinear(s.bottom), left: sideLinear(s.left) };
}

/**
 * Where perimeter position s (0..P, P = 2(W + H), clockwise from the top-left corner) lies: side and the fraction along the
 * side in the strips' own direction (top / bottom left to right, left / right top to bottom).
 */
export function perimeterAt(s, W, H) {
  const P = 2 * (W + H);
  let u = ((s % P) + P) % P;
  if (u < W) return { side: "top", f: u / W };
  u -= W;
  if (u < H) return { side: "right", f: u / H };
  u -= H;
  if (u < W) return { side: "bottom", f: 1 - u / W };
  u -= W;
  return { side: "left", f: 1 - u / H };
}

/** a side's colour at fraction f (linear interpolation between segment centres; NaN when both neighbours are empty) */
function sideAt(arr, f, out) {
  const n = arr.length / 3, x = Math.min(n - 1, Math.max(0, f * n - 0.5)), i = Math.floor(x), j = Math.min(n - 1, i + 1), t = x - i;
  for (let k = 0; k < 3; k++) {
    const a = arr[i * 3 + k], b = arr[j * 3 + k];
    out[k] = Number.isNaN(a) ? b : Number.isNaN(b) ? a : a + (b - a) * t;
  }
  return out;
}

/** fill NaN texels from the nearest filled one round the loop; false when nothing is filled */
function fillGaps(buf, n) {
  const ok = (i) => !Number.isNaN(buf[i * 3]);
  let first = -1;
  for (let i = 0; i < n; i++) if (ok(i)) { first = i; break; }
  if (first < 0) return false;
  for (let step = 0, i = first, last = first; step < n; step++, i = (i + 1) % n) {
    if (ok(i)) last = i; else for (let k = 0; k < 3; k++) buf[i * 3 + k] = buf[last * 3 + k];
  }
  return true;
}

/** circular box blur (3 passes ~ a Gaussian of sigma ~ r) of an n x 3 buffer, in place */
export function blurLoop(buf, n, r) {
  r = Math.max(0, Math.min(Math.floor((n - 1) / 2), Math.round(r)));
  if (!r) return buf;
  const tmp = new Float32Array(buf.length), win = 2 * r + 1;
  for (let pass = 0; pass < 3; pass++) {
    for (let k = 0; k < 3; k++) {
      let s = 0;
      for (let d = -r; d <= r; d++) s += buf[(((d % n) + n) % n) * 3 + k];
      for (let i = 0; i < n; i++) {
        tmp[i * 3 + k] = s / win;
        s += buf[((i + r + 1) % n) * 3 + k] - buf[(((i - r) % n + n) % n) * 3 + k];
      }
    }
    buf.set(tmp);
  }
  return buf;
}

/**
 * blur radii of the three rows (texels of EDGE_N): near the map a trace of its structure, far away soft patches. (First live
 * clips, 2026-12-03: 0.006 / 0.03 / 0.1 left the near row's detail streaking far out and fanning from the corners on busy
 * edges; now about twice as wide, and the shader reaches the far rows sooner.)
 */
export function blurRadii(blur, n = EDGE_N) {
  const b = Math.min(1, Math.max(0, blur));
  return [n * 0.012 * b, n * 0.055 * b, n * 0.16 * b].map((r) => Math.round(r));
}

/**
 * The edge texture. edges = edgesOf(...); W, H = the map's size on the scene (its aspect sets the perimeter positions);
 * opts {blur, sides, saturation, lMin, lMax}. -> Uint8Array RGBA of EDGE_N x EDGE_ROWS (sRGB, alpha 255), null when no edge
 * pixel was opaque. "separate" sides: one colour a side (the four bars of a hardware edge light), no blur along the edge.
 */
export function bakeEdge(edges, W, H, { blur = 0.6, sides = "continuous", saturation = 1.1, lMin = 0.06, lMax = 0.4 } = {}, n = EDGE_N) {
  const base = new Float32Array(n * 3), px = [0, 0, 0];
  const P = 2 * (W + H);
  if (sides === "separate") {
    const avg = {};
    for (const side of ["top", "right", "bottom", "left"]) {
      const a = edges[side], s = [0, 0, 0];
      let c = 0;
      for (let i = 0; i < a.length / 3; i++) if (!Number.isNaN(a[i * 3])) { for (let k = 0; k < 3; k++) s[k] += a[i * 3 + k]; c++; }
      avg[side] = c ? s.map((v) => v / c) : [NaN, NaN, NaN];
    }
    for (let i = 0; i < n; i++) { const { side } = perimeterAt(((i + 0.5) / n) * P, W, H); base.set(avg[side], i * 3); }
  } else {
    for (let i = 0; i < n; i++) {
      const { side, f } = perimeterAt(((i + 0.5) / n) * P, W, H);
      base.set(sideAt(edges[side], f, px), i * 3);
    }
  }
  if (!fillGaps(base, n)) return null;
  const radii = sides === "separate" ? [0, 0, 0] : blurRadii(blur, n);
  const out = new Uint8Array(n * EDGE_ROWS * 4);
  const cap = 0.11 * Math.max(1, saturation);
  for (let row = 0; row < EDGE_ROWS; row++) {
    const buf = blurLoop(Float32Array.from(base), n, radii[row]);
    for (let i = 0; i < n; i++) {
      const rgb = [0, 1, 2].map((k) => 255 * linearToSrgb(Math.max(0, buf[i * 3 + k])));
      const t = fromOklab(tone(toOklab(rgb), { lMin, lMax, sat: saturation, chroma: cap }));
      const o = (row * n + i) * 4;
      for (let k = 0; k < 3; k++) out[o + k] = Math.max(0, Math.min(255, Math.round(t[k])));
      out[o + 3] = 255;
    }
  }
  return out;
}
