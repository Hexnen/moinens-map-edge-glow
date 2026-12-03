// node dev/test-core.mjs — modes, presets, cleaning, the world -> scene -> client merge, the flat colours, falloff curves
import assert from "node:assert/strict";
import { MODES, PRESET_VALUES, GLOW_RANGES, resolve, cleanFlag, cleanGlow, cleanTone, cleanHex, glowOf, flatColors, flatHexFor, falloff, falloffIndex, ease, labOfHex } from "../scripts/core.mjs";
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

console.log(`test-core: ${n} passed`);
