// node dev/test-margin.mjs — the map's device pixels as a filter frame (margin.mjs pixelFrame): exactly the pixels whose
// centres lie in the map, unchanged by PIXI's roundFrame, clipped to the target, at DPR 1 / 2 and through an SMAA-like target
import assert from "node:assert/strict";
import { pixelFrame, farPad } from "../scripts/margin.mjs";
let n = 0;
const t = (name, fn) => { fn(); n++; };
const screen = (w, h) => ({ sf: { x: 0, y: 0, width: w, height: h }, df: { x: 0, y: 0, width: w, height: h } });
// PIXI Rectangle.ceil(resolution) as roundFrame applies it (eps 0.001)
const roundFrame = (f, res) => {
  const eps = 0.001, x1 = Math.ceil((f.x + f.width - eps) * res) / res, y1 = Math.ceil((f.y + f.height - eps) * res) / res;
  const x = Math.floor((f.x + eps) * res) / res, y = Math.floor((f.y + eps) * res) / res;
  return { x, y, width: x1 - x, height: y1 - y };
};
// device pixels covered by the map under GL's centre rule
const covered = (g0, g1, res) => [Math.ceil(g0 * res - 0.5), Math.ceil(g1 * res - 0.5)];

t("the map's pixels, at DPR 1 and 2, any zoom / pan; stable through roundFrame", () => {
  for (const res of [1, 2, 1.25]) for (const a of [0.137, 0.5, 1, 1.7, 3]) for (const tx of [-333.3, 0, 12.25, 101.71]) {
    const map = { x: 400, y: 300, width: 1536, height: 1024 }, m = { a, d: a, tx, ty: tx * 0.7 };
    const f = pixelFrame(map, m, { ...screen(1600, 900), res });
    const [X0, X1] = covered(a * map.x + tx, a * (map.x + map.width) + tx, res);
    const [Y0, Y1] = covered(a * map.y + tx * 0.7, a * (map.y + map.height) + tx * 0.7, res);
    const cx0 = Math.max(0, X0), cx1 = Math.min(1600 * res, X1), cy0 = Math.max(0, Y0), cy1 = Math.min(900 * res, Y1);
    if (cx1 <= cx0 || cy1 <= cy0) { assert.equal(f.width, 0); continue; }
    assert.ok(Math.abs(f.y * res - cy0) < 1e-6 && Math.abs((f.y + f.height) * res - cy1) < 1e-6, `y ${res} ${a} ${tx}`);
    assert.ok(Math.abs(f.x * res - cx0) < 1e-6 && Math.abs((f.x + f.width) * res - cx1) < 1e-6, `x ${res} ${a} ${tx}`);
    const r = roundFrame(f, res);
    assert.ok(Math.abs(r.x - f.x) < 1e-9 && Math.abs(r.width - f.width) < 1e-9, "roundFrame keeps it");
  }
});

t("a centre on the left edge is the map's, on the right edge not (GL's rule)", () => {
  const f = pixelFrame({ x: 10.5, y: 0, width: 5, height: 10 }, { a: 1, d: 1, tx: 0, ty: 0 }, { ...screen(100, 100), res: 1 });
  assert.equal(f.x, 10); assert.equal(f.width, 5);   // pixel 10 (centre 10.5) in, pixel 15 (centre 15.5 = the right edge) out
});

t("clipped to the target; off it: empty", () => {
  const f = pixelFrame({ x: -50, y: -50, width: 200, height: 200 }, { a: 1, d: 1, tx: 0, ty: 0 }, { ...screen(100, 80), res: 1 });
  assert.deepEqual(f, { x: 0, y: 0, width: 100, height: 80 });
  const g = pixelFrame({ x: 500, y: 0, width: 10, height: 10 }, { a: 1, d: 1, tx: 0, ty: 0 }, { ...screen(100, 80), res: 1 });
  assert.equal(g.width, 0);
  assert.equal(pixelFrame({ x: 0, y: 0, width: 10, height: 10 }, { a: 1, d: 1, tx: 0, ty: 0 }, { ...screen(0, 0), res: 1 }).width, 0);
});

t("a target with its own frames (a filter texture round the stage): device = ((g - sf) * df / sf + df) * res", () => {
  const bind = { sf: { x: 20, y: 10, width: 800, height: 600 }, df: { x: 0, y: 0, width: 800, height: 600 }, res: 2 };
  const f = pixelFrame({ x: 100, y: 100, width: 300.3, height: 200 }, { a: 1, d: 1, tx: 0, ty: 0 }, bind);
  const dev = (g, o) => (g - o) * 2;
  assert.ok(Math.abs(dev(f.x, 20) - Math.ceil(dev(100, 20) - 0.5)) < 1e-6);
  assert.ok(Math.abs(dev(f.x + f.width, 20) - Math.ceil(dev(400.3, 20) - 0.5)) < 1e-6);
});
// the composite of a filter drawn at k x the target's resolution reads the last device pixel (centre w - 0.5) bilinearly from texels
// floor((w - 0.5) k - 0.5) and the next; ceil(w k) texels are drawn. Every texel that read touches must be drawn (live 2026-12-06:
// at half resolution an even-wide frame lost half the darkness of the map's last column, a bright line on the right / bottom edges)
const reads = (w, k) => Math.floor((w - 0.5) * k - 0.5) + 1;   // index of the second texel read
t("farPad: the fewest device px that make the last pixel's read land on drawn texels", () => {
  for (const k of [0.5, 0.25, 0.625 / 1.25, 1 / 3]) for (let w = 1; w < 200; w++) {
    const e = farPad(w, k);
    assert.ok(Math.ceil((w + e) * k - 1e-9) > reads(w, k), `w ${w} k ${k} e ${e}`);
    if (e > 0) assert.ok(Math.ceil((w + e - 1) * k - 1e-9) <= reads(w, k), `w ${w} k ${k}: ${e} is not the fewest`);
  }
  assert.equal(farPad(100, 0.5), 1); assert.equal(farPad(101, 0.5), 0);   // even: one px; odd: the half texel is already drawn
  assert.equal(farPad(100, 1), 0); assert.equal(farPad(100), 0); assert.equal(farPad(0, 0.5), 0);
});

t("a half-resolution layer: the frame's right / bottom ends grow by farPad, the left / top ends stay; clipped to the target", () => {
  const m = { a: 1, d: 1, tx: 0, ty: 0 };
  const f1 = pixelFrame({ x: 10, y: 20, width: 100.3, height: 51.2 }, m, { ...screen(400, 300), res: 1 }, 1);
  const f2 = pixelFrame({ x: 10, y: 20, width: 100.3, height: 51.2 }, m, { ...screen(400, 300), res: 1 }, 0.5);
  assert.deepEqual(f1, { x: 10, y: 20, width: 100, height: 51 });
  assert.deepEqual(f2, { x: 10, y: 20, width: 101, height: 51 });   // 100 wide (even): +1; 51 high (odd): as it is
  const f3 = pixelFrame({ x: 300, y: 0, width: 100, height: 10 }, m, { ...screen(400, 300), res: 1 }, 0.5);
  assert.equal(f3.x + f3.width, 400);                                // the screen's edge: never past the target
});
console.log(`test-margin: ${n} passed`);
