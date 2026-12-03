// node dev/preview-cpu.mjs [out.png] — the glow model on the CPU (the shader's JS twin + the real bake) round a synthetic map,
// for a look at the perimeter walk, corners, blur levels and falloff without Foundry. Writes a PNG (default dev/shots/cpu.png).
import fs from "node:fs";
import zlib from "node:zlib";
import { analyse, edgesOf, bakeEdge, EDGE_N } from "../scripts/analyse.mjs";
import { perimeterPos } from "../scripts/glow-mesh.mjs";
import { flatColors, falloff, PRESET_VALUES } from "../scripts/core.mjs";

const out = process.argv[2] ?? new URL("./shots/cpu.png", import.meta.url);
// a map 240 x 160: four coloured quadrants with stripes along the top
const MW = 240, MH = 160, map = new Uint8Array(MW * MH * 4);
for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
  let c = x < MW / 2 ? (y < MH / 2 ? [40, 140, 60] : [200, 170, 110]) : (y < MH / 2 ? [40, 80, 180] : [170, 50, 40]);
  if (y < 12 && Math.floor(x / 20) % 2) c = [230, 200, 40];
  map.set([...c, 255], (y * MW + x) * 4);
}
const pix = { data: map, w: MW, h: MH };
const an = analyse(pix), glow = { ...PRESET_VALUES.natural };
const S = 2, W = MW * S, H = MH * S, grid = 20, reach = glow.reach * grid * 2, pad = 140;
const edge = bakeEdge(edgesOf(pix, an.trim, glow.depth), W, H, glow);
const base = flatColors(an, {}).average.hex, bRGB = [1, 3, 5].map((i) => parseInt(base.slice(i, i + 2), 16) / 255);
const IW = W + 2 * pad, IH = H + 2 * pad, img = new Uint8Array(IW * IH * 3), rect = [pad, pad, pad + W, pad + H];
const rho = Math.min(reach * 0.5, W / 2, H / 2), P = 2 * (W + H);
const tex = (u, v) => { // bilinear, u repeats, v clamped to rows
  const x = ((u * EDGE_N - 0.5) % EDGE_N + EDGE_N) % EDGE_N, y = Math.min(2, Math.max(0, v * 3 - 0.5));
  const x0 = Math.floor(x), x1 = (x0 + 1) % EDGE_N, fx = x - x0, y0 = Math.floor(y), y1 = Math.min(2, y0 + 1), fy = y - y0;
  const at = (i, j, k) => edge[(j * EDGE_N + i) * 4 + k] / 255;
  return [0, 1, 2].map((k) => (at(x0, y0, k) * (1 - fx) + at(x1, y0, k) * fx) * (1 - fy) + (at(x0, y1, k) * (1 - fx) + at(x1, y1, k) * fx) * fy);
};
for (let y = 0; y < IH; y++) for (let x = 0; x < IW; x++) {
  const o = (y * IW + x) * 3;
  if (x >= rect[0] && x < rect[2] && y >= rect[1] && y < rect[3]) {
    const mx = Math.floor((x - pad) / S), my = Math.floor((y - pad) / S), i = (my * MW + mx) * 4;
    img.set([map[i], map[i + 1], map[i + 2]], o); continue;
  }
  const { d, s } = perimeterPos(x + 0.5, y + 0.5, rect, rho), t = d / reach;
  const e = tex(s / P, (Math.sqrt(Math.min(1, t)) * 2 + 0.5) / 3), k = glow.strength * falloff(t, glow.falloff);
  for (let c = 0; c < 3; c++) img[o + c] = Math.round(255 * Math.pow(Math.pow(bRGB[c], 2.2) * (1 - k) + Math.pow(e[c], 2.2) * k, 1 / 2.2));
}
// PNG
const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return ~c >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const raw = Buffer.alloc((IW * 3 + 1) * IH);
for (let y = 0; y < IH; y++) { raw[y * (IW * 3 + 1)] = 0; Buffer.from(img.buffer, y * IW * 3, IW * 3).copy(raw, y * (IW * 3 + 1) + 1); }
const hdr = Buffer.alloc(13); hdr.writeUInt32BE(IW, 0); hdr.writeUInt32BE(IH, 4); hdr[8] = 8; hdr[9] = 2;
fs.mkdirSync(new URL("./shots/", import.meta.url), { recursive: true });
fs.writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", hdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
console.log(`preview-cpu: ${IW}x${IH} -> ${out}; base ${base}`);
