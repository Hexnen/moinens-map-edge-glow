// Pure analysis of a map's small read (RGBA bytes from the GPU reader) and the edge glow's bake (no Foundry, no PIXI):
//   analyse(pix)                      -> {w, h, trim, palette, mean}: the map without its border bars, its telling colours
//                                        and its mean light (the flat modes)
//   edgesOf(pix, trim, depth)         -> {top, right, bottom, left}: linear-light colours of the band along each side
//   bakeEdge(edges, W, H, opts)       -> Uint8Array RGBA N x 3: the glow's edge texture (the perimeter clockwise from the
//                                        top-left corner, rows = blur levels near / middle / far), toned for a background
//   perimeterAt(s, W, H)              -> {side, f}: where a perimeter position lies (the bake's and the shader's map)
//   The seen source (seen.mjs: a small copy of the board's picture as shown):
//   pictureRect(rect, view, pw, ph)   -> {x0, y0, x1, y1}: the map rect on that copy, whole pixels inside the map only
//   seenEdges(pix, view, rect, depth) -> edgesOf() of the copy (NaN where the edge is off screen)
//   bandPoint(side, i, rect, depth)   -> the scene point in the middle of a segment's band (the vision test of a player)
//   mergeSeen(seen, fallback, hold, now, holdMs, fog) -> edges: seen where seen, else what was seen last (fading into the fallback,
//                                        or for a player into Foundry's fog over the edge); holdShare, litShare
//   scaleEdges(edges, k), edgesLab(edges, trim) (the background colour of the seen source)
//   inVisionOnly(edges, vis)          -> the map's edges where a player's vision reaches them, NaN elsewhere (the map source for
//                                        a player goes through mergeSeen's fog too)
//   exploredAnalysis(pix, trim, grid, gw, gh) -> analyse() of the explored part of the map only (a player's flat colours)
// Every reduction of edge colours is PERCEPTUAL (OKLab means, moinen-color 1.4.0): a segment's band, the blur along the edge,
// a side's colour and the background. A linear mean of the light let a few lamps on a dark night edge set the whole
// background (2026-12-04: about 48 grey-green where the edge looked 15): a mean in OKLab follows how dark or bright the edge
// looks, and the background keeps only the typical edge (the middle by lightness, BG_TRIM), so lamps tint their own
// segments but not the whole background.
import { suggest, mean, meanLab, borderTrim, edgeStrips, linearToOklab, oklabToLinear, fromOklab, tone, srgbToLinear } from "./shared/color/index.mjs";

/** texels round the perimeter, blur levels (rows), segments a side read from the map */
export const EDGE_N = 512, EDGE_ROWS = 3, SEGMENTS = 128;
/**
 * the share of the darkest and of the lightest edge segments the background colour leaves out (edgesLab): 0.4 keeps the middle
 * fifth by lightness, the typical edge. Measured live 2026-12-04 (night, darkness 1, lamps at three edges, OKLab L before
 * toning): band pixels' median 0.243, linear mean 0.446, OKLab mean 0.301, trim 0.2 0.229, 0.4 0.237, median 0.237; with big
 * lamps (30 % of the edge lit) OKLab mean 0.434, trim 0.2 0.356, 0.3 0.297, 0.4 ~0.25, median 0.247 (band median 0.248). A
 * plain or lightly trimmed mean still follows the lamps; 0.4 is the median's level but averages a band (no jump when a
 * flickering lamp crosses the middle).
 */
export const BG_TRIM = 0.4;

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
  return analyseCrop(crop(data, w, h, trim), w, h, trim, withPalette);
}

/** analyse() of a crop already cut (c = crop(...) of the w x h picture by trim) */
function analyseCrop(c, w, h, trim, withPalette) {
  // (palette false: the mean only, for continuous live reads of the glow, whose background is the average colour)
  const palette = withPalette ? suggest(c.data, c.w, c.h, { count: 3, average: "linear", extremes: "demote" }).map((p) => ({ lab: p.lab, hex: p.hex, share: p.share })) : [];
  const m = mean(c.data, c.w, c.h, { space: "linear" });
  return { w, h, trim, palette, mean: m ? { lab: m.lab, hex: m.hex } : null };
}

/**
 * The flat-mode analysis of the part of the map a player has EXPLORED (a player's flat colour never shows what lies under the
 * unexplored fog): the map's read (its border bars cut as `trim`, the map picture's own analysis) with every pixel whose cell of
 * `grid` (Uint8Array gw x gh over the map, row 0 = top, 1 = explored) is unexplored left out. -> {an (like analyse()), share
 * (the explored share of the map's pixels)}, null when nothing is explored.
 */
export function exploredAnalysis({ data, w, h }, trim, grid, gw, gh, { palette = true } = {}) {
  const c = crop(data, w, h, trim), out = new Uint8Array(c.data);
  let kept = 0;
  for (let y = 0; y < c.h; y++) {
    const gy = Math.min(gh - 1, Math.floor(((y + (trim.y0 | 0) + 0.5) / h) * gh)) * gw;
    for (let x = 0; x < c.w; x++) {
      const gx = Math.min(gw - 1, Math.floor(((x + (trim.x0 | 0) + 0.5) / w) * gw)), o = (y * c.w + x) * 4 + 3;
      if (grid[gy + gx]) { if (out[o] >= 128) kept++; } else out[o] = 0;
    }
  }
  if (!kept) return null;
  return { an: analyseCrop({ data: out, w: c.w, h: c.h }, w, h, trim, palette), share: kept / Math.max(1, c.w * c.h) };
}

/** one side's segments as linear light: Float32Array 3 a segment, NaN where nothing was opaque */
function sideLinear(list) {
  const out = new Float32Array(list.length * 3);
  list.forEach((m, i) => {
    for (let k = 0; k < 3; k++) out[i * 3 + k] = m ? srgbToLinear(m.rgb[k] / 255) : NaN;
  });
  return out;
}

/**
 * The band colours along each side (depth = share of the shorter side): each segment's perceptual (OKLab) mean, stored as
 * linear light; top / bottom left to right, left / right top to bottom.
 */
export function edgesOf({ data, w, h }, trim, depth) {
  const s = edgeStrips(data, w, h, { depth, segments: SEGMENTS, rect: trim, space: "oklab" });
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
  // edges.lit (mergeSeen with fog): the lightness floor lMin only for the lit share of each texel (the fog stays as dark as it is)
  const litIn = edges.lit ?? null, floor = litIn ? new Float32Array(n * 3) : null;
  if (sides === "separate") {
    const avg = {}, lavg = {};
    for (const side of ["top", "right", "bottom", "left"]) {
      const m = meanLab(labsOf(edges[side]));
      avg[side] = m ? oklabToLinear(m) : [NaN, NaN, NaN];
      if (litIn) { const a = litIn[side]; let s = 0; for (let i = 0; i < a.length; i += 3) s += a[i]; const v = a.length ? s / (a.length / 3) : 1; lavg[side] = [v, v, v]; }
    }
    for (let i = 0; i < n; i++) {
      const { side } = perimeterAt(((i + 0.5) / n) * P, W, H);
      base.set(avg[side], i * 3);
      if (floor) floor.set(lavg[side], i * 3);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const { side, f } = perimeterAt(((i + 0.5) / n) * P, W, H);
      base.set(sideAt(edges[side], f, px), i * 3);
      if (floor) floor.set(sideAt(litIn[side], f, px), i * 3);
    }
  }
  if (!fillGaps(base, n)) return null;
  // the blur along the edge in OKLab (perceptual: a lamp spreads as bright as it looks, not as much light as it gives)
  const lab = new Float32Array(n * 3), px3 = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) px3[k] = Math.max(0, base[i * 3 + k]);
    lab.set(linearToOklab(px3), i * 3);
  }
  const radii = sides === "separate" ? [0, 0, 0] : blurRadii(blur, n);
  const out = new Uint8Array(n * EDGE_ROWS * 4);
  const cap = 0.11 * Math.max(1, saturation);
  for (let row = 0; row < EDGE_ROWS; row++) {
    const buf = blurLoop(Float32Array.from(lab), n, radii[row]);
    const fl = floor ? blurLoop(Float32Array.from(floor), n, radii[row]) : null;
    for (let i = 0; i < n; i++) {
      const lo = fl ? lMin * Math.min(1, Math.max(0, fl[i * 3])) : lMin;
      const t = fromOklab(tone([buf[i * 3], buf[i * 3 + 1], buf[i * 3 + 2]], { lMin: lo, lMax, sat: saturation, chroma: cap }));
      const o = (row * n + i) * 4;
      for (let k = 0; k < 3; k++) out[o + k] = Math.max(0, Math.min(255, Math.round(t[k])));
      out[o + 3] = 255;
    }
  }
  return out;
}

/* -------------------------------------------- */
/*  The seen source                             */
/* -------------------------------------------- */

const SIDES4 = ["top", "right", "bottom", "left"];

/**
 * The map rect (scene px {x, y, width, height}) on the small copy of the screen (pw x ph). view {a, d, tx, ty, res, W, H}: the
 * stage's transform at the copy (scene -> CSS px, no rotation), the renderer's resolution and the copied size in device px.
 * Whole pixels only, inside the map (a pixel half over the edge would carry our own glow back into it); may reach past the
 * picture (an edge off screen). -> {x0, y0, x1, y1} (x1, y1 exclusive), null when no pixel is inside.
 */
export function pictureRect(rect, view, pw, ph) {
  const kx = (view.res * pw) / view.W, ky = (view.res * ph) / view.H;
  const X = (x) => (view.a * x + view.tx) * kx, Y = (y) => (view.d * y + view.ty) * ky;
  const ax = X(rect.x), bx = X(rect.x + rect.width), ay = Y(rect.y), by = Y(rect.y + rect.height);
  const r = { x0: Math.ceil(Math.min(ax, bx)), x1: Math.floor(Math.max(ax, bx)), y0: Math.ceil(Math.min(ay, by)), y1: Math.floor(Math.max(ay, by)) };
  if (r.x1 <= r.x0 || r.y1 <= r.y0 || r.x1 <= 0 || r.y1 <= 0 || r.x0 >= pw || r.y0 >= ph) return null;
  return r;
}

/** The edge bands of the copy of the screen: edgesOf() with the map's rect on it (NaN = off screen); null when the map is not on it. */
export function seenEdges(pix, view, rect, depth) {
  const r = pictureRect(rect, view, pix.w, pix.h);
  return r ? edgesOf(pix, r, depth) : null;
}

/** The scene point in the middle of segment i's band on a side (SEGMENTS a side, depth a share of the shorter side) */
export function bandPoint(side, i, rect, depth, n = SEGMENTS) {
  const dd = (depth * Math.min(rect.width, rect.height)) / 2, f = (i + 0.5) / n;
  if (side === "top") return { x: rect.x + f * rect.width, y: rect.y + dd };
  if (side === "bottom") return { x: rect.x + f * rect.width, y: rect.y + rect.height - dd };
  if (side === "left") return { x: rect.x + dd, y: rect.y + f * rect.height };
  return { x: rect.x + rect.width - dd, y: rect.y + f * rect.height };
}

/** edges times k ([r, g, b] linear) -> new edges */
export function scaleEdges(edges, k) {
  const out = {};
  for (const side of SIDES4) {
    const a = edges[side], o = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) o[i] = a[i] * k[i % 3];
    out[side] = o;
  }
  return out;
}

/** OKLab of each filled segment of a side (linear light, NaN = empty): [[L, a, b] | null] */
function labsOf(a, out = []) {
  const t = [0, 0, 0];
  for (let i = 0; i < a.length; i += 3) {
    if (Number.isNaN(a[i])) { out.push(null); continue; }
    t[0] = Math.max(0, a[i]); t[1] = Math.max(0, a[i + 1]); t[2] = Math.max(0, a[i + 2]);
    out.push(linearToOklab(t));
  }
  return out;
}

/**
 * The background colour of edges (the seen source's): the perceptual mean (OKLab) of every filled segment without the
 * darkest and the lightest share `trim` (by lightness). -> OKLab, null when none is filled
 */
export function edgesLab(edges, trim = BG_TRIM) {
  const labs = [];
  for (const side of SIDES4) labsOf(edges[side], labs);
  return meanLab(labs, { trim });
}

/**
 * a hold for mergeSeen: per side the last colours seen lit and when (`val`, `at`; -Infinity: never), and (players, fog) the last
 * colours read from the fog over the edge and when (`fog`, `fogAt`)
 */
export function newHold(n = SEGMENTS) {
  const h = {};
  for (const side of SIDES4) h[side] = { val: new Float32Array(n * 3), at: new Float64Array(n).fill(-Infinity), fog: new Float32Array(n * 3), fogAt: new Float64Array(n).fill(-Infinity) };
  return h;
}

/**
 * The share of a colour held since dt ms ago (1 at once, 0 from holdMs on): a smoothstep, so the fade ends when it says (an
 * exponential with the same time constant was still visible three times as long).
 */
export function holdShare(dt, holdMs) {
  if (!(dt > 0)) return dt === -Infinity ? 0 : 1;
  const x = Math.min(1, dt / Math.max(1, holdMs));
  return 1 - x * x * (3 - 2 * x);
}

/**
 * The edge colours of the seen source: a segment seen now takes the seen colour (and is held); one not seen now takes what was
 * seen there last, fading into a target over holdMs (holdShare), and the target alone when it was never seen. Linear light.
 * seen may be null (nothing on screen).
 *   Without fog (the GM, scenes without token vision): the target is the fallback (the map picture times the scene's ambient);
 *   a segment not seen is one off screen or (seen NaN) dropped by the caller.
 *   fog {vis, est} (a player on a token-vision scene): vis[side][i] 1 = the player's vision reaches the segment now. A segment
 *   on screen in the player's vision takes the copy; on screen out of it, the copy shows Foundry's fog there (explored: the
 *   remembered map, unexplored: the fog's colour), which is the target (and held as the fog's look); off screen in vision: the
 *   held colour fading into the fallback; off screen out of vision: the fog's look read last, else est(side, i) -> [r, g, b]
 *   linear (Foundry's fog estimated from the exploration).
 * -> edges like edgesOf(); with fog also lit: {side: Float32Array n x 3} the share (0..1) of each segment that is lit (the
 * toning floor applies to that share only: the fog is as dark as Foundry draws it)
 */
export function mergeSeen(seen, fallback, hold, now, holdMs, fog = null) {
  const out = {}, lit = fog ? {} : null;
  for (const side of SIDES4) {
    const f = fallback[side], s = seen?.[side], h = hold[side], o = new Float32Array(f.length);
    const vis = fog?.vis?.[side], l = fog ? new Float32Array(f.length).fill(1) : null;
    for (let i = 0; i < h.at.length; i++) {
      const k = i * 3, has = !!s && !Number.isNaN(s[k]);
      const inView = !fog || (vis ? vis[i] > 0 : false);
      if (has && inView) {
        o[k] = h.val[k] = s[k]; o[k + 1] = h.val[k + 1] = s[k + 1]; o[k + 2] = h.val[k + 2] = s[k + 2];
        h.at[i] = now;
        // lit now: the fog's look read before is stale (the edge is explored now)
        h.fogAt[i] = -Infinity;
        continue;
      }
      const w = holdShare(now - h.at[i], holdMs);
      let tgt = f, tk = k;
      if (fog && !inView) {
        if (has) { h.fog[k] = s[k]; h.fog[k + 1] = s[k + 1]; h.fog[k + 2] = s[k + 2]; h.fogAt[i] = now; tgt = h.fog; }
        else if (h.fogAt[i] !== -Infinity) tgt = h.fog;
        else { tgt = fog.est?.(side, i) ?? [0, 0, 0]; tk = 0; }
        l[k] = l[k + 1] = l[k + 2] = w;
      }
      for (let c = 0; c < 3; c++) {
        const fb = tgt[tk + c];
        o[k + c] = w <= 0 ? fb : Number.isNaN(fb) ? h.val[k + c] : fb + (h.val[k + c] - fb) * w;
      }
    }
    out[side] = o;
    if (lit) lit[side] = l;
  }
  if (lit) out.lit = lit;
  return out;
}

/**
 * The map source for a player: the map's edges only where the player's vision reaches them (vis as mergeSeen's fog.vis), NaN
 * elsewhere, so mergeSeen takes the map where seen and Foundry's fog (its estimate) everywhere else. -> new edges
 */
export function inVisionOnly(edges, vis) {
  const out = {};
  for (const side of SIDES4) {
    const a = edges[side], v = vis?.[side], o = new Float32Array(a.length);
    for (let i = 0; i < a.length / 3; i++) {
      const on = v ? v[i] > 0 : false;
      for (let c = 0; c < 3; c++) o[i * 3 + c] = on ? a[i * 3 + c] : NaN;
    }
    out[side] = o;
  }
  return out;
}

/** the mean of the lit shares (mergeSeen's lit), 1 without them */
export function litShare(lit) {
  if (!lit) return 1;
  let s = 0, n = 0;
  for (const side of SIDES4) { const a = lit[side]; for (let i = 0; i < a.length; i += 3) { s += a[i]; n++; } }
  return n ? s / n : 1;
}
