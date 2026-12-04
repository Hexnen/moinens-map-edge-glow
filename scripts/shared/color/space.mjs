// moinen-color: colour spaces. sRGB triples are [r, g, b] 0..255 (floats allowed), OKLab [L, a, b], OKLCh [L, C, h°],
// HSL [h°, s 0..1, l 0..1]. Pure functions, no globals. The one copy of the OKLab matrices and the HSL formulas
// (Talking Heads' sampler and intro files, ai-gen's coin all use these).

/** sRGB channel 0..1 -> linear light 0..1 */
export const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** linear light 0..1 -> sRGB channel 0..1 */
export const linearToSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
/** sRGB channel 0..255 -> linear light 0..1 */
export const lin255 = (v) => srgbToLinear(v / 255);

/** OKLab of an sRGB triple [r, g, b] 0..255 */
export const toOklab = ([r, g, b]) => linearToOklab([lin255(r), lin255(g), lin255(b)]);

/** OKLab of a linear-light RGB triple 0..1 */
export function linearToOklab([R, G, B]) {
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** linear-light RGB 0..1 of an OKLab colour (may leave 0..1: out of the sRGB gamut) */
export function oklabToLinear([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

/** sRGB [r, g, b] 0..255 of an OKLab colour, unclamped (outside 0..255 = out of gamut; hex() clamps) */
export function fromOklab(lab) {
  return oklabToLinear(lab).map((c) => 255 * (c < 0 ? -linearToSrgb(-c) : linearToSrgb(c)));
}

/** true when the OKLab colour lies inside the sRGB gamut (eps in linear light) */
export const inGamut = (lab, eps = 1e-6) => oklabToLinear(lab).every((c) => c >= -eps && c <= 1 + eps);

/** OKLCh [L, C, h°] of an OKLab colour (h in 0..360) */
export function toOklch([L, A, B]) {
  return [L, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}
/** OKLab of an OKLCh [L, C, h°] colour */
export function fromOklch([L, C, h]) {
  const r = (h * Math.PI) / 180;
  return [L, C * Math.cos(r), C * Math.sin(r)];
}

/** Euclidean distance of two OKLab colours (deltaE OK) */
export const deltaE = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** hue in degrees folded into 0..360 */
export const wrapHue = (h) => ((h % 360) + 360) % 360;

/** HSL [h°, s, l] of an sRGB triple 0..255 (h 0..360; a grey gives [0, 0, l]) */
export function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
/** sRGB [r, g, b] 0..255 (floats) of HSL; h must already lie in 0..360 (wrapHue), s and l are used as given */
export function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
/** "#rrggbb" of an sRGB triple 0..255 (rounded, clamped) */
export const hex = ([r, g, b]) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
/** [r, g, b] 0..255 of a "#rrggbb" known to be well-formed (no checks: the fast path of colour code that made it itself) */
export const hexToRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** [r, g, b] 0..255 of "#rgb" / "#rrggbb" (the "#" optional, spaces trimmed), else null */
export function parseHex(s) {
  if (typeof s !== "string") return null;
  let h = s.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/./g, (c) => c + c);
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** WCAG relative luminance of an sRGB triple 0..255 */
export const luminance = ([r, g, b]) => 0.2126 * lin255(r) + 0.7152 * lin255(g) + 0.0722 * lin255(b);
/** WCAG contrast ratio (1 .. 21) of two sRGB triples */
export const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
