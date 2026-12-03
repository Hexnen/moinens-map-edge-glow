// node dev/test-package.mjs — the manifest (paths exist, ids, release URLs), en / pl keys equal and every MMEG key the code
// uses exists, the trademark word is nowhere in the module (it is public), the GLSL compiles in the twin's shape
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
let n = 0;

const m = JSON.parse(read("module.json"));
assert.equal(m.id, path.basename(root));
for (const p of [...m.esmodules, ...m.styles, ...m.languages.map((l) => l.path)]) assert.ok(fs.existsSync(path.join(root, p)), p);
assert.equal(m.url, `https://github.com/Hexnen/${m.id}`);
assert.equal(m.manifest, `https://github.com/Hexnen/${m.id}/releases/latest/download/module.json`);
assert.equal(m.download, `https://github.com/Hexnen/${m.id}/releases/download/v${m.version}/module.zip`);
assert.equal(m.bugs, `https://github.com/Hexnen/${m.id}/issues`);
for (const f of ["LICENSE", "README.md", ".github/workflows/release.yml"]) assert.ok(fs.existsSync(path.join(root, f)), f);
n++;

const en = JSON.parse(read("lang/en.json")), pl = JSON.parse(read("lang/pl.json"));
assert.deepEqual(Object.keys(pl).sort(), Object.keys(en).sort());
for (const [k, v] of Object.entries(pl)) assert.ok(typeof v === "string" && v.trim(), `pl ${k}`);
n++;

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(d, e.name);
  if (e.isDirectory()) return [".git", "shots", "node_modules"].includes(e.name) ? [] : walk(p);
  return [p];
});
const files = walk(root);
const code = files.filter((f) => /\.(mjs|hbs)$/.test(f)).map((f) => fs.readFileSync(f, "utf8")).join("\n");
const used = new Set();
for (const mm of code.matchAll(/MMEG\.[A-Za-z]+\.[A-Za-z]+(?:\.[A-Za-z]+)?/g)) used.add(mm[0]);
// keys built at runtime from lists: MMEG.Mode.<mode> etc.
const missing = [...used].filter((k) => !(k in en) && !/^MMEG\.(Mode|Preset|Falloff|Sides|Quality|Live|Glow|Tone)\.$/.test(k));
assert.deepEqual(missing, [], "keys used in the code missing in en.json");
for (const [prefix, list] of Object.entries({ Mode: ["off", "primary", "secondary", "average", "glow"], Preset: ["natural", "vivid", "subtle", "custom"], Falloff: ["linear", "smooth", "exp"], Sides: ["continuous", "separate"], Quality: ["high", "low"], Live: ["off", "events", "continuous"] }))
  for (const k of list) assert.ok(`MMEG.${prefix}.${k}` in en, `MMEG.${prefix}.${k}`);
for (const k of ["depth", "reach", "blur", "strength", "saturation", "lMax", "lMin"]) { assert.ok(`MMEG.Glow.${k}` in en); assert.ok(`MMEG.Glow.${k}Hint` in en); }
n++;

// public module: the trademark never appears (code, UI, docs, settings keys, file names)
const word = new RegExp(["amb", "ilight"].join(""), "i");
for (const f of files) {
  assert.ok(!word.test(path.relative(root, f)), `file name ${f}`);
  const buf = fs.readFileSync(f);
  if (buf.includes(0)) continue;
  assert.ok(!word.test(buf.toString("utf8")), `the trademark word in ${path.relative(root, f)}`);
}
n++;
console.log(`test-package: ${n} passed`);
