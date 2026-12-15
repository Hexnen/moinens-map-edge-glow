// bughunt 7 (no Foundry): the first visit of a map not read yet. While its picture is being read the previous scene's colour
// stays on the board (the transition starts from it); it used to drop to Foundry's own colour for those frames.
import assert from "node:assert/strict";

const hooks = new Map();
globalThis.Hooks = {
  on: (h, f) => { (hooks.get(h) ?? hooks.set(h, []).get(h)).push(f); },
  once: (h, f) => globalThis.Hooks.on(h, f)
};
const call = (h, ...a) => { for (const f of hooks.get(h) ?? []) f(...a); };

const rgb = { current: [200, 40, 40] };
globalThis.HTMLVideoElement = class {};
class Obj { constructor() { this.state = {}; this.children = []; } addAttribute() { return this; } addIndex() { return this; } destroy() {} }
globalThis.PIXI = {
  Texture: { EMPTY: {}, WHITE: {} }, Geometry: Obj, Mesh: Obj,
  Shader: { from: (v, f, uniforms) => ({ uniforms, destroy() {} }) },
  RenderTexture: { create: ({ width, height }) => ({ width, height, frame: { x: 0, y: 0, width, height }, baseTexture: { width, height, resolution: 1 }, destroy() {} }) },
  UPDATE_PRIORITY: { UTILITY: -50 }
};
const renderer = {
  render() {}, background: {},
  extract: { pixels: (rt) => { const d = new Uint8Array(rt.width * rt.height * 4); for (let i = 0; i < d.length; i += 4) d.set([...rgb.current, 255], i); return d; } }
};
const later = [], ticking = new Set();
const ticker = { add: (f) => ticking.add(f), remove: (f) => ticking.delete(f), addOnce: (f) => later.push(f) };
const frames = async () => { for (let i = 0; i < 6; i++) { for (const f of later.splice(0)) f(); await new Promise((r) => setTimeout(r, 0)); } };

const settings = { mode: "average", transitionMs: 800, enabled: true, quality: "high", live: "off" };
let initialised = 0;
globalThis.window = { matchMedia: () => ({ matches: false }) };
globalThis.foundry = {
  applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (C) => C } },
  utils: { Color: { from: (s) => ({ css: s, rgb: [0, 0, 0], multiply() { return this; } }) } }
};
globalThis.game = { ready: true, user: { isGM: true }, settings: { get: (m, k) => settings[k] } };
const scene = (id) => {
  const mesh = { visible: true, texture: { frame: { x: 0, y: 0, width: 64, height: 64 }, baseTexture: { valid: true, uid: id, resolution: 1 } } };
  globalThis.canvas = {
    ready: true, scene: { id, flags: {} }, level: { id: `l-${id}`, flags: {}, background: { src: `${id}.webp` } },
    primary: { background: mesh }, environment: { initialize: () => { initialised++; } }, app: { renderer, ticker }
  };
};

const M = await import("../scripts/main.mjs");
const mod = {};
globalThis.game.modules = { get: () => mod };
// the api (debug) is put on the module in init; the settings registration and the scene tab need more Foundry than this test has
game.settings.register = () => {}; game.settings.registerMenu = () => {};
globalThis.foundry.data = { fields: new Proxy({}, { get: () => class {} }) };
call("init"); call("setup");

/** Foundry's canvas draw of a scene: the environment asks for colours, then canvasReady */
async function visit(id, colour) {
  rgb.current = colour;
  scene(id);
  const config = {};
  call("configureCanvasEnvironment", config);
  call("canvasReady");
  return config;
}

await visit("a", [200, 40, 40]);
await frames();
for (const f of [...ticking]) f();
const first = mod.api.debug().shown;
assert.ok(first, "the first scene's colour is shown once its map is read");

call("tearDownPrimaryCanvasGroup");
initialised = 0;
const config = await visit("b", [40, 40, 200]);
assert.equal(config.backgroundColor, first, "the new board starts from the previous scene's colour");
// canvasReady's refresh runs after one rendered frame; the map's read is still under way then
for (const f of later.splice(0)) f();
for (const f of later.splice(0)) f();
assert.equal(mod.api.debug().shown, first, "while the map is read the previous colour stays");
assert.equal(initialised, 0, "and the board is not reset to Foundry's own colour");
await frames();
assert.equal(mod.api.debug().anim, true, "the transition to the new map's colour runs once the map is read");
M.decision(); // (export still there)
console.log("test-first-visit: OK");
process.exit(0);
