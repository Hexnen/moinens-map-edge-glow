// moinen-color: statistics over a picture's RGBA bytes (row-major, 4 bytes a pixel, unpremultiplied as getImageData gives them).
//   sampleAt(data, w, h, x, y, r)        -> "#rrggbb" mean of the opaque pixels round (x, y), "" on a transparent spot
//   mean(data, w, h, opts)               -> {rgb, lab, hex, weight} or null: the mean colour (linear light by default; "oklab":
//                                           the perceptual mean, as dark or light as the pixels look)
//   meanLab(labs, opts)                  -> OKLab or null: the perceptual mean of colours, optionally trimmed by lightness (a
//                                           few lamps on a dark edge, a few shadows on a bright one do not set it; trim 0.5: the median)
//   edgeBand(data, w, h, band)           -> a copy where opaque pixels farther than `band` px from the outline are cleared
//   borderTrim(data, w, h, opts)         -> {x0, y0, x1, y1}: the picture without its black / white / clear border bars
//   edgeStrips(data, w, h, opts)         -> {top, right, bottom, left}: the mean colour of each segment of a band along each side
import { toOklab, fromOklab, linearToOklab, hex, lin255, linearToSrgb } from "./space.mjs";
import { SAMPLE } from "./palette.mjs";

/** The colour under a click: the mean of the opaque pixels in a (2r+1)^2 patch round (x, y), "" where all are clear. */
export function sampleAt(data, w, h, x, y, r = 2, { alpha = SAMPLE.alpha } = {}) {
  x = Math.round(x); y = Math.round(y);
  if (!data || x < 0 || y < 0 || x >= w || y >= h) return "";
  let R = 0, G = 0, B = 0, n = 0;
  for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r); j++) for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) {
    const k = (j * w + i) * 4;
    if (data[k + 3] < alpha) continue;
    R += data[k]; G += data[k + 1]; B += data[k + 2]; n++;
  }
  return n ? hex([R / n, G / n, B / n]) : "";
}

let LIN = null;
const linOf = () => (LIN ??= Float64Array.from({ length: 256 }, (_, i) => lin255(i)));
const fromLinear = (v) => 255 * linearToSrgb(v);

/**
 * The mean colour of the pixels with alpha >= alphaMin (within `rect` {x0, y0, x1, y1}, default the whole picture).
 * space: "linear" (the true mean of the light, the default), "srgb" (a plain mean of the bytes) or "oklab" (the perceptual
 * mean: each pixel's OKLab averaged, so a few bright pixels lift it as much as they look, not as much light as they give;
 * rgb clamped into 0..255, lab the mean itself); weight: "none" (each pixel
 * counts once) or "alpha" (by alpha / 255). -> {rgb: [r, g, b] 0..255 floats, lab, hex, weight: the summed weight}, null when
 * no pixel counts. ("srgb" + "alpha" over the whole picture is ai-gen's coin meanColor, operation for operation.)
 */
export function mean(data, w, h, { alphaMin = SAMPLE.alpha, space = "linear", weight = "none", rect = null } = {}) {
  if (!data) return null;
  const lab = space === "oklab", L = space === "linear" || lab ? linOf() : null, byAlpha = weight === "alpha";
  let ar = 0, ag = 0, ab = 0, aw = 0;
  const t = [0, 0, 0];
  const add = (i) => {
    if (data[i + 3] < alphaMin) return;
    const a = byAlpha ? data[i + 3] / 255 : 1;
    if (lab) { t[0] = L[data[i]]; t[1] = L[data[i + 1]]; t[2] = L[data[i + 2]]; const o = linearToOklab(t); ar += o[0] * a; ag += o[1] * a; ab += o[2] * a; }
    else if (L) { ar += L[data[i]] * a; ag += L[data[i + 1]] * a; ab += L[data[i + 2]] * a; }
    else { ar += data[i] * a; ag += data[i + 1] * a; ab += data[i + 2] * a; }
    aw += a;
  };
  if (rect) {
    const x0 = Math.max(0, rect.x0 | 0), y0 = Math.max(0, rect.y0 | 0), x1 = Math.min(w, rect.x1 | 0), y1 = Math.min(h, rect.y1 | 0);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) add((y * w + x) * 4);
  } else {
    const n = Math.min(data.length ?? 0, w * h * 4);
    for (let i = 0; i + 3 < n; i += 4) add(i);
  }
  if (!(aw > 0)) return null;
  if (lab) {
    const m = [ar / aw, ag / aw, ab / aw], rgb = fromOklab(m).map((c) => Math.min(255, Math.max(0, c)));
    return { rgb, lab: m, hex: hex(rgb), weight: aw };
  }
  const rgb = L ? [fromLinear(ar / aw), fromLinear(ag / aw), fromLinear(ab / aw)] : [ar / aw, ag / aw, ab / aw];
  return { rgb, lab: toOklab(rgb), hex: hex(rgb), weight: aw };
}

/**
 * The edge band of a picture: a copy of its RGBA bytes where every opaque pixel (alpha >= 128) farther than `band` px from the
 * outline (a clear pixel or the picture's border) is made clear. Chamfer distance (3-4), two passes. (ai-gen's coin edgeBand.)
 */
export function edgeBand(rgba, w, h, band) {
  const n = w * h, d = new Float32Array(n), out = new Uint8ClampedArray(rgba.length);
  out.set(rgba.subarray ? rgba.subarray(0, n * 4) : rgba.slice(0, n * 4));
  const BIG = 1e9;
  for (let i = 0; i < n; i++) d[i] = rgba[i * 4 + 3] >= 128 ? BIG : 0;
  // outside the picture is clear: a border pixel is 1 px (3 units) from it
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? -3 : d[y * w + x]);
  const relax = (i, x, y, dx, dy, c) => { const v = at(x + dx, y + dy) + c; if (v < d[i]) d[i] = v; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!d[i]) continue;
    relax(i, x, y, -1, 0, 3); relax(i, x, y, 0, -1, 3); relax(i, x, y, -1, -1, 4); relax(i, x, y, 1, -1, 4);
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    if (!d[i]) continue;
    relax(i, x, y, 1, 0, 3); relax(i, x, y, 0, 1, 3); relax(i, x, y, 1, 1, 4); relax(i, x, y, -1, 1, 4);
  }
  const lim = Math.max(1, band) * 3;
  for (let i = 0; i < n; i++) if (d[i] > lim) out[i * 4 + 3] = 0;
  return out;
}

/** OKLab lightness of one pixel (the L row of toOklab, from the byte LUT) */
function lightness(L, r, g, b) {
  const R = L[r], G = L[g], B = L[b];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
}

/**
 * Black-border detection (as Hyperion's): the rows and columns at the picture's sides that are border bars, i.e. at least
 * `share` of their pixels clear (alpha < alphaMin), near black (OKLab L < dark; 0.2 ~ sRGB byte 20, a JPEG's black) or, with
 * white, near white (L > light; 0.97 ~ byte 247).
 * At most maxFrac of each side is cut; a picture that is border all over is left whole.
 * -> {x0, y0, x1, y1} (x1, y1 exclusive), the rectangle to read.
 */
export function borderTrim(data, w, h, { dark = 0.2, light = 0.97, white = true, alphaMin = SAMPLE.alpha, share = 0.98, maxFrac = 0.15 } = {}) {
  const full = { x0: 0, y0: 0, x1: w, y1: h };
  if (!data || w < 3 || h < 3) return full;
  const L = linOf();
  const blank = new Uint8Array(w * h);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    if (data[i + 3] < alphaMin) { blank[p] = 1; continue; }
    const v = lightness(L, data[i], data[i + 1], data[i + 2]);
    blank[p] = v < dark || (white && v > light) ? 1 : 0;
  }
  const rowBlank = (y, x0, x1) => { let k = 0; for (let x = x0; x < x1; x++) k += blank[y * w + x]; return k >= share * (x1 - x0); };
  const colBlank = (x, y0, y1) => { let k = 0; for (let y = y0; y < y1; y++) k += blank[y * w + x]; return k >= share * (y1 - y0); };
  const maxY = Math.floor(h * maxFrac), maxX = Math.floor(w * maxFrac);
  let y0 = 0, y1 = h, x0 = 0, x1 = w;
  while (y0 < maxY && rowBlank(y0, 0, w)) y0++;
  while (h - y1 < maxY && rowBlank(y1 - 1, 0, w)) y1--;
  while (x0 < maxX && colBlank(x0, y0, y1)) x0++;
  while (w - x1 < maxX && colBlank(x1 - 1, y0, y1)) x1--;
  return { x0, y0, x1, y1 };
}

/**
 * The colours of the bands along the sides (the CPU form of an edge glow; previews and tests): each side split into `segments`
 * equal parts, each part's mean (mean(), default linear light) over a band `depth` deep into the picture (a share of the
 * shorter side of `rect`, at least 1 px). -> {top, right, bottom, left}: arrays of mean() results (null = nothing opaque),
 * top and bottom left to right, left and right top to bottom.
 */
export function edgeStrips(data, w, h, { depth = 0.06, segments = 16, rect = null, alphaMin = SAMPLE.alpha, space = "linear" } = {}) {
  const R = rect ?? { x0: 0, y0: 0, x1: w, y1: h };
  const rw = R.x1 - R.x0, rh = R.y1 - R.y0, n = Math.max(1, segments | 0);
  const d = Math.max(1, Math.round(depth * Math.min(rw, rh)));
  const cut = (a, b, i) => Math.round(a + ((b - a) * i) / n);
  const side = (horizontal, at0, at1) => Array.from({ length: n }, (_, i) => mean(data, w, h, { alphaMin, space,
    rect: horizontal ? { x0: cut(R.x0, R.x1, i), x1: Math.max(cut(R.x0, R.x1, i) + 1, cut(R.x0, R.x1, i + 1)), y0: at0, y1: at1 }
      : { y0: cut(R.y0, R.y1, i), y1: Math.max(cut(R.y0, R.y1, i) + 1, cut(R.y0, R.y1, i + 1)), x0: at0, x1: at1 } }));
  return {
    top: side(true, R.y0, R.y0 + d),
    bottom: side(true, R.y1 - d, R.y1),
    left: side(false, R.x0, R.x0 + d),
    right: side(false, R.x1 - d, R.x1)
  };
}

/**
 * The perceptual mean of colours (OKLab [L, a, b] each): the share `trim` of the darkest and the same share of the lightest (by
 * L) left out, the rest averaged in OKLab (lightness, and hue and colourfulness with it). trim 0: the plain OKLab mean; 0.5 (or
 * more): the median by lightness (the middle one, or the mean of the middle two). weights (optional, >= 0, one a colour): each
 * colour counts that much, the trim cut by summed weight. -> OKLab, null when nothing counts.
 */
export function meanLab(labs, { trim = 0, weights = null } = {}) {
  const idx = [];
  for (let i = 0; i < labs.length; i++) if (labs[i] && Number.isFinite(labs[i][0]) && (!weights || weights[i] > 0)) idx.push(i);
  if (!idx.length) return null;
  const wOf = (i) => (weights ? weights[i] : 1);
  const tr = Math.min(0.5, Math.max(0, trim));
  if (tr > 0) idx.sort((x, y) => labs[x][0] - labs[y][0]);
  let total = 0;
  for (const i of idx) total += wOf(i);
  // each colour covers [c0, c1) of the summed weight; the part inside [lo, hi] counts
  let lo = tr * total, hi = total - lo;
  if (hi - lo < 1e-9 * total) { const mid = total / 2; lo = mid - 1e-6 * total; hi = mid + 1e-6 * total; }
  const s = [0, 0, 0];
  let n = 0, c0 = 0;
  for (const i of idx) {
    const c1 = c0 + wOf(i), k = Math.max(0, Math.min(c1, hi) - Math.max(c0, lo));
    c0 = c1;
    if (!(k > 0)) continue;
    const c = labs[i];
    s[0] += c[0] * k; s[1] += c[1] * k; s[2] += c[2] * k; n += k;
  }
  return n > 0 ? [s[0] / n, s[1] / n, s[2] / n] : null;
}
