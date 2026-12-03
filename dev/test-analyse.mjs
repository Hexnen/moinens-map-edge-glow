// node dev/test-analyse.mjs — analysis of a map read (border trim, palette, mean), edge bands, the edge bake (perimeter,
// blur, tone, separate sides) and the shader's perimeter walk (its JS twin): continuous, agrees with the bake's
import assert from "node:assert/strict";
import { analyse, edgesOf, bakeEdge, perimeterAt, crop, blurLoop, blurRadii, EDGE_N, EDGE_ROWS } from "../scripts/analyse.mjs";
import { perimeterPos, ringRects, ringGeometry, frameReach } from "../scripts/glow-mesh.mjs";
import { toOklab, toOklch } from "../scripts/shared/color/index.mjs";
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

console.log(`test-analyse: ${n} passed`);
