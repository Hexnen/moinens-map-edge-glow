// node dev/test-core.mjs — modes, presets, cleaning, the world -> scene -> client merge, the flat colours, falloff curves
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODES, SOURCES, FADE_END_FROM, PRESET_VALUES, GLOW_RANGES, LIVE, EVENT_GAP_MS, resolve, cleanFlag, mergeFlags, cleanGlow, cleanTone, cleanHex, glowOf, flatColors, flatHexFor, falloff, falloffIndex, ease, labOfHex, layerFor, outside, ownOutsideOf, nextRead, smoothShare, ambienceAt, glowWrites } from "../scripts/core.mjs";
import { toOklab, toOklch, hex, fromOklab } from "../scripts/shared/color/index.mjs";
let n = 0;
const t = (name, fn) => { fn(); n++; };

t("defaults: glow mode, natural preset, the plan's natural values", () => {
  const d = resolve({});
  assert.equal(d.mode, "glow"); assert.equal(d.preset, "natural");
  assert.deepEqual(d.glow, { ...PRESET_VALUES.natural });
  assert.deepEqual(PRESET_VALUES.natural, { depth: 0.06, reach: 4, blur: 0.6, falloff: "smooth", strength: 0.7, saturation: 1.1, lMax: 0.4, lMin: 0.06, sides: "continuous" });
  assert.deepEqual(d.tone, { lMin: 0.10, lMax: 0.32, sat: 0.85 });
  assert.equal(d.transitionMs, 600);
  for (const p of Object.values(PRESET_VALUES)) assert.deepEqual(cleanGlow(p), p, "every preset lies in the ranges");
});

t("scene flag overrides the world; empty = the world's; client off / low quality", () => {
  const world = { mode: "average", preset: "vivid" };
  assert.equal(resolve({ world }).mode, "average");
  assert.equal(resolve({ world, flag: { mode: "glow" } }).mode, "glow");
  assert.equal(resolve({ world, flag: { mode: "" } }).mode, "average");
  assert.equal(resolve({ world, flag: { mode: "bogus" } }).mode, "average");
  assert.equal(resolve({ world, flag: { preset: "subtle" } }).glow.reach, PRESET_VALUES.subtle.reach);
  assert.equal(resolve({ world, client: { enabled: false } }).mode, "off");
  const low = resolve({ world: { mode: "glow" }, client: { quality: "low" } });
  assert.equal(low.mode, "average"); assert.equal(low.fellBack, true);
  assert.equal(resolve({ world: { mode: "primary" }, client: { quality: "low" } }).mode, "primary");
  assert.equal(resolve({ world: { preset: "custom", glow: { reach: 9, blur: 5 } } }).glow.reach, 9);
  assert.equal(resolve({ world: { preset: "custom", glow: { reach: 9, blur: 5 } } }).glow.blur, 1, "clamped");
  assert.deepEqual(MODES, ["off", "primary", "secondary", "average", "glow"]);
});

t("cleaning: ranges, lMin <= lMax, hex, flag shape", () => {
  const g = cleanGlow({ depth: -1, reach: "", lMin: 0.3, lMax: 0.1, falloff: "x", sides: "separate" });
  assert.equal(g.depth, GLOW_RANGES.depth[0]); assert.equal(g.reach, 4); assert.equal(g.lMin, 0.1); assert.equal(g.lMax, 0.1);
  assert.equal(g.falloff, "smooth"); assert.equal(g.sides, "separate");
  assert.deepEqual(cleanTone({ lMin: 0.6, lMax: 0.2 }), { lMin: 0.2, lMax: 0.2, sat: 0.85 });
  assert.equal(cleanHex(" #A0b1C2 "), "#a0b1c2"); assert.equal(cleanHex("#abc"), ""); assert.equal(cleanHex(3), "");
  assert.deepEqual(cleanFlag(null), { mode: "", preset: "", color: "" });
  assert.deepEqual(cleanFlag({ mode: "primary", preset: "vivid", color: "#112233", x: 1 }), { mode: "primary", preset: "vivid", color: "#112233" });
  assert.deepEqual(glowOf("custom", null), { ...PRESET_VALUES.natural });
});

const an = (cols, meanRgb) => ({ palette: cols.map((c) => ({ lab: toOklab(c) })), mean: { lab: toOklab(meanRgb) } });

t("flat colours: toned into the background range, hue kept, second from the palette or the main darker", () => {
  const forest = an([[40, 160, 60], [150, 140, 130]], [110, 120, 100]);
  const c = flatColors(forest, {});
  for (const k of ["primary", "secondary", "average"]) {
    const [L] = c[k].lab; assert.ok(L >= 0.1 - 1e-9 && L <= 0.32 + 1e-9, `${k} L ${L}`);
    assert.match(c[k].hex, /^#[0-9a-f]{6}$/);
  }
  const h = (rgb) => toOklch(toOklab(rgb))[2];
  assert.ok(Math.abs(toOklch(c.primary.lab)[2] - h([40, 160, 60])) < 1, "hue of the main colour kept");
  assert.ok(toOklch(c.primary.lab)[1] <= 0.12 + 1e-9, "chroma capped");
  const one = flatColors(an([[200, 60, 30]], [120, 60, 40]), {});
  assert.ok(Math.abs(one.secondary.lab[0] - (one.primary.lab[0] - 0.08)) < 1e-9, "no second colour: the main one 0.08 darker");
  // desert: a bright sand is darkened
  const desert = flatColors(an([[230, 200, 140]], [220, 190, 140]), {});
  assert.ok(desert.average.lab[0] <= 0.32 + 1e-9);
});

t("dark map without colour: a dark grey at lMin for every mode; a bright accent on a dark map still wins the main colour", () => {
  const dungeon = flatColors(an([[8, 8, 9], [30, 29, 31]], [7, 7, 8]), {});
  assert.equal(dungeon.dark, true);
  assert.ok(Math.abs(dungeon.average.lab[0] - 0.1) < 1e-6);
  assert.equal(dungeon.primary.hex, dungeon.average.hex);
  const lava = flatColors(an([[230, 80, 10], [8, 8, 8]], [12, 9, 8]), {});
  assert.equal(lava.dark, false);
  assert.ok(toOklch(lava.primary.lab)[1] > 0.05, "the lava's colour");
  assert.equal(flatColors({ palette: [], mean: null }, {}), null);
});

t("flatHexFor: mode -> colour, the scene's fixed colour first, glow uses the average, off = none", () => {
  const c = { primary: { hex: "#110000" }, secondary: { hex: "#001100" }, average: { hex: "#000011" } };
  assert.equal(flatHexFor("primary", c), "#110000");
  assert.equal(flatHexFor("secondary", c), "#001100");
  assert.equal(flatHexFor("average", c), "#000011");
  assert.equal(flatHexFor("glow", c), "#000011");
  assert.equal(flatHexFor("off", c, "#ffffff"), "");
  assert.equal(flatHexFor("glow", c, "#abcdef"), "#abcdef");
  assert.equal(flatHexFor("primary", null), "");
  assert.equal(hex(fromOklab(labOfHex("#336699"))), "#336699");
});

t("falloff: 1 at the edge, 0 at the reach, monotone; the shader's indices; ease", () => {
  for (const k of ["linear", "smooth", "exp"]) {
    assert.ok(Math.abs(falloff(0, k) - 1) < 1e-9); assert.ok(Math.abs(falloff(1, k)) < 1e-9);
    let last = 2; for (let x = 0; x <= 1.0001; x += 0.05) { const v = falloff(x, k); assert.ok(v <= last + 1e-12); last = v; }
  }
  assert.ok(falloff(0.3, "exp") < falloff(0.3, "linear"), "exp drops fastest early");
  assert.equal(falloffIndex("linear"), 0); assert.equal(falloffIndex("smooth"), 1); assert.equal(falloffIndex("exp"), 2);
  assert.equal(ease(0), 0); assert.equal(ease(1), 1); assert.equal(ease(0.5), 0.5);
});

t("falloff ends flat (no line round the glow): every curve's slope near the reach is ~0", () => {
  for (const k of ["linear", "smooth", "exp"]) {
    const h = 1e-3, slope = (falloff(1, k) - falloff(1 - h, k)) / h;
    assert.ok(Math.abs(slope) < 0.02, `${k} ends with slope ${slope}`);
  }
  // before the bend linear and exp are their plain curves
  assert.ok(Math.abs(falloff(0.3, "linear") - 0.7) < 1e-12);
  assert.ok(Math.abs(falloff(FADE_END_FROM, "exp") - (Math.exp(-3 * FADE_END_FROM) - Math.exp(-3)) / (1 - Math.exp(-3))) < 1e-12);
});

t("source: the glow takes what is seen by default; the map picture on request; flat modes and low quality always the map", () => {
  assert.deepEqual(SOURCES, ["seen", "map"]);
  assert.equal(resolve({}).source, "seen");
  assert.equal(resolve({ world: { source: "map" } }).source, "map");
  assert.equal(resolve({ world: { source: "bogus" } }).source, "seen");
  assert.equal(resolve({ world: { mode: "average" } }).source, "map");
  assert.equal(resolve({ client: { quality: "low" } }).source, "map", "low quality: the flat average, no glow");
  assert.equal(resolve({ client: { enabled: false } }).source, "map");
});

t("live: events by default; continuous only for the glow on a high-quality client; off with the mode; Hz and smoothing clamped", () => {
  assert.deepEqual(LIVE, ["off", "events", "continuous"]);
  const d = resolve({});
  assert.equal(d.live, "events"); assert.equal(d.liveHz, 6); assert.equal(d.smoothMs, 400); assert.equal(d.overFog, true);
  assert.equal(resolve({ world: { live: "continuous" } }).live, "continuous");
  assert.equal(resolve({ world: { live: "continuous", mode: "average" } }).live, "events", "a flat colour never flickers with a video");
  assert.equal(resolve({ world: { live: "continuous" }, client: { quality: "low" } }).live, "events");
  assert.equal(resolve({ world: { live: "continuous" }, client: { enabled: false } }).live, "off");
  assert.equal(resolve({ world: { live: "bogus" } }).live, "events");
  assert.equal(resolve({ client: { liveHz: 50 } }).liveHz, 10);
  assert.equal(resolve({ world: { smoothMs: -5 } }).smoothMs, 0);
  assert.equal(resolve({ world: { overFog: false } }).overFog, false);
});

t("own token outside: where it is DRAWN (token.center), so B / A switch one frame after the drawn token crosses the edge, not one move late; several own tokens", () => {
  const rect = { x: 500, y: 500, width: 1000, height: 1000 };
  // a Foundry Token stub: the document holds the start of a move until its animation frames are merged in (v14 Token#animateFrame);
  // center reads the document's centre, as Foundry's Token#center does
  const tok = (x, y, owner = true) => {
    const doc = { x, y, isOwner: owner, getCenterPoint() { return { x: this.x + 50, y: this.y + 50 }; } };
    return { document: doc, get center() { return doc.getCenterPoint(); }, destroyed: false };
  };
  const a = tok(540, 900), mine = [a];
  assert.equal(ownOutsideOf(mine, rect), false);
  // updateToken: changes.x = 180 (into the padding), the document still at 540 -> no switch yet (nothing crossed on screen)
  const changes = { x: 180 };
  assert.equal(ownOutsideOf(mine, rect), false, "at updateToken the drawn token has not moved");
  // the animation's frames (refreshToken each): the switch comes on the first frame whose drawn centre is past the edge
  const layers = [];
  for (let k = 1; k <= 10; k++) {
    a.document.x = 540 + ((changes.x - 540) * k) / 10;
    layers.push(layerFor({ tokenVision: true, ownOutside: ownOutsideOf(mine, rect) }));
  }
  const first = layers.indexOf("A"), centre = (k) => 540 + ((180 - 540) * k) / 10 + 50;
  assert.ok(first > 0 && centre(first + 1) < 500 && centre(first) >= 500, `switches at the crossing frame: ${layers}`);
  assert.equal(layers.at(-1), "A", "after the animation: A (the token in the padding sees it)");
  // and back: B again as soon as the drawn centre is on the map, without another move
  a.document.x = 560;
  assert.equal(layerFor({ tokenVision: true, ownOutside: ownOutsideOf(mine, rect) }), "B");
  // several own tokens: one outside is enough; a token of someone else, a destroyed one or one without a position never counts
  const b = tok(1000, 1000), other = tok(0, 0, false), gone = { ...tok(0, 0), destroyed: true };
  const nopos = { document: { isOwner: true }, get center() { throw new Error("no position"); } };
  assert.equal(ownOutsideOf([a, b, other, gone, nopos], rect), false);
  b.document.x = 1600;
  assert.equal(ownOutsideOf([a, b, other], rect), true);
  a.document.x = 100;
  b.document.x = 1000;
  assert.equal(ownOutsideOf([a, b], rect), true, "the other one outside now");
  a.document.x = 540;
  assert.equal(ownOutsideOf([a, b], rect), false, "both back: B");
});

t("main.mjs re-checks the layer on refreshToken (the drawn position) and reads it through ownOutsideOf", () => {
  const src = readFileSync(new URL("../scripts/main.mjs", import.meta.url), "utf8");
  assert.ok(/Hooks\.on\("refreshToken", onOwnRefresh\)/.test(src));
  assert.ok(/ownOutsideOf\(canvas\.tokens\?\.placeables/.test(src));
  assert.ok(!/getCenterPoint\(\)/.test(src), "never the document's centre read in a hook");
});

t("layer: B only for a player on a token-vision scene with overFog and no own token outside the map; the GM always A", () => {
  const p = { isGM: false, tokenVision: true, overFog: true, ownOutside: false };
  assert.equal(layerFor(p), "B");
  assert.equal(layerFor({ ...p, isGM: true }), "A");
  assert.equal(layerFor({ ...p, tokenVision: false }), "A", "no fog without token vision: the colour is visible under it");
  assert.equal(layerFor({ ...p, overFog: false }), "A");
  assert.equal(layerFor({ ...p, ownOutside: true }), "A", "the player's token in the padding sees it under the fog");
  assert.equal(layerFor({}), "A");
  const r = { x: 100, y: 100, width: 800, height: 600 };
  assert.equal(outside({ x: 500, y: 400 }, r), false);
  assert.equal(outside({ x: 100, y: 700 }, r), false, "on the edge = inside");
  assert.equal(outside({ x: 99, y: 400 }, r), true);
  assert.equal(outside({ x: 500, y: 701 }, r), true);
});

t("coalescing: a burst gives one read, at most one per gap; smoothing share", () => {
  assert.deepEqual(nextRead(1000, null, null), { at: 1000, schedule: true }, "first read at once");
  assert.deepEqual(nextRead(1100, 1000, null), { at: 1000 + EVENT_GAP_MS, schedule: true }, "too soon: waits for the gap");
  assert.deepEqual(nextRead(1200, 1000, 1500), { at: 1500, schedule: false }, "one pending: nothing new");
  assert.deepEqual(nextRead(5000, 1000, null), { at: 5000, schedule: true });
  // a burst of 50 events within 1 s -> reads at most every gap
  let last = null, pending = null, reads = 0;
  for (let now = 0; now <= 1000; now += 20) {
    if (pending !== null && now >= pending) { reads++; last = pending; pending = null; }
    const r = nextRead(now, last, pending); if (r.schedule) pending = r.at;
  }
  assert.ok(reads <= 1000 / EVENT_GAP_MS + 1, `reads ${reads}`);
  assert.equal(smoothShare(0, 400), 0); assert.equal(smoothShare(200, 400), 0.5); assert.equal(smoothShare(999, 400), 1);
  assert.equal(smoothShare(0, 0), 1, "no smoothing: at once");
});

t("ambienceAt: Foundry's ambience filter parameters (what layer A undoes)", () => {
  const none = { v: [0, 0, 0, 0], tint: [1, 1, 1] };
  assert.deepEqual(ambienceAt(null, true, 0.5), none);
  const u = { cycle: true, baseTint: [1, 0, 0], baseIntensity: 0, baseLuminosity: 0, baseSaturation: 0, baseShadows: 0,
    darkTint: [0.06, 0, 1], darkIntensity: 0, darkLuminosity: -0.25, darkSaturation: 0, darkShadows: 0 };
  assert.deepEqual(ambienceAt(u, false, 0.85), none, "filter off: nothing to undo");
  const a = ambienceAt(u, true, 0.85);
  // Foundry's default dark luminosity: x0.83 at darkness 0.85 (measured on the padding 2026-12-03)
  assert.ok(Math.abs(1 + a.v[0] - 0.83) < 0.002, `luminosity ${a.v[0]}`);
  assert.deepEqual(a.tint, [1, 1, 1], "no intensity: no tint");
  assert.equal(ambienceAt(u, true, 0).v[0], 0, "day: none");
  const b = ambienceAt({ ...u, baseIntensity: 0.5, darkIntensity: 1, baseLuminosity: 0.5, darkSaturation: -1, darkShadows: 1 }, true, 1);
  assert.deepEqual(b.tint, [0.06, 0, 1]); assert.equal(b.v[3], 1); assert.equal(b.v[1], -1); assert.ok(Math.abs(b.v[2] - 0.15) < 1e-9);
  assert.ok(Math.abs(ambienceAt({ ...u, cycle: false, baseLuminosity: 0.5 }, true, 1).v[0] - 0.6) < 1e-9, "no cycle: base only, x1.2");
});

t("a Level's flag over its scene's: a field the Level sets wins, an empty one is the scene's", () => {
  assert.deepEqual(mergeFlags(null, null), { mode: "", preset: "", color: "" });
  assert.deepEqual(mergeFlags({ mode: "glow", preset: "vivid", color: "#112233" }, null), { mode: "glow", preset: "vivid", color: "#112233" });
  assert.deepEqual(mergeFlags({ mode: "glow", preset: "vivid", color: "#112233" }, { mode: "average", preset: "", color: "" }), { mode: "average", preset: "vivid", color: "#112233" });
  assert.deepEqual(mergeFlags({ mode: "glow" }, { color: "#AABBCC", preset: "nonsense" }), { mode: "glow", preset: "", color: "#aabbcc" });
  const world = { mode: "primary", preset: "natural" };
  const d = resolve({ world, flag: mergeFlags({ mode: "secondary", color: "#010203" }, { mode: "glow", preset: "subtle" }) });
  assert.equal(d.mode, "glow"); assert.equal(d.preset, "subtle"); assert.equal(d.color, "#010203");
  assert.equal(resolve({ world, flag: mergeFlags(null, {}) }).mode, "primary", "neither sets it: the world's");
});

t("BH6-EG1: the glow window's Save writes only what the GM changed since it was drawn", () => {
  const custom = cleanGlow({ ...PRESET_VALUES.natural, reach: 9 });
  const shown = { preset: "natural", glow: glowOf("natural", custom), tone: cleanTone({}) };
  // nothing touched: nothing written (another GM's tone / custom glow saved meanwhile stays)
  assert.deepEqual(glowWrites(shown, { preset: "natural", glow: { ...PRESET_VALUES.natural }, tone: cleanTone({}) }), {});
  // only the tone changed: only the tone (the stored custom glow is not replaced by the natural sliders)
  const tone = cleanTone({ lMin: 0.12, lMax: 0.3, sat: 0.9 });
  assert.deepEqual(glowWrites(shown, { preset: "natural", glow: { ...PRESET_VALUES.natural }, tone }), { tone });
  // a preset chosen: the preset and its sliders
  assert.deepEqual(glowWrites(shown, { preset: "vivid", glow: { ...PRESET_VALUES.vivid }, tone: cleanTone({}) }), { glow: cleanGlow(PRESET_VALUES.vivid), preset: "vivid" });
  // a switch to custom with the sliders as shown: the shown sliders are what custom keeps
  assert.deepEqual(glowWrites(shown, { preset: "custom", glow: { ...PRESET_VALUES.natural }, tone: cleanTone({}) }), { glow: cleanGlow(PRESET_VALUES.natural), preset: "custom" });
});

console.log(`test-core: ${n} passed`);
