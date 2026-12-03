// Moinen's Map Edge Glow: the grey round a scene's map takes the map's colour.
//   Flat modes (main / second / average colour): one colour through Foundry's own configureCanvasEnvironment hook. Foundry
//   clears the board with it; no mesh, nothing per frame.
//   Edge glow: the flat average as the background plus one mesh round the map (glow-mesh.mjs) whose edge texture is baked
//   once per change: the map read back small on the GPU (shared/color pixels-gpu), its edge bands, blurred along the edge and
//   toned (analyse.mjs).
// Everything is per client and deterministic (every client computes the same), nothing is written to the server unless the
// GM saves a fixed colour in a scene.
import { MODULE_ID, MODES, PRESETS, QUALITIES, TRANSITION_RANGE, PRESET_VALUES, resolve, cleanFlag, cleanGlow, cleanTone, flatColors, flatHexFor, labOfHex, falloffIndex, ease } from "./core.mjs";
import { analyse, edgesOf, bakeEdge } from "./analyse.mjs";
import { GlowMesh } from "./glow-mesh.mjs";
import { readTexture, forgetTexture, disposeReader, mixOklab, fromOklab, hex, VERSION as COLOR_VERSION } from "./shared/color/index.mjs";
import { registerSceneConfig } from "./scene-config.mjs";
import { GlowConfig } from "./glow-config.mjs";

const READ_SIDE = 256;            // the map is read at most 256 px on its longer side
const CACHE_MAX = 12;             // analyses kept (per map picture)

/** analyses per map: key -> {pix, an, edges: Map(depth -> edges), bakes: Map(key -> Uint8Array), video} (LRU) */
const cache = new Map();
const stats = { analyses: 0, analyseMs: [], bakes: 0, bakeMs: [], meshes: 0, meshesDestroyed: 0, transitions: 0, conflicts: 0 };

const state = {
  shown: null,          // OKLab of the background colour on screen now (survives scene changes: the next scene starts from it)
  shownHex: "",
  mesh: null,           // GlowMesh on the board, or null
  anim: null,           // {from, to, fadeFrom, fadeTo, t0, ms, after}
  tick: null,           // the ticker callback while a transition runs
  preview: null,        // {sceneId, flag}: a SceneConfig tab's unsaved values (this client only)
  worldPreview: null,   // the glow settings window's unsaved values (this client only)
  videoTimer: null,
  warned: new Set()
};

/* -------------------------------------------- */
/*  Settings                                    */
/* -------------------------------------------- */

const get = (k) => { try { return game.settings.get(MODULE_ID, k); } catch { return undefined; } };

function worldNow() {
  const w = { mode: get("mode"), preset: get("preset"), glow: get("glow"), tone: get("tone"), transitionMs: get("transitionMs") };
  return state.worldPreview ? { ...w, ...state.worldPreview } : w;
}
const clientNow = () => ({ enabled: get("enabled") !== false, quality: get("quality") });

/** What this client shows on `scene` (default the board's) */
export function decision(scene = canvas?.scene) {
  const flag = state.preview && state.preview.sceneId === scene?.id ? state.preview.flag : scene?.flags?.[MODULE_ID];
  return resolve({ world: worldNow(), flag, client: clientNow() });
}

function registerSettings() {
  const F = foundry.data.fields;
  const choices = (list, prefix) => Object.fromEntries(list.map((k) => [k, `MMEG.${prefix}.${k}`]));
  const onChange = () => refresh("setting");
  game.settings.register(MODULE_ID, "mode", {
    name: "MMEG.Settings.Mode.Name", hint: "MMEG.Settings.Mode.Hint", scope: "world", config: true,
    type: new F.StringField({ required: true, choices: choices(MODES, "Mode"), initial: "glow" }), onChange
  });
  game.settings.register(MODULE_ID, "preset", {
    name: "MMEG.Settings.Preset.Name", hint: "MMEG.Settings.Preset.Hint", scope: "world", config: true,
    type: new F.StringField({ required: true, choices: choices(PRESETS, "Preset"), initial: "natural" }), onChange
  });
  game.settings.register(MODULE_ID, "transitionMs", {
    name: "MMEG.Settings.Transition.Name", hint: "MMEG.Settings.Transition.Hint", scope: "world", config: true,
    type: new F.NumberField({ required: true, min: TRANSITION_RANGE[0], max: TRANSITION_RANGE[1], step: TRANSITION_RANGE[2], initial: TRANSITION_RANGE[3] }),
    onChange
  });
  game.settings.register(MODULE_ID, "glow", { scope: "world", config: false, type: Object, default: { ...PRESET_VALUES.natural }, onChange });
  game.settings.register(MODULE_ID, "tone", { scope: "world", config: false, type: Object, default: cleanTone({}), onChange });
  game.settings.registerMenu(MODULE_ID, "glowConfig", {
    name: "MMEG.Settings.Menu.Name", label: "MMEG.Settings.Menu.Label", hint: "MMEG.Settings.Menu.Hint",
    icon: "fa-solid fa-sliders", type: GlowConfig, restricted: true
  });
  game.settings.register(MODULE_ID, "enabled", {
    name: "MMEG.Settings.Enabled.Name", hint: "MMEG.Settings.Enabled.Hint", scope: "client", config: true,
    type: new F.BooleanField({ initial: true }), onChange
  });
  game.settings.register(MODULE_ID, "quality", {
    name: "MMEG.Settings.Quality.Name", hint: "MMEG.Settings.Quality.Hint", scope: "client", config: true,
    type: new F.StringField({ required: true, choices: choices(QUALITIES, "Quality"), initial: "high" }), onChange
  });
}

/* -------------------------------------------- */
/*  Reading the map                             */
/* -------------------------------------------- */

const background = () => canvas?.primary?.background ?? null;
const isVideo = (tex) => !!tex?.baseTexture?.resource?.source && tex.baseTexture.resource.source instanceof HTMLVideoElement;
const keyOf = (src, tex) => `${src || "?"}|${tex?.baseTexture?.uid ?? ""}`;

function remember(key, entry) {
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return entry;
}

/** The analysis of a texture (cached; a video is read from its current frame). null when it cannot be read. */
export function entryOfTexture(tex, src = "", { fresh = false, cachedOnly = false } = {}) {
  if (!tex || tex === PIXI.Texture.EMPTY || !tex.baseTexture?.valid) return null;
  const key = keyOf(src, tex), video = isVideo(tex);
  if (!fresh && cache.has(key)) { const e = cache.get(key); cache.delete(key); cache.set(key, e); return e; }
  if (cachedOnly) return null;
  const t0 = performance.now();
  let pix = null;
  try { pix = readTexture(tex, { maxSide: READ_SIDE, cache: false }); } catch (e) { warnOnce("read", e); }
  if (!pix) return null;
  const an = analyse(pix);
  const ms = performance.now() - t0;
  stats.analyses++; stats.analyseMs.push(+ms.toFixed(2)); if (stats.analyseMs.length > 50) stats.analyseMs.shift();
  return remember(key, { key, pix, an, edges: new Map(), bakes: new Map(), video });
}

/** The board's map analysis (null: no map picture or nothing readable) */
function entryNow({ fresh = false, cachedOnly = false } = {}) {
  const mesh = background();
  if (!mesh || mesh.destroyed || !mesh.visible) return null;
  return entryOfTexture(mesh.texture, canvas.level?.background?.src ?? "", { fresh, cachedOnly });
}

/** The baked edge texture of an entry for these glow options and map size (cached per entry) */
function bakeOf(entry, glow, W, H) {
  const key = [glow.depth, glow.blur, glow.sides, glow.saturation, glow.lMin, glow.lMax, Math.round((W / H) * 1000)].join("|");
  if (entry.bakes.has(key)) return entry.bakes.get(key);
  const t0 = performance.now();
  let edges = entry.edges.get(glow.depth);
  if (!edges) { edges = edgesOf(entry.pix, entry.an.trim, glow.depth); entry.edges.set(glow.depth, edges); }
  const data = bakeEdge(edges, W, H, glow);
  stats.bakes++; stats.bakeMs.push(+(performance.now() - t0).toFixed(2)); if (stats.bakeMs.length > 50) stats.bakeMs.shift();
  entry.bakes.set(key, data);
  if (entry.bakes.size > 8) entry.bakes.delete(entry.bakes.keys().next().value);
  return data;
}

function warnOnce(tag, e) {
  if (state.warned.has(tag)) return;
  state.warned.add(tag);
  console.warn(`${MODULE_ID} | ${tag}`, e);
}

/* -------------------------------------------- */
/*  The colour on the board                     */
/* -------------------------------------------- */

/** The target of the board now: {d, hex, lab, entry} (hex "" = Foundry's own colour) */
function targetNow({ cachedOnly = false } = {}) {
  const d = decision();
  if (!canvas?.ready && !canvas?.scene) return { d, hex: "", lab: null, entry: null };
  const entry = d.mode === "off" ? null : entryNow({ cachedOnly });
  const colors = entry ? flatColors(entry.an, d.tone) : null;
  const h = flatHexFor(d.mode, colors, d.color);
  return { d, hex: h, lab: h ? labOfHex(h) : null, entry };
}

/** configureCanvasEnvironment: Foundry asks for the scene's colours (every canvas draw, darkness change, preview). */
function onConfigure(config) {
  try {
    if (!canvas?.scene) return;
    if (config.backgroundColor !== undefined && config.backgroundColor !== null) {
      // a caller passed its own colour (the scene configuration's preview, another module): theirs wins
      if (state.shownHex) stats.conflicts++;
      return;
    }
    if (!state.shownHex) {
      // a map read before gives its colour at once; a new one is read after the board's first frame (canvasReady): until
      // then the previous scene's colour stays (the transition starts from it), or Foundry's own on the first scene
      const t = targetNow({ cachedOnly: true });
      if (t.hex) startColour(t.d, t.lab);
      else if (t.d.mode !== "off" && state.shown && wantsTransition(t.d)) setShown(state.shown);
      else return;
    }
    config.backgroundColor = state.shownHex;
  } catch (e) { warnOnce("configure", e); }
}

/** The first colour of a new board: the previous scene's when a transition will run from it (canvasReady), else the target. */
function startColour(d, target) {
  setShown(state.shown && wantsTransition(d) ? state.shown : target);
}

function setShown(lab) {
  state.shown = lab;
  state.shownHex = lab ? hex(fromOklab(lab)) : "";
}

const reducedMotion = () => { try { return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false; } catch { return false; } };
const wantsTransition = (d) => d.transitionMs > 0 && !reducedMotion();

/** Puts a colour on the board at once, without a full environment initialisation (used every frame of a transition). */
function paint(lab) {
  setShown(lab);
  const C = foundry.utils.Color, env = canvas?.environment;
  if (!env?.colors || !canvas.primary) return;
  const c = C.from(state.shownHex);
  env.colors.sceneBackground = c;
  env.colors.rendererBackground = c.multiply(env.colors.background);
  canvas.app.renderer.background.color = env.colors.rendererBackground;
  canvas.primary._backgroundColor = c.rgb;
  state.mesh?.setLook({ base: state.shownHex });
}

/* -------------------------------------------- */
/*  The glow mesh                               */
/* -------------------------------------------- */

function destroyMesh() {
  if (!state.mesh) return;
  state.mesh.destroy();
  state.mesh = null;
  stats.meshesDestroyed++;
}

/** Builds or updates the glow mesh for decision d (entry = the map's analysis). false when there is nothing to show. */
function ensureMesh(d, entry) {
  const dims = canvas.dimensions, primary = canvas.primary;
  if (!entry || !dims || !primary) { destroyMesh(); return false; }
  const map = dims.sceneRect, W = map.width, H = map.height;
  const data = bakeOf(entry, d.glow, W, H);
  if (!data) { destroyMesh(); return false; }
  if (!state.mesh || state.mesh.destroyed) {
    state.mesh = new GlowMesh();
    stats.meshes++;
  }
  const m = state.mesh;
  if (m.mesh.parent !== primary) primary.addChild(m.mesh);
  m.setEdge(data);
  m.setRect(map, d.glow.reach * dims.size, dims.rect);
  m.setLook({ base: state.shownHex || undefined, strength: d.glow.strength, falloff: falloffIndex(d.glow.falloff), dither: true });
  return true;
}

/* -------------------------------------------- */
/*  Refresh and transitions                     */
/* -------------------------------------------- */

function stopAnim() {
  if (state.tick) canvas?.app?.ticker?.remove(state.tick);
  state.tick = null;
  state.anim = null;
}

function step() {
  const a = state.anim;
  if (!a || !canvas?.ready) return stopAnim();
  const k = Math.min(1, (performance.now() - a.t0) / a.ms), e = ease(k);
  if (a.from && a.to) paint(mixOklab(a.from, a.to, e));
  if (state.mesh) state.mesh.amount = a.fadeFrom + (a.fadeTo - a.fadeFrom) * e;
  if (k >= 1) { const after = a.after; stopAnim(); after?.(); }
}

/**
 * Brings the board to what the settings say: the colour (with a transition from what is shown), the glow mesh built, faded in
 * or out. reason: "ready" (a new canvas), "setting", "flag", "preview", "video", "api".
 */
export function refresh(reason = "api") {
  if (!canvas?.ready || !canvas.scene) return;
  try {
    const t = targetNow(), d = t.d;
    stopAnim();
    if (!t.hex) {
      // Foundry's own colour again (mode off, the client switched off, no map)
      const had = !!state.shownHex || !!state.mesh;
      destroyMesh();
      setShown(null);
      if (had) canvas.environment.initialize();
      return;
    }
    // from what is on the board: our colour, else Foundry's own (the first scene, a map read only now)
    const wasShown = state.shownHex ? state.shown : labOfFoundry();
    const glow = d.mode === "glow" && ensureMesh(d, t.entry);
    if (!glow && state.mesh) {
      // glow -> flat: fade the glow out, then drop it
      const m = state.mesh;
      if (wantsTransition(d)) state.anim = { from: wasShown ?? t.lab, to: t.lab, fadeFrom: m.amount, fadeTo: 0, t0: performance.now(), ms: d.transitionMs, after: () => { if (state.mesh === m) destroyMesh(); } };
      else destroyMesh();
    } else if (wantsTransition(d) && (wasShown || (glow && state.mesh.amount < 1))) {
      state.anim = { from: wasShown ?? t.lab, to: t.lab, fadeFrom: glow ? state.mesh.amount : 0, fadeTo: glow ? 1 : 0, t0: performance.now(), ms: d.transitionMs };
      stats.transitions++;
    } else if (glow) state.mesh.amount = 1;
    if (state.anim) {
      state.tick = step;
      canvas.app.ticker.add(step);
      step();
    } else paint(t.lab);
    if (d.fellBack) warnOnce("low", `${MODULE_ID} | low quality on this client: the glow shows as the flat average colour`);
    // a video map: read again once its frames run (the first frame may be black)
    if (t.entry?.video && reason === "ready") {
      clearTimeout(state.videoTimer);
      state.videoTimer = setTimeout(() => { entryNow({ fresh: true }); refresh("video"); }, 1500);
    }
  } catch (e) { warnOnce("refresh", e); }
}

/* -------------------------------------------- */
/*  Lifecycle                                   */
/* -------------------------------------------- */

/** Foundry's background colour on the board now (OKLab), null when unknown */
function labOfFoundry() {
  try { const c = canvas.environment?.colors?.sceneBackground; return c ? labOfHex(c.css) : null; } catch { return null; }
}

function onDrawPrimary() {
  // a map read before (a scene visited again): its glow is built now, faded out, and canvasReady fades it in. A new map is
  // read only after the board's first frame, when Foundry has uploaded it to the GPU (reading it here would make us pay
  // its upload: ~240 ms for a 5k x 6.6k map, a long task)
  try {
    const d = decision();
    if (d.mode === "off") return;
    const entry = entryNow({ cachedOnly: true });
    if (d.mode === "glow" && entry) {
      if (!state.shownHex) {
        const h = flatHexFor(d.mode, flatColors(entry.an, d.tone), d.color);
        if (h) startColour(d, labOfHex(h));
      }
      if (ensureMesh(d, entry)) state.mesh.amount = state.shown && wantsTransition(d) ? 0 : 1;
    }
  } catch (e) { warnOnce("draw", e); }
}

function onTearDownPrimary() {
  stopAnim();
  clearTimeout(state.videoTimer);
  destroyMesh();
  // keep state.shown (the next scene starts from it) but forget that it is on this board
  state.shownHex = "";
}

function onUpdateScene(scene, changes) {
  if (scene.id !== canvas?.scene?.id) return;
  if (foundry.utils.hasProperty(changes, `flags.${MODULE_ID}`) || foundry.utils.hasProperty(changes, `flags.-=${MODULE_ID}`)) refresh("flag");
}

/** a SceneConfig tab's unsaved values (null = the saved ones again) */
export function setPreview(scene, flag) {
  const next = flag ? { sceneId: scene.id, flag: cleanFlag(flag) } : null;
  if (!next && !state.preview) return;
  state.preview = next;
  if (scene.id === canvas?.scene?.id) refresh("preview");
}

/** the glow settings window's unsaved values (null = the saved ones again) */
export function setWorldPreview(values) {
  state.worldPreview = values ? { ...values, glow: cleanGlow(values.glow), tone: cleanTone(values.tone) } : null;
  refresh("preview");
}

/** The colours of a scene's map for the configuration tab and the API: {primary, secondary, average (each {hex}), edge: Uint8Array | null, src} */
export async function colorsOf(scene = canvas?.scene, { glow = null, tone = null } = {}) {
  if (!scene) return null;
  const onBoard = scene.id === canvas?.scene?.id;
  let entry = null, src = "";
  if (onBoard) { entry = entryNow(); src = canvas.level?.background?.src ?? ""; }
  else {
    const level = scene.initialLevel ?? scene.firstLevel ?? null;
    src = level?.background?.src ?? "";
    if (src) {
      try { entry = entryOfTexture(await foundry.canvas.loadTexture(src), src); } catch (e) { warnOnce("preview read", e); }
    }
  }
  if (!entry) return { src, primary: null, secondary: null, average: null, edge: null };
  const d = decision(scene);
  const colors = flatColors(entry.an, tone ?? d.tone);
  const dims = onBoard ? canvas.dimensions.sceneRect : { width: scene.width ?? entry.pix.w, height: scene.height ?? entry.pix.h };
  const edge = bakeOf(entry, glow ?? d.glow, dims.width, dims.height);
  return { src, ...colors, edge };
}

function api() {
  return {
    version: 1,
    colorsOf,
    /** read the board's map again and redraw the colour / glow */
    rebake() { const e = entryNow(); if (e) cache.delete(e.key); entryNow({ fresh: true }); refresh("api"); },
    /** GM: the world's mode ("off" | "primary" | "secondary" | "average" | "glow") */
    async setMode(mode) { if (!MODES.includes(mode)) throw new Error(`${MODULE_ID} | unknown mode ${mode}`); return game.settings.set(MODULE_ID, "mode", mode); },
    decision,
    /** dev: counters and timings; the mesh, the cache */
    debug: () => ({ stats, cache: [...cache.keys()], shown: state.shownHex, mesh: state.mesh, anim: !!state.anim, colorLib: COLOR_VERSION })
  };
}

Hooks.once("init", () => {
  registerSettings();
  registerSceneConfig({ setPreview, colorsOf });
  GlowConfig.preview = setWorldPreview;
  const mod = game.modules.get(MODULE_ID);
  if (mod) mod.api = api();
});

// registered late (setup, after every module's init) so a module that sets the colour in the same hook is seen as a conflict
Hooks.once("setup", () => Hooks.on("configureCanvasEnvironment", onConfigure));
Hooks.on("drawPrimaryCanvasGroup", onDrawPrimary);
Hooks.on("tearDownPrimaryCanvasGroup", onTearDownPrimary);
/** fn after the board's next rendered frame (a ticker callback after the render) on the same scene */
function afterFrame(fn) {
  const id = canvas.scene?.id, T = canvas.app.ticker;
  T.addOnce(() => T.addOnce(() => { if (canvas.ready && canvas.scene?.id === id) fn(); }, null, PIXI.UPDATE_PRIORITY.UTILITY), null, PIXI.UPDATE_PRIORITY.UTILITY);
}
Hooks.on("canvasReady", () => afterFrame(() => refresh("ready")));
Hooks.on("updateScene", onUpdateScene);
Hooks.on("canvasTearDown", () => { if (!game.ready) return; for (const e of cache.values()) if (e.video) cache.delete(e.key); });
// a context loss frees every GPU object: the reader's shader goes with it
Hooks.on("tearDownPrimaryCanvasGroup", () => { if (canvas?.app?.renderer?.gl?.isContextLost?.()) disposeReader(); });
export { forgetTexture };
