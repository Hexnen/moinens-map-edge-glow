// node dev/test-analyse.mjs — analysis of a map read (border trim, palette, mean), edge bands, the edge bake (perimeter,
// blur, tone, separate sides) and the shader's perimeter walk (its JS twin): continuous, agrees with the bake's
import assert from "node:assert/strict";
import { analyse, edgesOf, bakeEdge, perimeterAt, crop, blurLoop, blurRadii, EDGE_N, EDGE_ROWS, SEGMENTS, pictureRect, seenEdges, bandPoint, mergeSeen, scaleEdges, edgesLab, newHold, holdShare, litShare, inVisionOnly, exploredAnalysis, BG_TRIM } from "../scripts/analyse.mjs";
import { perimeterPos, ringRects, ringGeometry, frameReach, paddingOut } from "../scripts/glow-mesh.mjs";
import { toOklab, toOklch, linearToSrgb } from "../scripts/shared/color/index.mjs";
let n = 0;
const t = (name, fn) => { fn(); n++; };

const pic = (w, h, f) => { const d = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(f(x, y), (y * w + x) * 4); return { data: d, w, h }; };
const px = (bake, row, i) => [...bake.subarray((row * EDGE_N + i) * 4, (row * EDGE_N + i) * 4 + 3)];

// a map: red top half, blue bottom half, a black frame 6 px wide
const W = 200, H = 120;
const framed = pic(W, H, (x, y) => (x < 6 || y < 6 || x >= W - 6 || y >= H - 6 ? [0, 0, 0, 255] : y < H / 2 ? [200, 40, 30, 255] : [30, 60, 200, 255]));

t("analyse: the black frame is trimmed; palette and mean come from the picture inside", () => {
  const a = analyse(framed);
  assert.deepEqual(a.trim, { x0: 6, y0: 6, x1: W - 6, y1: H - 6 });
  assert.equal(a.palette.length, 2);
  const hues = a.palette.map((p) => toOklch(p.lab)[2]).sort((x, y) => x - y);
  assert.ok(hues[0] < 45 && hues[1] > 240, `red and blue: ${hues}`);
  assert.ok(a.mean.lab[0] > 0.3, "the mean is not pulled down by the frame");
});

t("analyse {palette: false} (continuous live reads): same trim and mean, no palette", () => {
  const full = analyse(framed), lean = analyse(framed, { palette: false });
  assert.deepEqual(lean.palette, []);
  assert.deepEqual(lean.trim, full.trim);
  assert.deepEqual(lean.mean, full.mean);
});

t("crop: rows copied; whole picture returned as is", () => {
  const c = crop(framed.data, W, H, { x0: 6, y0: 6, x1: 10, y1: 8 });
  assert.equal(c.w, 4); assert.equal(c.h, 2); assert.deepEqual([...c.data.subarray(0, 4)], [200, 40, 30, 255]);
  assert.equal(crop(framed.data, W, H, { x0: 0, y0: 0, x1: W, y1: H }).data, framed.data);
});

t("perimeterAt: clockwise from the top-left corner, fractions in the strips' direction", () => {
  assert.deepEqual(perimeterAt(10, 100, 50), { side: "top", f: 0.1 });
  assert.deepEqual(perimeterAt(125, 100, 50), { side: "right", f: 0.5 });
  assert.deepEqual(perimeterAt(175, 100, 50), { side: "bottom", f: 0.75 });
  { const p = perimeterAt(290, 100, 50); assert.equal(p.side, "left"); assert.ok(Math.abs(p.f - 0.2) < 1e-12); }
  assert.deepEqual(perimeterAt(310, 100, 50), { side: "top", f: 0.1 }, "wraps");
});

const a = analyse(framed);
const edges = edgesOf(framed, a.trim, 0.06);
const look = { blur: 0.6, sides: "continuous", saturation: 1.1, lMin: 0.06, lMax: 0.4 };
const bake = bakeEdge(edges, 1000, 600, look);

t("bake: N x 3 RGBA, opaque, toned into [lMin, lMax]; top edge red, bottom edge blue, sides split half and half", () => {
  assert.equal(bake.length, EDGE_N * EDGE_ROWS * 4);
  for (let i = 0; i < EDGE_N * EDGE_ROWS; i++) assert.equal(bake[i * 4 + 3], 255);
  const P = 2 * (1000 + 600), at = (s) => Math.floor((s / P) * EDGE_N);
  const L = (rgb) => toOklab(rgb)[0], hue = (rgb) => toOklch(toOklab(rgb))[2];
  for (let row = 0; row < 3; row++) for (let i = 0; i < EDGE_N; i++) { const l = L(px(bake, row, i)); assert.ok(l >= 0.06 - 0.01 && l <= 0.4 + 0.01, `L ${l}`); }
  assert.ok(hue(px(bake, 0, at(500))) < 45, "top middle red");
  assert.ok(hue(px(bake, 0, at(1000 + 600 + 500))) > 240, "bottom middle blue");
  assert.ok(hue(px(bake, 0, at(1000 + 100))) < 45, "right side, upper part red");
  assert.ok(hue(px(bake, 0, at(1000 + 500))) > 240, "right side, lower part blue");
});

t("bake: blur levels grow (the far row is smoother than the near row); blur 0 keeps all rows equal", () => {
  const jump = (row) => { let m = 0; for (let i = 0; i < EDGE_N; i++) { const p = px(bake, row, i), q = px(bake, row, (i + 1) % EDGE_N); m = Math.max(m, Math.abs(p[0] - q[0]) + Math.abs(p[2] - q[2])); } return m; };
  assert.ok(jump(2) < jump(1) && jump(1) <= jump(0), `${jump(0)} ${jump(1)} ${jump(2)}`);
  const sharp = bakeEdge(edges, 1000, 600, { ...look, blur: 0 });
  for (let i = 0; i < EDGE_N; i++) assert.deepEqual(px(sharp, 0, i), px(sharp, 2, i));
  assert.deepEqual(blurRadii(0), [0, 0, 0]);
  const r = blurRadii(1); assert.ok(r[0] < r[1] && r[1] < r[2]);
});

t("blurLoop: keeps the mean, wraps round the loop", () => {
  const nn = 64, buf = new Float32Array(nn * 3);
  buf[0] = 1; buf[1] = 1; buf[2] = 1;
  blurLoop(buf, nn, 3);
  let s = 0; for (let i = 0; i < nn; i++) s += buf[i * 3];
  assert.ok(Math.abs(s - 1) < 1e-5);
  assert.ok(buf[(nn - 1) * 3] > 0, "spread to the other end of the loop");
});

t("bake: separate sides = one colour a side, every row", () => {
  const sep = bakeEdge(edges, 1000, 600, { ...look, sides: "separate" });
  const P = 3200, at = (s) => Math.floor((s / P) * EDGE_N);
  assert.deepEqual(px(sep, 0, at(100)), px(sep, 2, at(900)));
  assert.notDeepEqual(px(sep, 0, at(500)), px(sep, 0, at(2100)));
});

t("bake: an all-clear picture gives null; clear patches are filled from their neighbours", () => {
  const clear = pic(64, 64, () => [0, 0, 0, 0]);
  assert.equal(bakeEdge(edgesOf(clear, { x0: 0, y0: 0, x1: 64, y1: 64 }, 0.06), 100, 100, look), null);
  const holed = pic(64, 64, (x, y) => (y < 8 && x < 32 ? [0, 0, 0, 0] : [40, 160, 60, 255]));
  const b = bakeEdge(edgesOf(holed, { x0: 0, y0: 0, x1: 64, y1: 64 }, 0.06), 100, 100, look);
  for (let i = 0; i < EDGE_N; i++) assert.ok(toOklch(toOklab(px(b, 0, i)))[2] > 100, "green everywhere");
});

t("shader walk: distance, side positions as the bake's, continuous round the corners", () => {
  const R = [100, 50, 1100, 650], rho = 80, W2 = 1000, H2 = 600;
  assert.deepEqual(perimeterPos(600, 10, R, rho), { d: 40, s: 500 });
  assert.deepEqual(perimeterPos(1150, 350, R, rho), { d: 50, s: W2 + 300 });
  assert.deepEqual(perimeterPos(600, 700, R, rho), { d: 50, s: W2 + H2 + 500 });
  assert.deepEqual(perimeterPos(20, 350, R, rho), { d: 80, s: 2 * W2 + H2 + 300 });
  // the bake's perimeterAt agrees on the sides
  assert.equal(perimeterAt(perimeterPos(600, 10, R, rho).s, W2, H2).side, "top");
  assert.equal(perimeterAt(perimeterPos(20, 350, R, rho).s, W2, H2).side, "left");
  // walk a circle of radius 60 round the whole map: s never jumps (beyond the loop's wrap)
  const P = 2 * (W2 + H2);
  const path = [];
  for (let x = 40; x <= 1160; x += 2) path.push([x, -10]);
  for (let y = -10; y <= 710; y += 2) path.push([1160, y]);
  for (let x = 1160; x >= 40; x -= 2) path.push([x, 710]);
  for (let y = 710; y >= -10; y -= 2) path.push([40, y]);
  let last = null;
  for (const [x, y] of path) {
    const { s } = perimeterPos(x, y, R, rho);
    if (last !== null) { let ds = Math.abs(s - last); ds = Math.min(ds, P - ds); assert.ok(ds < 12, `jump ${ds} at ${x},${y}`); }
    last = s;
  }
});

t("ring: four bands clipped to the scene's rect; geometry 4 vertices / 6 indices a band", () => {
  const map = { x: 100, y: 100, width: 800, height: 600 }, bounds = { x: 0, y: 0, width: 1000, height: 800 };
  const r = ringRects(map, 400, bounds);
  assert.equal(r.length, 4);
  assert.deepEqual(r[0], [0, 0, 1000, 100]);
  assert.deepEqual(r[3], [900, 100, 1000, 700]);
  assert.equal(ringRects(map, 100, map).length, 0, "clipped to the map itself: nothing");
  // unclipped (how the board draws it): a scene without padding still gets its ring past the scene's rect
  const free = ringRects(map, 100);
  assert.equal(free.length, 4);
  assert.deepEqual(free[0], [0, 0, 1000, 100]);
  assert.deepEqual(free[2], [0, 100, 100, 700]);
  assert.ok(frameReach(map) >= 20 * 800, "layer B's frame reaches far past any view");
  const g = ringGeometry(r); assert.equal(g.pos.length, 32); assert.equal(g.idx.length, 24);
});

// the seen source: a copy of the screen 200 x 100 (device 400 x 200 at res 1, the stage: scene x 0.5, moved by 20, 10)
const VIEW = { a: 0.5, d: 0.5, tx: 20, ty: 10, res: 1, W: 400, H: 200 };
t("pictureRect: the map on the copy, whole pixels inside the map only; null when off it", () => {
  // scene map 100..500 x 100..300 -> screen 70..270 x 60..160 -> copy (x 0.5) 35..135 x 30..80
  assert.deepEqual(pictureRect({ x: 100, y: 100, width: 400, height: 200 }, VIEW, 200, 100), { x0: 35, y0: 30, x1: 135, y1: 80 });
  // a fractional edge: the half pixel is left out
  assert.deepEqual(pictureRect({ x: 101, y: 100, width: 399, height: 200 }, VIEW, 200, 100), { x0: 36, y0: 30, x1: 135, y1: 80 });
  // partly off the copy: kept (the edges off screen give no pixels), wholly off: null
  assert.deepEqual(pictureRect({ x: 100, y: -1000, width: 400, height: 1300 }, VIEW, 200, 100), { x0: 35, y0: -245, x1: 135, y1: 80 });
  assert.equal(pictureRect({ x: 2000, y: 100, width: 400, height: 200 }, VIEW, 200, 100), null);
  // DPR 2: the device copy is twice the CSS size
  assert.deepEqual(pictureRect({ x: 100, y: 100, width: 400, height: 200 }, { ...VIEW, res: 2, W: 800, H: 400 }, 200, 100), { x0: 35, y0: 30, x1: 135, y1: 80 });
});

t("seenEdges: the bands come from the map's pixels on the copy (never the glow round it); off-screen sides are NaN", () => {
  // the copy: grey glow everywhere, the map red on top, blue below
  const copy = pic(200, 100, (x, y) => (x >= 35 && x < 135 && y >= 30 && y < 80 ? (y < 55 ? [220, 30, 20, 255] : [20, 40, 220, 255]) : [128, 128, 128, 255]));
  const e = seenEdges(copy, VIEW, { x: 100, y: 100, width: 400, height: 200 }, 0.06);
  const lin = (v) => ((v / 255 + 0.055) / 1.055) ** 2.4;
  assert.ok(Math.abs(e.top[0] - lin(220)) < 1e-3 && Math.abs(e.top[2] - lin(20)) < 1e-3, "top: red, no grey");
  assert.ok(Math.abs(e.bottom[2] - lin(220)) < 1e-3, "bottom: blue");
  // the map reaching far above the copy: its top band is off screen
  const tall = seenEdges(copy, VIEW, { x: 100, y: -1000, width: 400, height: 1300 }, 0.02);
  assert.ok(tall.top.every((v) => Number.isNaN(v)), "top off screen");
  assert.ok(!Number.isNaN(tall.bottom[0]));
  assert.equal(seenEdges(copy, VIEW, { x: 2000, y: 100, width: 400, height: 200 }, 0.06), null);
});

t("bandPoint: the middle of a segment's band, inside the map", () => {
  const r = { x: 0, y: 0, width: 1280, height: 640 };
  assert.deepEqual(bandPoint("top", 0, r, 0.1), { x: 5, y: 32 });
  assert.deepEqual(bandPoint("right", SEGMENTS - 1, r, 0.1), { x: 1248, y: 637.5 });
  assert.deepEqual(bandPoint("bottom", 1, r, 0.1), { x: 15, y: 608 });
});

t("mergeSeen: seen where seen (and held); unseen: the held colour fading into the fallback; never seen: the fallback", () => {
  const N = 4, mk = (v) => ({ top: new Float32Array(N * 3).fill(v), right: new Float32Array(N * 3).fill(v), bottom: new Float32Array(N * 3).fill(v), left: new Float32Array(N * 3).fill(v) });
  const fallback = mk(0.1), hold = newHold(N);
  const seen = mk(0.8); for (let k = 3; k < N * 3; k++) seen.top[k] = NaN;   // only top segment 0 seen
  const a = mergeSeen(seen, fallback, hold, 1000, 4000);
  assert.equal(a.top[0], seen.top[0]); assert.ok(Math.abs(a.top[3] - 0.1) < 1e-7, "never seen: fallback");
  assert.ok(Math.abs(a.right[0] - 0.8) < 1e-7);
  // later nothing is seen: the held colour fades with a smoothstep over holdMs (half way at holdMs / 2, gone at holdMs)
  const b = mergeSeen(null, fallback, hold, 3000, 4000);
  const want = 0.1 + (0.8 - 0.1) * 0.5;
  assert.ok(Math.abs(b.top[0] - want) < 1e-6, `${b.top[0]} vs ${want}`);
  assert.ok(Math.abs(b.top[3] - 0.1) < 1e-7);
  const c = mergeSeen(null, fallback, hold, 5000, 4000);
  assert.ok(Math.abs(c.left[0] - 0.1) < 1e-6, "long gone: the fallback");
  // scale / mean
  const s = scaleEdges(fallback, [1, 0.5, 0]); assert.ok(Math.abs(s.top[1] - 0.05) < 1e-7 && s.top[2] === 0);
  const g = edgesLab(fallback), want0 = toOklab([0.1, 0.1, 0.1].map((v) => 255 * linearToSrgb(v)));
  g.forEach((v, k) => assert.ok(Math.abs(v - want0[k]) < 1e-5));
  assert.equal(edgesLab({ top: new Float32Array(3).fill(NaN), right: new Float32Array(0), bottom: new Float32Array(0), left: new Float32Array(0) }), null);
});

t("holdShare: 1 at once, a smoothstep, exactly 0 at holdMs (the README's fade time is the real one); never held: 0", () => {
  assert.equal(holdShare(0, 3000), 1);
  assert.ok(Math.abs(holdShare(1500, 3000) - 0.5) < 1e-12);
  assert.equal(holdShare(3000, 3000), 0);
  assert.equal(holdShare(1e9, 3000), 0);
  assert.equal(holdShare(-Infinity, 3000), 0, "now - (-Infinity) is Infinity: never held");
  assert.equal(holdShare(Infinity, 3000), 0);
  for (let t = 0; t < 3000; t += 100) assert.ok(holdShare(t, 3000) >= holdShare(t + 100, 3000), "monotone");
});

t("mergeSeen with fog (a player): in vision the copy; out of vision Foundry's fog read from the copy (held lit colour fading into it); off screen the fog read last, else the estimate; lit shares", () => {
  const N = 4, mk = (v) => ({ top: new Float32Array(N * 3).fill(v), right: new Float32Array(N * 3).fill(v), bottom: new Float32Array(N * 3).fill(v), left: new Float32Array(N * 3).fill(v) });
  const vis = (on) => ({ top: Uint8Array.from(on), right: new Uint8Array(N), bottom: new Uint8Array(N), left: new Uint8Array(N) });
  const fallback = mk(0.5), hold = newHold(N), est = [];
  const fog = (on) => ({ vis: vis(on), est: (side, i) => { est.push(`${side}${i}`); return [0.01, 0.01, 0.01]; } });
  // the first copy: top 0 in vision (lit 0.8), top 1 on screen in fog (the copy shows the remembered map 0.02), the rest unexplored
  // fog on screen (black) except the right side: off screen
  const seen = mk(0); seen.top.fill(0.8, 0, 3); seen.top.fill(0.02, 3, 6); seen.right.fill(NaN);
  const a = mergeSeen(seen, fallback, hold, 1000, 3000, fog([1, 0, 0, 0]));
  assert.equal(a.top[0], seen.top[0], "in vision: the copy");
  assert.ok(Math.abs(a.top[3] - 0.02) < 1e-7, "in fog on screen: the fog as the copy shows it, never the map picture");
  assert.equal(a.left[0], 0, "unexplored on screen: as dark as the fog");
  assert.ok(Math.abs(a.right[0] - 0.01) < 1e-7, "off screen, never read, out of vision: the estimate");
  assert.ok(est.includes("right0") && !est.includes("top1"), "the estimate only where nothing was read");
  assert.equal(a.lit.top[0], 1); assert.equal(a.lit.top[3], 0); assert.equal(a.lit.left[0], 0);
  // the token walks away: top 0 now in fog on screen (remembered 0.03): the lit colour fades into it over holdMs
  seen.top.fill(0.03, 0, 3);
  const b = mergeSeen(seen, fallback, hold, 2500, 3000, fog([0, 0, 0, 0]));
  assert.ok(Math.abs(b.top[0] - (0.03 + (0.8 - 0.03) * 0.5)) < 1e-6, `half way: ${b.top[0]}`);
  assert.ok(Math.abs(b.lit.top[0] - 0.5) < 1e-9, "the floor fades with it");
  const c = mergeSeen(seen, fallback, hold, 4000, 3000, fog([0, 0, 0, 0]));
  assert.ok(Math.abs(c.top[0] - 0.03) < 1e-7, "remembered: Foundry's explored fog"); assert.equal(c.lit.top[0], 0);
  // now off screen: the fog's look read last stays (not the estimate, not the map picture)
  est.length = 0;
  const d = mergeSeen(null, fallback, hold, 9000, 3000, fog([0, 0, 0, 0]));
  assert.ok(Math.abs(d.top[0] - 0.03) < 1e-7 && Math.abs(d.top[3] - 0.02) < 1e-7);
  assert.ok(!est.includes("top0"));
  // off screen but in vision: the held lit colour fading into the fallback (as the GM's)
  const e = mergeSeen(null, fallback, hold, 9000, 3000, fog([1, 0, 0, 0]));
  assert.ok(Math.abs(e.top[0] - 0.5) < 1e-7, "held long ago: the fallback"); assert.equal(e.lit.top[0], 1);
  // lit again, then out of vision off screen: the stale fog look is forgotten (the edge is explored now): the estimate
  mergeSeen(mk(0.6), fallback, hold, 10000, 3000, fog([1, 1, 1, 1]));
  est.length = 0;
  const g = mergeSeen(null, fallback, hold, 20000, 3000, fog([0, 0, 0, 0]));
  assert.ok(est.includes("top0") && Math.abs(g.top[0] - 0.01) < 1e-7);
  assert.equal(litShare(null), 1);
  assert.ok(Math.abs(litShare(a.lit) - 1 / 16) < 1e-9);
});

t("bakeEdge with lit shares: the floor lMin only where lit (unexplored black stays black, a dark lit edge is raised)", () => {
  const N = SEGMENTS, side = (v) => new Float32Array(N * 3).fill(v);
  const e = { top: side(0), right: side(0), bottom: side(0), left: side(0) };
  const plain = bakeEdge(e, 1000, 1000, { blur: 0.6, lMin: 0.1, lMax: 0.4 });
  assert.ok(plain[0] > 0, "no lit shares: the floor raises black");
  e.lit = { top: side(0), right: side(0), bottom: side(0), left: side(0) };
  const dark = bakeEdge(e, 1000, 1000, { blur: 0.6, lMin: 0.1, lMax: 0.4 });
  for (let i = 0; i < EDGE_N * EDGE_ROWS; i++) assert.ok(dark[i * 4] <= 0 && dark[i * 4 + 1] <= 0 && dark[i * 4 + 2] <= 0, "all fog: black");
  e.lit = { top: side(1), right: side(1), bottom: side(1), left: side(1) };
  assert.deepEqual([...bakeEdge(e, 1000, 1000, { blur: 0.6, lMin: 0.1, lMax: 0.4 })], [...plain], "all lit: as before");
});

t("the background of a dark edge with a few lamps stays as dark as the edge looks; lamps still tint their own segment", () => {
  const N = SEGMENTS, dark = 0.004, lamp = [0.9, 0.45, 0.1];
  const side = () => new Float32Array(N * 3).fill(dark);
  const e = { top: side(), right: side(), bottom: side(), left: side() };
  for (const i of [10, 11, 60, 61, 100]) e.top.set(lamp, i * 3);           // 5 lamp segments of 512: 1 %
  for (let i = 30; i < 50; i++) e.left.set(lamp, i * 3);                     // a lit stretch: 20 of 512, 4 %
  const L = edgesLab(e)[0], Ldark = toOklab([255 * linearToSrgb(dark), 255 * linearToSrgb(dark), 255 * linearToSrgb(dark)])[0];
  // the old linear mean: 5 % of the segments at 0.9 / 0.45 / 0.1 -> about 0.04 light, OKLab L ~0.37 vs the dark edge's ~0.16
  assert.ok(Math.abs(L - Ldark) < 0.01, `background L ${L} vs the edge ${Ldark}`);
  assert.ok(BG_TRIM > 0.05 && BG_TRIM < 0.5);
  // a mostly lit edge (day) keeps its light: trimming is symmetric
  const day = { top: side().fill(0.5), right: side().fill(0.5), bottom: side().fill(0.5), left: side().fill(0.5) };
  for (let i = 0; i < 6; i++) day.top.set([0.002, 0.002, 0.002], i * 3);
  assert.ok(Math.abs(edgesLab(day)[0] - toOklab([188, 188, 188])[0]) < 0.01);
  // the lamp still colours its own segment in the bake (near row), well above the dark edge
  const d = bakeEdge(e, 1000, 1000, { blur: 0.6, lMin: 0.06, lMax: 0.4 });
  const at = (s) => Math.floor((s / 4000) * EDGE_N), px = (i) => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]];
  const lit = px(at(1000 * 10.5 / N)), off = px(at(1000 * 0.9));
  assert.ok(lit[0] > off[0] + 20 && lit[0] > lit[2], `lamp ${lit} vs dark ${off}`);
});

t("the map source for a player (inVisionOnly + mergeSeen fog): the map only where the vision reaches; unexplored never shows the map, not even after a fade", () => {
  const N = 4, mk = (v) => ({ top: new Float32Array(N * 3).fill(v), right: new Float32Array(N * 3).fill(v), bottom: new Float32Array(N * 3).fill(v), left: new Float32Array(N * 3).fill(v) });
  const vis = (on) => ({ top: Uint8Array.from(on), right: new Uint8Array(N), bottom: new Uint8Array(N), left: new Uint8Array(N) });
  const map = mk(0.7), hold = newHold(N), un = [0.001, 0.002, 0.003];
  const fog = (on) => ({ vis: vis(on), est: () => un });
  const m = inVisionOnly(map, vis([1, 0, 0, 0]));
  assert.equal(m.top[0], map.top[0]); assert.ok(Number.isNaN(m.top[3]) && Number.isNaN(m.left[0]), "out of vision: nothing of the map");
  assert.ok(Number.isNaN(inVisionOnly(map, null).top[0]), "no vision: nothing");
  const a = mergeSeen(m, map, hold, 1000, 3000, fog([1, 0, 0, 0]));
  assert.equal(a.top[0], map.top[0], "in vision: the map");
  for (const side of ["top", "right", "bottom", "left"]) for (let i = side === "top" ? 1 : 0; i < N; i++)
    assert.deepEqual([...a[side].subarray(i * 3, i * 3 + 3)].map((v) => +v.toFixed(6)), un, `${side}${i}: the fog, never the map`);
  // the vision leaves top 0: it fades from the map into the fog estimate, then holds the fog (never the map again)
  const b = mergeSeen(inVisionOnly(map, vis([0, 0, 0, 0])), map, hold, 2500, 3000, fog([0, 0, 0, 0]));
  assert.ok(b.top[0] < 0.7 && b.top[0] > 0.01, "half way");
  const c = mergeSeen(inVisionOnly(map, vis([0, 0, 0, 0])), map, hold, 4100, 3000, fog([0, 0, 0, 0]));
  assert.ok(Math.abs(c.top[0] - un[0]) < 1e-7, "after the fade: the fog");
  assert.equal(litShare(c.lit), 0);
});

t("exploredAnalysis (a player's flat colours): only the explored cells count; nothing explored: null", () => {
  // red left half, blue right half (with the black frame trimmed)
  const m = pic(W, H, (x, y) => (x < 6 || y < 6 || x >= W - 6 || y >= H - 6 ? [0, 0, 0, 255] : x < W / 2 ? [200, 40, 30, 255] : [30, 60, 200, 255]));
  const full = analyse(m), gw = 8, gh = 4, grid = new Uint8Array(gw * gh);
  assert.equal(exploredAnalysis(m, full.trim, grid, gw, gh), null, "nothing explored");
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw / 2; x++) grid[y * gw + x] = 1;      // the red half explored
  const e = exploredAnalysis(m, full.trim, grid, gw, gh);
  assert.ok(e.share > 0.45 && e.share < 0.55, `share ${e.share}`);
  assert.equal(e.an.palette.length, 1, "the blue half under the fog is not in the palette");
  assert.ok(toOklch(e.an.mean.lab)[2] < 45, "the mean is red, no blue in it");
  assert.deepEqual(e.an.trim, full.trim);
  grid.fill(1);
  assert.deepEqual(exploredAnalysis(m, full.trim, grid, gw, gh).an.mean, full.mean, "all explored: the map's own");
});

t("paddingOut (layers A and L): after L's multiply the board holds the levels layers C and B write, whatever the ambient; no step where need crosses a level", () => {
  for (let k = 64; k <= 255; k++) for (let c = 0; c < 200; c += 0.37) {
    const colour = c / 255, need = k / 255;
    if (colour > need) continue;                                   // need >= the glow's brightest channel
    for (const noise of [0, 0.31, 0.5, 0.999]) {
      const o = paddingOut(colour, need, noise);
      assert.equal(Math.round(o.a * o.need), o.shown, `need ${k} colour ${c} noise ${noise}`);
      assert.equal(o.shown, Math.floor(c + noise));
    }
  }
  // the owner's case (2026-12-14): background 56.31 under need 0.988: the mean stays 56.31 (before: flat 56, a rectangle)
  let sum = 0;
  for (let i = 0; i < 1000; i++) sum += Math.round(paddingOut(56.31 / 255, 56.31 / 57, (i + 0.5) / 1000).a * 252 / 255);
  assert.ok(Math.abs(sum / 1000 - 56.31) < 0.01, `mean ${sum / 1000}`);
});

console.log(`test-analyse: ${n} passed`);
