// moinen-color: toning a picture's colour into a background (OKLCh), and mixing for transitions.
//   tone(lab, {lMin, lMax, sat, chroma}) -> OKLab: lightness clamped to [lMin, lMax], chroma × sat capped at `chroma`, in gamut
//   mixOklab(a, b, t)                    -> OKLab: a straight mix (t 0 = a, 1 = b)
import { toOklch, fromOklch, inGamut } from "./space.mjs";

/** tone()'s defaults: a dark, quiet background (the edge glow's flat modes) */
export const TONE = Object.freeze({ lMin: 0.10, lMax: 0.32, sat: 0.85, chroma: 0.12 });

/** The largest chroma <= C at (L, h) inside the sRGB gamut (bisection; C itself when it already fits). */
export function fitChroma(L, C, h) {
  if (inGamut(fromOklch([L, C, h]))) return C;
  let lo = 0, hi = C;
  for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (inGamut(fromOklch([L, mid, h]))) lo = mid; else hi = mid; }
  return lo;
}

/** A colour toned for a background: OKLCh lightness clamped to [lMin, lMax], chroma × sat capped at `chroma` (then pulled into
 *  the sRGB gamut), the hue kept. */
export function tone(lab, { lMin = TONE.lMin, lMax = TONE.lMax, sat = TONE.sat, chroma = TONE.chroma } = {}) {
  const [L0, C0, h] = toOklch(lab);
  const L = Math.min(lMax, Math.max(lMin, L0));
  const C = Math.max(0, Math.min(chroma, C0 * sat));
  return fromOklch([L, fitChroma(L, C, h), h]);
}

/** A straight OKLab mix of two colours (t clamped to 0..1) */
export function mixOklab(a, b, t) {
  const k = Math.min(1, Math.max(0, t));
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}
