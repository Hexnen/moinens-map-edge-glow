// moinen-color: the telling colours of a picture (Talking Heads' "Character intro" sampler, the canonical one; with the default
// options suggestHex gives exactly what its suggestColors gave). Pure reads of RGBA bytes (no DOM, no Foundry).
//   suggest(data, w, h, opts)    -> [{hex, rgb, lab, share, score}], the picture's telling colours first
//   suggestHex(data, w, h, opts) -> the same as ["#rrggbb"] (the old shape)
import { toOklab, deltaE, hex, lin255, linearToSrgb } from "./space.mjs";

/** The sampler's defaults (Talking Heads' SAMPLE; `alpha` = the opaque threshold). */
export const SAMPLE = Object.freeze({ alpha: 128, bits: 4, maxPixels: 40000, minShare: 0.004, minDist: 0.09, count: 6 });
/** Every option of suggest() and its default. */
export const SUGGEST = Object.freeze({
  count: SAMPLE.count, alphaMin: SAMPLE.alpha, bits: SAMPLE.bits, maxPixels: SAMPLE.maxPixels, minShare: SAMPLE.minShare,
  minDist: SAMPLE.minDist, chromaWeight: 6, greyWeight: 0.08, average: "srgb", extremes: "keep", darkL: 0.12, lightL: 0.95
});

let LIN = null;   // 256 entries: sRGB byte -> linear light (built on the first "linear" call)

/**
 * Suggested swatches: opaque pixels (alpha >= alphaMin) binned (`bits` a channel, sampled with a stride so at most ~maxPixels
 * are read), each bin's mean colour weighted by its share times how colourful it is (share × (greyWeight + chromaWeight ×
 * OKLab chroma)), so a costume's colours rank over the grey and skin that fill most of a figure; bins under minShare drop out;
 * near neighbours (OKLab < 0.6 × minDist) merge into the stronger one, picks closer than minDist to an earlier pick are skipped.
 * average: "srgb" (bin means in sRGB, the old behaviour) or "linear" (in linear light). extremes: "keep" (old) or "demote"
 * (near-black L < darkL and near-white L > lightL go after every other colour). A transparent or empty picture gives [].
 */
export function suggest(data, w, h, opts = {}) {
  const o = { ...SUGGEST };
  for (const k in opts ?? {}) if (opts[k] !== undefined) o[k] = opts[k];   // undefined = the default (as a destructuring default)
  if (opts?.alpha !== undefined && opts?.alphaMin === undefined) o.alphaMin = opts.alpha;   // the old option name
  const n = Math.max(0, Math.floor(w) * Math.floor(h));
  if (!data || !n) return [];
  const linear = o.average === "linear";
  if (linear && !LIN) LIN = Float64Array.from({ length: 256 }, (_, i) => lin255(i));
  const step = Math.max(1, Math.round(Math.sqrt(n / o.maxPixels)));
  const shift = 8 - o.bits, bins = new Map();
  let total = 0;
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const i = (y * w + x) * 4;
    if (data[i + 3] < o.alphaMin) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const k = ((r >> shift) << (2 * o.bits)) | ((g >> shift) << o.bits) | (b >> shift);
    let bin = bins.get(k);
    if (!bin) { bin = { r: 0, g: 0, b: 0, n: 0 }; bins.set(k, bin); }
    if (linear) { bin.r += LIN[r]; bin.g += LIN[g]; bin.b += LIN[b]; } else { bin.r += r; bin.g += g; bin.b += b; }
    bin.n++; total++;
  }
  if (!total) return [];
  const cands = [];
  for (const bin of bins.values()) {
    const share = bin.n / total;
    if (share < o.minShare) continue;
    const r = linear ? 255 * linearToSrgb(bin.r / bin.n) : bin.r / bin.n;
    const g = linear ? 255 * linearToSrgb(bin.g / bin.n) : bin.g / bin.n;
    const b = linear ? 255 * linearToSrgb(bin.b / bin.n) : bin.b / bin.n;
    const lab = toOklab([r, g, b]);
    const chroma = Math.hypot(lab[1], lab[2]);
    cands.push({ r, g, b, lab, share, chroma, score: share * (o.greyWeight + chroma * o.chromaWeight) });
  }
  // merge near neighbours into the stronger candidate (their share adds up), then rank by score
  cands.sort((a, b) => b.share - a.share);
  const groups = [];
  for (const c of cands) {
    const g = groups.find((x) => deltaE(x.lab, c.lab) < o.minDist * 0.6);
    if (g) { g.share += c.share; g.score += c.score; } else groups.push({ ...c });
  }
  groups.sort((a, b) => b.score - a.score);
  let ranked = groups;
  if (o.extremes === "demote") {
    const extreme = (c) => c.lab[0] < o.darkL || c.lab[0] > o.lightL;
    const rest = groups.filter((c) => !extreme(c));
    if (rest.length) ranked = [...rest, ...groups.filter(extreme)];
  }
  const out = [];
  for (const c of ranked) {
    if (out.length >= o.count) break;
    if (out.some((x) => deltaE(x.lab, c.lab) < o.minDist)) continue;
    out.push(c);
  }
  return out.map((c) => ({ hex: hex([c.r, c.g, c.b]), rgb: [c.r, c.g, c.b], lab: c.lab, share: c.share, score: c.score }));
}

/** suggest() as ["#rrggbb"] (Talking Heads' suggestColors: same options, same output) */
export const suggestHex = (data, w, h, opts = {}) => suggest(data, w, h, opts).map((c) => c.hex);
