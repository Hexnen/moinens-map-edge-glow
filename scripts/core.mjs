// Pure rules of the module (no Foundry, no PIXI): modes, glow presets and option ranges, cleaning of settings and scene
// flags, the merge world -> scene -> client, the flat colours picked from a map's analysis, and the falloff curves (the
// JS twin of the shader's, for tests and the preview).
import { toOklab, toOklch, fromOklab, fromOklch, hex, parseHex, tone, TONE } from "./shared/color/index.mjs";

export const MODULE_ID = "moinens-map-edge-glow";

/** off = Foundry's own colour; primary / secondary / average = one flat colour; glow = the edge glow (layer under the fog) */
export const MODES = Object.freeze(["off", "primary", "secondary", "average", "glow"]);
export const FLAT_MODES = Object.freeze(["primary", "secondary", "average"]);
export const PRESETS = Object.freeze(["natural", "vivid", "subtle", "custom"]);
export const FALLOFFS = Object.freeze(["linear", "smooth", "exp"]);
export const SIDES = Object.freeze(["continuous", "separate"]);
export const QUALITIES = Object.freeze(["high", "low"]);
/**
 * Where the glow takes its colours: seen = the map's edge as it is shown on this client (lighting, darkness, tiles, tokens,
 * drawings, weather, the fog: a copy of the board's picture, seen.mjs); map = the map picture with its tiles and damage, unlit
 * (the scene's darkness multiplied in).
 */
export const SOURCES = Object.freeze(["seen", "map"]);

/**
 * The glow's options: [min, max, step, default]. depth = share of the map's shorter side sampled inward; reach = how far the
 * glow shines, in grid squares; blur = smoothing along the edge (grows with distance); strength = how much of the edge colour
 * reaches the padding at the map's edge; saturation = chroma gain before the cap; lMin / lMax = OKLab lightness bounds.
 */
export const GLOW_RANGES = Object.freeze({
  depth: [0.01, 0.25, 0.01, 0.06],
  reach: [0.5, 20, 0.5, 4],
  blur: [0, 1, 0.05, 0.6],
  strength: [0, 1, 0.05, 0.7],
  saturation: [0, 2, 0.05, 1.1],
  lMax: [0.1, 0.8, 0.01, 0.4],
  lMin: [0, 0.3, 0.01, 0.06]
});

/** The presets (Philips' Natural / Vivid and a quiet one). natural is the default. */
export const PRESET_VALUES = Object.freeze({
  natural: Object.freeze({ depth: 0.06, reach: 4, blur: 0.6, falloff: "smooth", strength: 0.7, saturation: 1.1, lMax: 0.4, lMin: 0.06, sides: "continuous" }),
  vivid: Object.freeze({ depth: 0.05, reach: 6, blur: 0.45, falloff: "smooth", strength: 0.9, saturation: 1.5, lMax: 0.52, lMin: 0.08, sides: "continuous" }),
  subtle: Object.freeze({ depth: 0.08, reach: 3, blur: 0.75, falloff: "exp", strength: 0.45, saturation: 0.85, lMax: 0.3, lMin: 0.05, sides: "continuous" })
});

/** Flat modes' toning (plan §3.1): lightness clamped to [lMin, lMax], chroma × sat (cap TONE.chroma). */
export const TONE_RANGES = Object.freeze({
  lMin: [0, 0.5, 0.01, TONE.lMin],
  lMax: [0.05, 0.8, 0.01, TONE.lMax],
  sat: [0, 2, 0.05, TONE.sat]
});

export const TRANSITION_RANGE = Object.freeze([0, 3000, 50, 600]);

/**
 * Live (plan §3.5): off = the map picture read once; events = read again (the map with its tiles and moinen-maps' damage) when
 * tiles change, the damage changes or the level's picture changes, at most EVENT_GAP_MS apart; continuous = also every
 * 1 / liveHz s (video maps, animated tiles). Changes fade over smoothMs.
 */
export const LIVE = Object.freeze(["off", "events", "continuous"]);
export const LIVE_HZ_RANGE = Object.freeze([2, 10, 1, 6]);
export const SMOOTH_RANGE = Object.freeze([0, 2000, 50, 400]);
export const EVENT_GAP_MS = 500;

const num = (v, [min, max, , def]) => {
  const n = typeof v === "string" && v.trim() === "" ? NaN : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const pick = (v, list, def) => (list.includes(v) ? v : def);

/** Custom glow options cleaned (missing / bad values = the natural preset's). */
export function cleanGlow(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const k of Object.keys(GLOW_RANGES)) out[k] = num(r[k], [GLOW_RANGES[k][0], GLOW_RANGES[k][1], 0, PRESET_VALUES.natural[k]]);
  if (out.lMin > out.lMax) out.lMin = out.lMax;
  out.falloff = pick(r.falloff, FALLOFFS, PRESET_VALUES.natural.falloff);
  out.sides = pick(r.sides, SIDES, PRESET_VALUES.natural.sides);
  return out;
}

/** The flat toning cleaned (lMin <= lMax). */
export function cleanTone(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const out = { lMin: num(r.lMin, TONE_RANGES.lMin), lMax: num(r.lMax, TONE_RANGES.lMax), sat: num(r.sat, TONE_RANGES.sat) };
  if (out.lMin > out.lMax) out.lMin = out.lMax;
  return out;
}

/** "#rrggbb" or "" */
export function cleanHex(v) {
  if (typeof v !== "string") return "";
  const s = v.trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(s) ? s : "";
}

/**
 * A scene's flag cleaned: {mode: "" (= the world's) | a mode, preset: "" | a preset, color: "" | "#rrggbb" (a colour the GM
 * fixed for this scene: the flat colour, and the glow's background colour)}.
 */
export function cleanFlag(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return { mode: pick(r.mode, MODES, ""), preset: pick(r.preset, PRESETS, ""), color: cleanHex(r.color) };
}

/**
 * A Level's flag over its scene's (Foundry v14 keeps a picture per Level): each field the Level sets wins, an empty one ("as the
 * scene") takes the scene's. Same shape as cleanFlag; resolve() takes the result as its flag.
 */
export function mergeFlags(sceneFlag, levelFlag) {
  const s = cleanFlag(sceneFlag), l = cleanFlag(levelFlag);
  return { mode: l.mode || s.mode, preset: l.preset || s.preset, color: l.color || s.color };
}

/** The glow options of a preset ("custom" = the world's custom values). */
export function glowOf(preset, custom) {
  return preset in PRESET_VALUES ? { ...PRESET_VALUES[preset] } : cleanGlow(custom);
}

/**
 * The world settings a Save of the glow window writes (pure). shown: {preset, glow, tone} as the window showed them when first
 * drawn (glow = glowOf(preset, the stored glow): the sliders); form: the cleaned form values. Only what the GM changed since is
 * written, so a value another GM (or another tab) saved meanwhile is not put back to this window's copy, and an untouched custom
 * glow is not replaced by a preset's slider values. -> {preset?, glow?, tone?}
 */
export function glowWrites(shown, form) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const out = {};
  /* a changed preset takes the sliders with it (a switch to custom keeps the values the sliders showed) */
  if (shown?.preset !== form.preset || !same(cleanGlow(shown?.glow), cleanGlow(form.glow))) out.glow = cleanGlow(form.glow);
  if (!same(cleanTone(shown?.tone), cleanTone(form.tone))) out.tone = cleanTone(form.tone);
  if (shown?.preset !== form.preset) out.preset = form.preset;
  return out;
}

/**
 * What this client shows on a scene. world {mode, preset, glow, tone, transitionMs}, flag (cleanFlag), client {enabled,
 * quality}. -> {mode, preset, glow, tone, color, transitionMs, fellBack}. A client switched off shows Foundry's colour; a
 * low-quality client shows the glow's flat fallback (average: no mesh, no per-frame cost).
 */
export function resolve({ world = {}, flag = null, client = {} } = {}) {
  const f = cleanFlag(flag);
  let mode = f.mode || pick(world.mode, MODES, "glow");
  const preset = f.preset || pick(world.preset, PRESETS, "natural");
  let fellBack = false;
  if (client.enabled === false) mode = "off";
  else if (mode === "glow" && client.quality === "low") { mode = "average"; fellBack = true; }
  // live: the world's choice; continuous only feeds the glow (a flat colour flickering with a video is no background), and a
  // low-quality client never reads continuously
  let live = pick(world.live, LIVE, "events");
  // the seen source feeds the glow only, on a client that draws it (a flat colour stays the map's own)
  const source = mode === "glow" ? pick(world.source, SOURCES, "seen") : "map";
  if (mode === "off") live = "off";
  else if (live === "continuous" && (mode !== "glow" || client.quality === "low")) live = "events";
  return {
    mode, preset, fellBack, live, source,
    glow: glowOf(preset, world.glow),
    tone: cleanTone(world.tone),
    color: f.color,
    transitionMs: num(world.transitionMs, TRANSITION_RANGE),
    smoothMs: num(world.smoothMs, SMOOTH_RANGE),
    liveHz: num(client.liveHz, LIVE_HZ_RANGE),
    overFog: world.overFog !== false
  };
}

/**
 * Which layer this client draws (plan §4.2): "A" under the fog (in the primary group, like Foundry's background) or "B" above it
 * (players on scenes with token vision see the padding as unexplored fog, so the colour goes over the fog outside the map).
 * B only for a player, on a token-vision scene, with overFog on and none of the player's own tokens standing outside the map
 * (that token sees the padding: the fog is lifted round it and B would cover it and what it sees). The GM always gets A.
 */
export function layerFor({ isGM = false, tokenVision = false, overFog = true, ownOutside = false } = {}) {
  return !isGM && tokenVision && overFog && !ownOutside ? "B" : "A";
}

/** Is point {x, y} outside rect {x, y, width, height} (on the edge counts as inside) */
export const outside = (p, r) => p.x < r.x || p.y < r.y || p.x > r.x + r.width || p.y > r.y + r.height;

/**
 * Does one of the user's own tokens (Foundry Token placeables) stand outside rect, where it is DRAWN: token.center (the
 * document's centre, which Foundry moves with each frame of the token's animation). Never the end of the move (updateToken's
 * changes) nor the document read in the updateToken hook (still the start of the move, Foundry v14): B / A must switch as the
 * token on screen crosses the map's edge.
 */
export function ownOutsideOf(tokens, rect) {
  for (const t of tokens) {
    if (!t?.document?.isOwner || t.destroyed) continue;
    let c = null;
    try { c = t.center; } catch { /* a token without a position yet */ }
    if (c && Number.isFinite(c.x) && Number.isFinite(c.y) && outside(c, rect)) return true;
  }
  return false;
}

/**
 * Coalescing of live re-reads: when the next read may run, given the time now, the last read and the pending one (or null).
 * A burst of events gives one read at most gap ms after the previous one; an event while one is pending changes nothing.
 * -> {at, schedule: bool}
 */
export function nextRead(now, last, pending, gap = EVENT_GAP_MS) {
  if (pending !== null && pending !== undefined) return { at: pending, schedule: false };
  return { at: Math.max(now, (last ?? -Infinity) + gap), schedule: true };
}

/** Smoothing of live changes: the share of the new value shown t ms after it came (linear crossfade over ms; 0 = at once). */
export const smoothShare = (t, ms) => (ms > 0 ? Math.min(1, Math.max(0, t / ms)) : 1);

/** A flat colour that is the map's own, darkened for a background: OKLab -> toned OKLab (t: cleanTone) */
export const toned = (lab, t) => tone(lab, { lMin: t.lMin, lMax: t.lMax, sat: t.sat });

/**
 * dark map with no colour (plan §3.2): mean L under this and nothing with chroma over DARK_CHROMA -> a dark grey. (The plan
 * said L 0.12, but OKLab L 0.12 is an sRGB byte of ~5: such a map never occurs; 0.2 is a byte of ~25, a dark dungeon.)
 */
export const DARK_L = 0.2, DARK_CHROMA = 0.03;

/**
 * The flat colours of an analysis (analyse.mjs): {palette: [{lab}], mean: {lab}} -> {primary, secondary, average}: each
 * {lab (toned OKLab), hex}. primary = the telling colour, secondary = the next one far enough from it (else the primary
 * 0.08 darker), average = the mean light. A dark map without colour gives a dark grey in its own hue at lMin for all three.
 * null when the analysis holds nothing.
 */
export function flatColors(an, toneOpts = {}) {
  const t = cleanTone(toneOpts);
  const mean = an?.mean?.lab;
  if (!mean) return null;
  const pal = (an.palette ?? []).filter((c) => Array.isArray(c?.lab));
  const out = (lab) => ({ lab, hex: hex(fromOklab(lab)) });
  const maxChroma = Math.max(0, ...pal.map((c) => toOklch(c.lab)[1]));
  if (mean[0] < DARK_L && maxChroma <= DARK_CHROMA) {
    const g = out(toned(mean, { ...t, lMax: t.lMin }));
    return { primary: g, secondary: g, average: g, dark: true };
  }
  const p = toned(pal[0]?.lab ?? mean, t);
  let s;
  if (pal[1]) s = toned(pal[1].lab, t);
  else { const [L, C, h] = toOklch(p); s = fromOklch([Math.max(0.02, L - 0.08), C, h]); }
  return { primary: out(p), secondary: out(s), average: out(toned(mean, t)), dark: false };
}

/** The flat colour a mode shows ("#rrggbb"), the scene's fixed colour first; "" = leave Foundry's. */
export function flatHexFor(mode, colors, fixed = "") {
  if (mode === "off") return "";
  if (fixed) return fixed;
  if (!colors) return "";
  const key = mode === "glow" ? "average" : mode;
  return colors[key]?.hex ?? "";
}

/** OKLab of a "#rrggbb" */
export const labOfHex = (h) => toOklab(parseHex(h));

/** where the linear and exp curves start to bend flat: from FADE_END_FROM of the reach they end with no slope */
export const FADE_END_FROM = 0.6;
const smooth01 = (x) => x * x * (3 - 2 * x);

/**
 * The glow's falloff (1 at the map's edge, 0 at the reach): the same curves as the shader. t = distance / reach.
 * linear 1 - t, smooth 1 - smoothstep(t), exp (e^-3t - e^-3) / (1 - e^-3). linear and exp end with a slope (a kink at the reach
 * that the eye sees as a line round the glow, the owner 2026-12-03): they are bent flat over the last 40 % of the reach
 * (times 1 - smoothstep(FADE_END_FROM, 1, t)); smooth already ends flat.
 */
export function falloff(t, kind = "smooth") {
  const x = Math.min(1, Math.max(0, t));
  if (kind !== "linear" && kind !== "exp") return 1 - smooth01(x);
  const end = 1 - smooth01(Math.min(1, Math.max(0, (x - FADE_END_FROM) / (1 - FADE_END_FROM))));
  if (kind === "linear") return (1 - x) * end;
  const e3 = Math.exp(-3);
  return ((Math.exp(-3 * x) - e3) / (1 - e3)) * end;
}

/** The FALLOFFS index the shader takes (uniform) */
export const falloffIndex = (kind) => Math.max(0, FALLOFFS.indexOf(kind));

/** Ease of the colour transition (smoothstep) */
export const ease = (t) => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };

/**
 * Foundry's primary ambience filter (PrimaryCanvasGroupAmbienceFilter, computeAmbienceParameters) at darkness `dl`, from its
 * uniforms u (null / disabled: none) -> {v: [luminosity, saturation, shadows, intensity], tint: [r, g, b] linear}: what layer A
 * undoes (glow-mesh unAmbience). Line for line as Foundry computes it per pixel; here once for the scene's darkness.
 */
export function ambienceAt(u, enabled, dl) {
  const none = { v: [0, 0, 0, 0], tint: [1, 1, 1] };
  if (!u || !enabled) return none;
  const d = Math.min(1, Math.max(0, Number(dl) || 0)), cycle = !!u.cycle;
  const mix = (a, b) => a * (1 - d) + b * d;
  const bI = +u.baseIntensity || 0, dI = +u.darkIntensity || 0;
  const bt = [...(u.baseTint ?? [1, 1, 1])], dt = [...(u.darkTint ?? [1, 1, 1])];
  let tint = [1, 1, 1];
  if (bI > 0) tint = cycle && dI > 0 ? bt.map((v, i) => mix(v, dt[i])) : bt;
  else if (dI > 0 && cycle) tint = dt;
  const lb = cycle ? mix(+u.baseLuminosity || 0, +u.darkLuminosity || 0) : +u.baseLuminosity || 0;
  const lum = lb * (lb >= 0 ? 1.2 : 0.8);
  const sh = (cycle ? mix(+u.baseShadows || 0, +u.darkShadows || 0) : +u.baseShadows || 0) * 0.15;
  const it = cycle ? mix(bI * bI, dI * dI) : bI * bI;
  const sat = cycle ? mix(+u.baseSaturation || 0, +u.darkSaturation || 0) : +u.baseSaturation || 0;
  return { v: [lum, sat, sh, it], tint };
}
