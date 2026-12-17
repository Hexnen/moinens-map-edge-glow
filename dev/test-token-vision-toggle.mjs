// bughunt 8 (no Foundry): the GM switches a scene's token vision while a player is on it. What the player's board shows depends
// on it (a flat colour is then picked from the explored part of the map only), so it is worked out again, not only the layer.
import assert from "node:assert/strict";

const hooks = new Map();
globalThis.Hooks = {
  on: (h, f) => { (hooks.get(h) ?? hooks.set(h, []).get(h)).push(f); },
  once: (h, f) => globalThis.Hooks.on(h, f)
};
const call = (h, ...a) => { for (const f of hooks.get(h) ?? []) f(...a); };

globalThis.HTMLVideoElement = class {};
class Obj { constructor() { this.state = {}; this.children = []; } addAttribute() { return this; } addIndex() { return this; } destroy() {} }
globalThis.PIXI = { Texture: { EMPTY: {}, WHITE: {} }, UPDATE_PRIORITY: { UTILITY: -50 }, Geometry: Obj, Mesh: Obj, Shader: { from: (v, f, uniforms) => ({ uniforms, destroy() {} }) },
  RenderTexture: { create: ({ width, height }) => ({ width, height, frame: { x: 0, y: 0, width, height }, baseTexture: { width, height, resolution: 1 }, destroy() {} }) } };
const renderer = {
  render() {}, background: {},
  extract: { pixels: (rt) => { const d = new Uint8Array(rt.width * rt.height * 4); for (let i = 0; i < d.length; i += 4) d.set([200, 40, 40, 255], i); return d; } }
};
const later = [], ticking = new Set();
const ticker = { add: (f) => ticking.add(f), remove: (f) => ticking.delete(f), addOnce: (f) => later.push(f) };
const frames = async () => { for (let i = 0; i < 6; i++) { for (const f of later.splice(0)) f(); await new Promise((r) => setTimeout(r, 0)); } };

const settings = { mode: "average", transitionMs: 0, enabled: true, quality: "high", live: "off", overFog: true };
globalThis.window = { matchMedia: () => ({ matches: false }) };
globalThis.foundry = {
  applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (C) => C } },
  utils: { Color: { from: (s) => ({ css: s, rgb: [0, 0, 0], multiply() { return this; } }) },
    hasProperty: (o, k) => k.split(".").reduce((x, p) => x?.[p], o) !== undefined }
};
globalThis.game = { ready: true, user: { isGM: false }, settings: { get: (m, k) => settings[k] } };
const scene = { id: "a", flags: {}, tokenVision: false };
globalThis.canvas = {
  ready: true, scene, level: { id: "l", flags: {}, background: { src: "a.webp" } },
  primary: { background: { visible: true, texture: { frame: { x: 0, y: 0, width: 64, height: 64 }, baseTexture: { valid: true, uid: 1, resolution: 1 } } } },
  environment: { initialize: () => {} }, app: { renderer, ticker }, tokens: { placeables: [] },
  dimensions: { sceneRect: { x: 0, y: 0, width: 640, height: 640 } },
  fog: { isPointExplored: () => false }
};

await import("../scripts/main.mjs");
const mod = {};
globalThis.game.modules = { get: () => mod };
game.settings.register = () => {}; game.settings.registerMenu = () => {};
globalThis.foundry.data = { fields: new Proxy({}, { get: () => class {} }) };
call("init"); call("setup");
call("configureCanvasEnvironment", {});
call("canvasReady");
await frames();
const open = mod.api.debug().shown;
assert.ok(open, "without token vision the map's colour is shown");

scene.tokenVision = true;
call("updateScene", scene, { tokenVision: true });
assert.equal(mod.api.debug().shown, "", "token vision on, nothing explored: the map's colour is no longer shown");

scene.tokenVision = false;
call("updateScene", scene, { tokenVision: false });
assert.equal(mod.api.debug().shown, open, "token vision off again: the map's colour is back");
console.log("test-token-vision-toggle: OK");
process.exit(0);
