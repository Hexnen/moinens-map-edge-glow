// Moinen's Map Edge Glow: the grey round a scene's map takes the map's colour.
//   Flat modes (main / second / average colour): one colour through Foundry's own configureCanvasEnvironment hook. Foundry
//   clears the board with it; no mesh, nothing per frame.
//   Edge glow: the flat average as the background plus one mesh round the map (glow-mesh.mjs) whose edge texture is baked
//   once per change: the map read back small on the GPU (shared/color pixels-gpu), its edge bands, blurred along the edge and
//   toned (analyse.mjs).
//   Players on token-vision scenes: Foundry covers the padding with unexplored fog, so the colour (flat or glow) is drawn a
//   second time OVER the fog outside the map (layer B, glow-mesh.mjs), unless one of the player's own tokens stands outside the
//   map (it sees the padding round it; layer A under the fog then).
//   Live (source.mjs): the map with its tiles and moinen-maps' damage is read again on changes (coalesced, at most 2 a second),
//   and in the continuous mode every 1 / liveHz s while a video plays; changes fade over smoothMs.
//   The seen source (the glow's default, seen.mjs): every 1 / liveHz s the board's picture as THIS client sees it (lit, with
//   tiles, tokens, drawings, weather, under its fog) is copied small in the middle of a frame and the glow takes the colours of
//   the map's edge from it; edges off screen keep what was seen there last, fading into the map picture under the scene's
//   darkness; for a player, edges out of the player's vision look like Foundry's fog over them (remembered: the explored fog,
//   never explored: the unexplored fog), the toning's lightness floor only where seen. Its colours are lit already.
//   Players on token-vision scenes never see what their fog hides, whatever the source or mode: the map source's glow goes
//   through the same per-segment merge (the map picture where the player's vision reaches the edge, Foundry's fog elsewhere;
//   "tracked" below), and the flat colours are picked from the part of the map the player has explored (none: Foundry's fog).
//   The margin is the glow's alone (a TV backlight): while layer A runs, Foundry's lighting is kept on the map's pixels
//   (margin.mjs), the padding is lit only by the glow's own pass L (glow-mesh.mjs).
// Everything is per client and deterministic (every client computes the same), nothing is written to the server unless the
// GM saves a fixed colour in a scene.
import { MODULE_ID, MODES, FLAT_MODES, PRESETS, QUALITIES, LIVE, SOURCES, TRANSITION_RANGE, LIVE_HZ_RANGE, SMOOTH_RANGE, PRESET_VALUES, resolve, cleanFlag, mergeFlags, cleanGlow, cleanTone, flatColors, flatHexFor, labOfHex, falloffIndex, ease, layerFor, outside, ownOutsideOf, nextRead, toned, ambienceAt } from "./core.mjs";
import { analyse, edgesOf, bakeEdge, seenEdges, bandPoint, mergeSeen, scaleEdges, edgesLab, newHold, pictureRect, litShare, inVisionOnly, exploredAnalysis, SEGMENTS } from "./analyse.mjs";
import { SeenCapture } from "./seen.mjs";
import { MapClip } from "./margin.mjs";
import { GlowMesh, EdgeTextures } from "./glow-mesh.mjs";
import { MapSource, sourceSide, tilesOver, damageLayer, hasVideo } from "./source.mjs";
import { readTextureAsync, forgetTexture, disposeReader, mixOklab, fromOklab, oklabToLinear, hex, deltaE, sampleAt, srgbToLinear, linearToSrgb, VERSION as COLOR_VERSION } from "./shared/color/index.mjs";
import { registerSceneConfig } from "./scene-config.mjs";
import { GlowConfig } from "./glow-config.mjs";

const READ_SIDE = 256;            // the map is read at most 256 px on its longer side
const LIVE_SIDE = 128;            // live reads: 128 px (the analysis of 256 px cost ~4.7 ms, of 128 px ~1.2 ms)
const CACHE_MAX = 12;             // analyses kept (per map picture)
const OVER_FADE_MS = 300;         // layer B fading in / out (a player's token walking into / out of the padding)
const SETTLE_MS = 3000;           // moinen-maps' damage plays an entry: read once more when it has settled
const SEEN_SIDE = 256;            // the seen source: the copy of the screen is read 256 px on its longer side
const EXPLORED_GRID = 48;         // a player's flat colours: the map's exploration tested on a grid of at most 48 x 48 cells
const HOLD_MS = 3000;             // the seen source: an edge no longer seen fades (smoothstep) into the map picture's colours, for a
                                  // player into Foundry's fog over it, in 3 s

/** analyses per map: key -> {pix, an, edges: Map(depth -> edges), bakes: Map(key -> Uint8Array), video} (LRU) */
const cache = new Map();
const stats = { seenReads: 0, seenMs: [], seenAsyncMs: [], seenTests: [], seenSkipped: 0, seenOff: 0, lights: 0, lightsDestroyed: 0, captures: 0, capturesDestroyed: 0, analyses: 0, analyseMs: [], readMs: [], bakes: 0, bakeMs: [], meshes: 0, meshesDestroyed: 0, overs: 0, oversDestroyed: 0, beyonds: 0, beyondsDestroyed: 0, transitions: 0, conflicts: 0, liveReads: 0, liveMs: [], liveAsyncMs: [], liveSkipped: 0, mapBakes: 0, mapBakeMs: [], explored: 0, exploredMs: [] };
const pushMs = (arr, ms) => { arr.push(+ms.toFixed(2)); if (arr.length > 50) arr.shift(); };

const state = {
  shown: null,          // OKLab of the background colour on screen now (survives scene changes: the next scene starts from it)
  shownHex: "",
  mesh: null,           // layer A: GlowMesh round the map in the primary group (glow mode), or null
  over: null,           // layer B: GlowMesh over the fog outside the map (players on token-vision scenes), or null
  beyond: null,         // layer C: GlowMesh past the canvas rectangle (where Foundry draws nothing), or null
  border: null,         // Foundry's canvas-rectangle outline while hidden under the glow: {style, alpha} (its own alpha), or null
  light: null,          // mesh L (always with A): the padding's light, a MULTIPLY pass in the effects group, or null
  clip: new MapClip(),  // Foundry's effect layers kept on the map's pixels while A runs (margin.mjs)
  seen: null,           // the seen source: {cap: SeenCapture, hold, busy, next, tick, merged} while the glow reads the screen
  edges: null,          // EdgeTextures both layers read (glow mode), or null
  edgeData: null,       // the bake on them
  edgesLit: false,      // the bake is the seen source's (lit and darkened already: no ambient on top, layer A divides)
  overFade: null,       // {from, to, t0, ms}: layer B fading in / out
  layer: "A",           // the layer this client shows now
  ownOut: false,        // one of this user's own tokens drawn outside the map at the last check
  vision: null,         // a player's vision over the edge {key, vis, dirty, at} (visionOf), until Foundry refreshes the vision
  explored: null,       // a player's flat colours: {entry, an, dirty} the analysis of the explored part of the map (exploredAnOf)
  onExplored: null,     // the listener on canvas.fog's "explored" event while a board is up
  anim: null,           // {from, to, fadeFrom, fadeTo, t0, ms, after}
  tick: null,           // the ticker callback while anything animates (a transition, a live crossfade, layer B's fade)
  liveEntry: null,      // live: the analysis of the map as shown (with tiles / damage), null = the map picture's own
  source: null,         // live: MapSource (its RenderTexture)
  live: { timer: 0, pendingAt: null, last: null, nextTick: 0, tick: null, settle: 0 },
  preview: null,        // {sceneId, flag}: a SceneConfig tab's unsaved values (this client only)
  levelPreview: null,   // {levelId, flag}: a LevelConfig's unsaved values (this client only)
  worldPreview: null,   // the glow settings window's unsaved values (this client only)
  videoTimer: null,
  warned: new Set()
};

/* -------------------------------------------- */
/*  Settings                                    */
/* -------------------------------------------- */

const get = (k) => { try { return game.settings.get(MODULE_ID, k); } catch { return undefined; } };

function worldNow() {
  const w = { mode: get("mode"), source: get("source"), preset: get("preset"), glow: get("glow"), tone: get("tone"), transitionMs: get("transitionMs"), overFog: get("overFog"), live: get("live"), smoothMs: get("smoothMs") };
  return state.worldPreview ? { ...w, ...state.worldPreview } : w;
}
const clientNow = () => ({ enabled: get("enabled") !== false, quality: get("quality"), liveHz: get("liveHz") });

/** The Level a scene is seen on: the board's viewed Level for the board's scene, else the one it opens on */
const levelOf = (scene) => (!scene ? null : scene.id === canvas?.scene?.id ? canvas.level : (scene.initialLevel ?? scene.firstLevel ?? null));

/** What this client shows on `scene` (default the board's) seen on `level` (default levelOf): the Level's flag over the scene's */
export function decision(scene = canvas?.scene, level = levelOf(scene)) {
  const sp = state.preview, lp = state.levelPreview;
  const sceneFlag = sp && sp.sceneId === scene?.id ? sp.flag : scene?.flags?.[MODULE_ID];
  const levelFlag = lp && lp.levelId === level?.id ? lp.flag : level?.flags?.[MODULE_ID];
  return resolve({ world: worldNow(), flag: mergeFlags(sceneFlag, levelFlag), client: clientNow() });
}

function registerSettings() {
  const F = foundry.data.fields;
  const choices = (list, prefix) => Object.fromEntries(list.map((k) => [k, `MMEG.${prefix}.${k}`]));
  const onChange = () => refresh("setting");
  game.settings.register(MODULE_ID, "mode", {
    name: "MMEG.Settings.Mode.Name", hint: "MMEG.Settings.Mode.Hint", scope: "world", config: true,
    type: new F.StringField({ required: true, choices: choices(MODES, "Mode"), initial: "glow" }), onChange
  });
  game.settings.register(MODULE_ID, "source", {
    name: "MMEG.Settings.Source.Name", hint: "MMEG.Settings.Source.Hint", scope: "world", config: true,
    type: new F.StringField({ required: true, choices: choices(SOURCES, "Source"), initial: "seen" }), onChange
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
  game.settings.register(MODULE_ID, "overFog", {
    name: "MMEG.Settings.OverFog.Name", hint: "MMEG.Settings.OverFog.Hint", scope: "world", config: true,
    type: new F.BooleanField({ initial: true }), onChange
  });
  game.settings.register(MODULE_ID, "live", {
    name: "MMEG.Settings.Live.Name", hint: "MMEG.Settings.Live.Hint", scope: "world", config: true,
    type: new F.StringField({ required: true, choices: choices(LIVE, "Live"), initial: "events" }), onChange
  });
  game.settings.register(MODULE_ID, "smoothMs", {
    name: "MMEG.Settings.Smooth.Name", hint: "MMEG.Settings.Smooth.Hint", scope: "world", config: true,
    type: new F.NumberField({ required: true, min: SMOOTH_RANGE[0], max: SMOOTH_RANGE[1], step: SMOOTH_RANGE[2], initial: SMOOTH_RANGE[3] }),
    onChange
  });
  game.settings.register(MODULE_ID, "liveHz", {
    name: "MMEG.Settings.LiveHz.Name", hint: "MMEG.Settings.LiveHz.Hint", scope: "client", config: true,
    type: new F.NumberField({ required: true, min: LIVE_HZ_RANGE[0], max: LIVE_HZ_RANGE[1], step: LIVE_HZ_RANGE[2], initial: LIVE_HZ_RANGE[3] }),
    onChange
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

/** reads of map pictures under way: key -> Promise<entry | null> */
const reading = new Map();

/**
 * The analysis of a texture, from the cache. A miss (or fresh) starts the read (async: no readback stall on the main thread)
 * and returns what the cache has meanwhile (null the first time); `then` runs when the read is in (the board: a refresh).
 */
export function entryOfTexture(tex, src = "", { fresh = false, cachedOnly = false, then = null, failed = null } = {}) {
  if (!tex || tex === PIXI.Texture.EMPTY || !tex.baseTexture?.valid) return null;
  const key = keyOf(src, tex), had = cache.get(key) ?? null;
  if (had && !fresh) { cache.delete(key); cache.set(key, had); return had; }
  if (!cachedOnly) entryOfTextureAsync(tex, src, { fresh }).then((e) => { if (e) then?.(e); else failed?.(); });
  return had;
}

/** The analysis of a texture (cached; a video is read from its current frame), read without a stall -> Promise<entry | null> */
export function entryOfTextureAsync(tex, src = "", { fresh = false } = {}) {
  if (!tex || tex === PIXI.Texture.EMPTY || !tex.baseTexture?.valid) return Promise.resolve(null);
  const key = keyOf(src, tex), video = isVideo(tex);
  if (!fresh && cache.has(key)) return Promise.resolve(cache.get(key));
  if (reading.has(key)) return reading.get(key);
  const t0 = performance.now();
  const job = readTextureAsync(tex, { maxSide: READ_SIDE }).then((pix) => {
    if (!pix) return null;
    const t1 = performance.now();
    const an = analyse(pix);
    const ms = performance.now() - t1;
    stats.analyses++; stats.analyseMs.push(+ms.toFixed(2)); if (stats.analyseMs.length > 50) stats.analyseMs.shift();
    stats.readMs.push(+(t1 - t0).toFixed(2)); if (stats.readMs.length > 50) stats.readMs.shift();
    return remember(key, { key, pix, an, edges: new Map(), bakes: new Map(), video });
  }).catch((e) => { warnOnce("read", e); return null; }).finally(() => reading.delete(key));
  reading.set(key, job);
  return job;
}

/** The board's map analysis (null: no map picture or nothing readable) */
function entryNow({ fresh = false, cachedOnly = false } = {}) {
  const mesh = background();
  if (!mesh || mesh.destroyed || !mesh.visible) return null;
  const sceneId = canvas.scene?.id;
  // the board's map read in: show it (the scene is still the same)
  const then = () => { if (canvas?.ready && canvas.scene?.id === sceneId) refresh(fresh ? "reread" : "ready"); };
  // a first read that gave nothing: drop the colour kept meanwhile ("unread": no new read, so no retry loop)
  const failed = () => { if (!fresh && canvas?.ready && canvas.scene?.id === sceneId) refresh("unread"); };
  return entryOfTexture(mesh.texture, canvas.level?.background?.src ?? "", { fresh, cachedOnly, then, failed });
}

/** is the board's map picture being read now (entryNow just started it)? */
function mapPending() {
  const mesh = background();
  return !!mesh && !mesh.destroyed && mesh.visible && reading.has(keyOf(canvas.level?.background?.src ?? "", mesh.texture));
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
  const entry = d.mode === "off" ? null : (state.liveEntry ?? entryNow({ cachedOnly }));
  // a player's flat colour (not one the GM fixed): from the explored part of the map only
  const an = entry && FLAT_MODES.includes(d.mode) && !d.color && fogMode() ? exploredAnOf(entry) : entry?.an;
  const colors = an ? flatColors(an, d.tone) : null;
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
  for (const m of meshes()) m.setLook({ base: state.shownHex });
}

/* -------------------------------------------- */
/*  The glow meshes (A, C under the fog, B over) */
/* -------------------------------------------- */

const meshes = () => [state.mesh, state.over, state.beyond, state.light].filter((m) => m && !m.destroyed);
/** the frames outside the map that follow the background colour themselves (B, C) */
const frames = () => [state.over, state.beyond].filter((m) => m && !m.destroyed);
const setAmount = (v) => { for (const m of meshes()) m.amount = v; };

function destroyMesh() {
  destroyLight();
  if (!state.mesh) return;
  state.mesh.destroy();
  state.mesh = null;
  stats.meshesDestroyed++;
}

function destroyOver() {
  state.overFade = null;
  state.layer = "A";
  if (!state.over) return;
  state.over.destroy();
  state.over = null;
  stats.oversDestroyed++;
}

function destroyBeyond() {
  canvasBorder(false);
  if (!state.beyond) return;
  state.beyond.destroy();
  state.beyond = null;
  stats.beyondsDestroyed++;
}

function destroyLight() {
  state.clip.uninstall();
  if (!state.light) return;
  state.light.destroy();
  state.light = null;
  stats.lightsDestroyed++;
}

/** the seen source off: its capture, its ticker */
function dropSeen() {
  const S = state.seen;
  if (!S) return;
  if (S.tick) canvas?.app?.ticker?.remove(S.tick);
  S.cap?.destroy();
  stats.capturesDestroyed++;
  state.seen = null;
}

/** everything of ours off the board (a teardown, mode off) */
function dropBoard() {
  dropSeen();
  destroyMesh();
  destroyOver();
  destroyBeyond();
  state.edges?.destroy();
  state.edges = null;
  state.edgeData = null;
  state.edgesLit = false;
}

const ensureEdges = () => (state.edges ??= new EdgeTextures());

/** the bake on the edge textures (smooth ms: a live change fades in; base: the seen source's background colour, sRGB 0..1) */
function putEdge(data, smooth = 0, base = null) {
  if (data === state.edgeData) return;
  ensureEdges().set(data, smooth, performance.now(), base);
  state.edgeData = data;
  if (smooth > 0) startTicker();
  else for (const m of meshes()) m.mix = 1;
}

/** Builds or updates layer A's glow for decision d (entry = the map's analysis). false when there is nothing to show. */
function ensureMesh(d, entry, smooth = 0) {
  const dims = canvas.dimensions, primary = canvas.primary;
  if (!entry || !dims || !primary) { destroyMesh(); return false; }
  const map = dims.sceneRect, W = map.width, H = map.height;
  const seen = tracked(d);
  state.edgesLit = seen;
  if (seen) {
    // the seen source: its own bakes (seenRead); until the first, the map picture under the scene's darkness (no lit flash);
    // the map source for a player: the map where the player's vision reaches, Foundry's fog elsewhere (seenTick bakes again)
    if (!state.seen?.merged) {
      const b = seenBake(d, entry, d.source === "seen" ? null : MAP_IN_VISION);
      if (!b) { destroyMesh(); return false; }
      putEdge(b.data, state.edges?.has ? smooth : 0, b.base);
    }
  } else {
    const data = bakeOf(entry, d.glow, W, H);
    if (!data) { destroyMesh(); return false; }
    putEdge(data, state.edges?.has ? smooth : 0);
  }
  if (!state.mesh || state.mesh.destroyed) {
    state.mesh = new GlowMesh(state.edges);
    stats.meshes++;
  }
  const m = state.mesh;
  if (m.mesh.parent !== primary) primary.addChild(m.mesh);
  // the whole padding (to the canvas rectangle): past the reach the background colour over Foundry's padding shade, no seam
  m.setRect(map, d.glow.reach * dims.size, dims.rect);
  m.setLook({ base: state.shownHex || undefined, strength: d.glow.strength, falloff: falloffIndex(d.glow.falloff), dither: true, seen, ambient: ambientNow(), ...lighting() });
  ensureLight(d);
  return true;
}

/** the scene's ambient colour under its darkness (the least illumination L gives the padding), whether global light lights it, and
 *  the primary ambience filter A undoes */
function lighting() {
  let illum = [1, 1, 1], force = false, amb;
  try {
    illum = canvas.environment?.colors?.background?.rgb ?? illum;
    force = !!canvas.environment?.globalLightSource?.active;
    const f = canvas.primary?._ambienceFilter;
    amb = ambienceAt(f?.uniforms, f?.enabled, canvas.environment?.darknessLevel);
  } catch { /* no board */ }
  return { illum, force, amb };
}

/**
 * Foundry's effect layers: each composites its own filter over the board (the background alterations through three containers
 * of their own: vision, preferred vision, lighting; then illumination, coloration, darkness)
 */
const effectLayers = () => {
  const E = canvas.effects, B = E?.background;
  return E ? [B?.vision, B?.visionPreferred, B?.lighting, E.illumination, E.coloration, E.darkness].filter(Boolean) : [];
};

/**
 * Mesh L (always with A): the padding's light, a MULTIPLY pass in the effects group right after Foundry's illumination, the same
 * rects as layer A; and Foundry's effect layers kept on the map (margin.mjs), so the padding is lit by the glow alone.
 */
function ensureLight(d) {
  const fx = canvas.effects, dims = canvas.dimensions;
  if (!fx?.illumination || !dims) { destroyLight(); return; }
  if (!state.light || state.light.destroyed) {
    state.light = new GlowMesh(ensureEdges(), { light: true });
    stats.lights++;
  }
  const L = state.light;
  placeAfter(fx, fx.illumination, L.mesh);
  state.clip.install(effectLayers());
  L.setRect(dims.sceneRect, d.glow.reach * dims.size, dims.rect);
  L.setLook({ base: state.shownHex || undefined, strength: d.glow.strength, falloff: falloffIndex(d.glow.falloff), seen: state.edgesLit, ambient: ambientNow(), ...lighting() });
  L.amount = state.mesh?.amount ?? 1;
  L.mix = state.edges?.share() ?? 1;
}

/**
 * Does one of this user's own tokens stand outside the map (in the padding or beyond)? Where it is DRAWN: Foundry merges each
 * frame of a token's animation into its document (Token#animateFrame), so token.center follows the token on screen, while in
 * the updateToken hook the document still holds the start of the move (changes hold its end). The layer is checked again on
 * every refreshToken of an own token's position (onOwnRefresh), so B / A switch as the drawn token crosses the map's edge.
 */
function ownOutside() {
  const r = canvas.dimensions?.sceneRect;
  return r ? ownOutsideOf(canvas.tokens?.placeables ?? [], r) : false;
}

/** the layer this client wants on the board now */
function layerNow(d) {
  if (d.mode === "off") return "A";
  state.ownOut = ownOutside();
  return layerFor({ isGM: !!game.user?.isGM, tokenVision: !!canvas.scene?.tokenVision, overFog: d.overFog, ownOutside: state.ownOut });
}

const ambientRgb = () => { try { return canvas.environment?.colors?.background?.rgb ?? [1, 1, 1]; } catch { return [1, 1, 1]; } };
const WHITE = Object.freeze([1, 1, 1]);
/** layers B, C: the seen source's colours are lit already (no darkness on top); the map source's get the scene's ambient */
/** what the edge colours are multiplied by: the scene's ambient (the map source), nothing (the seen source: lit already) */
const ambientNow = () => (state.edgesLit ? WHITE : ambientRgb());
const frameAmbient = (d, glow) => ({ seen: glow && state.edgesLit, ambient: ambientNow() });

/**
 * Layer B for decision d: built on the first need (over the fog, under the interface), its look kept in step with layer A
 * (glow: the same edge textures and options; a flat mode: the background colour only), faded in when this client wants B and
 * out when not (it then stays, invisible, until the board goes).
 */
function ensureOver(d, glow) {
  const want = layerNow(d) === "B" && !!state.shownHex;
  state.layer = want ? "B" : "A";
  if (!want && !state.over) return;
  const vis = canvas.visibility, host = vis?.parent, dims = canvas.dimensions;
  if (!host || !dims) return;
  if (!state.over || state.over.destroyed) {
    state.over = new GlowMesh(ensureEdges(), { over: true });
    state.over.alpha = 0;
    stats.overs++;
  }
  const o = state.over;
  // right after the visibility group (and the seen source's capture, which must not see it): over the fog, under the
  // interface (grid, drawings, templates, token borders)
  const cap = state.seen?.cap?.node;
  placeAfter(host, cap?.parent === host ? cap : vis, o.mesh);
  o.setRect(dims.sceneRect, (glow ? d.glow.reach : 1) * dims.size);
  o.setLook({ base: state.shownHex, strength: glow ? d.glow.strength : 0, falloff: falloffIndex(d.glow.falloff), dither: true, ...frameAmbient(d, glow) });
  o.amount = glow ? (state.mesh?.amount ?? 1) : 0;
  o.mix = state.edges?.share() ?? 1;
  fadeOver(want ? 1 : 0);
}

/**
 * Layer C for decision d: past the canvas rectangle Foundry clears the board black (primary is masked to scene + padding), so
 * the colour or the glow goes on there: the rendered group's first child, opaque, the same look as B. On a scene without
 * padding this is the only place the glow shows (for the GM; a player's B covers it).
 */
function ensureBeyond(d, glow) {
  const host = canvas.visibility?.parent, dims = canvas.dimensions;
  if (!host || !dims || !state.shownHex) { destroyBeyond(); return; }
  if (!state.beyond || state.beyond.destroyed) {
    state.beyond = new GlowMesh(ensureEdges(), { beyond: true });
    stats.beyonds++;
  }
  const c = state.beyond;
  if (c.mesh.parent !== host || host.children[0] !== c.mesh) {
    c.mesh.parent?.removeChild(c.mesh);
    host.addChildAt(c.mesh, 0);
  }
  c.setRect(dims.sceneRect, (glow ? d.glow.reach : 1) * dims.size);
  c.setLook({ base: state.shownHex, strength: glow ? d.glow.strength : 0, falloff: falloffIndex(d.glow.falloff), dither: true, ...frameAmbient(d, glow) });
  c.amount = glow ? (state.mesh?.amount ?? 1) : 0;
  c.mix = state.edges?.share() ?? 1;
  canvasBorder(glow);
}

/**
 * Foundry's interface outlines the canvas rectangle (scene + padding) with a 75 % black line (InterfaceCanvasGroup
 * #drawOutline: "playable space vs buffer"). Over a black board it is invisible; between the glow in the padding (A) and the
 * glow beyond (C) it is a dark band round the glow. While the glow runs that one line is not drawn (alpha 0); its own alpha
 * comes back with the glow off. The map's own outline (the scene rectangle, 25 %) stays.
 */
function canvasBorder(hide) {
  const dims = canvas.dimensions, R = dims?.rect;
  let line = null;
  try {
    for (const g of canvas.interface?.children ?? []) {
      if (!(g instanceof PIXI.Graphics)) continue;
      const data = g.geometry?.graphicsData ?? [];
      const hit = data.find((d) => d.shape instanceof PIXI.Rectangle && R && d.shape.x === R.x && d.shape.y === R.y && d.shape.width === R.width && d.shape.height === R.height && d.lineStyle?.width > 0);
      if (hit) { line = { g, style: hit.lineStyle }; break; }
    }
  } catch { /* no board */ }
  const held = state.border;
  if (held && held.style !== line?.style) state.border = null;       // a new board: Foundry drew a new outline
  if (!line) return;
  if (hide && !state.border) {
    state.border = { style: line.style, alpha: line.style.alpha };
    line.style.alpha = 0;
    line.g.geometry.invalidate();
  } else if (!hide && state.border) {
    line.style.alpha = state.border.alpha;
    line.g.geometry.invalidate();
    state.border = null;
  }
}

/** obj right after anchor among host's children */
function placeAfter(host, anchor, obj) {
  if (obj.parent === host && host.children[host.getChildIndex(anchor) + 1] === obj) return;
  obj.parent?.removeChild(obj);
  host.addChildAt(obj, host.getChildIndex(anchor) + 1);
}

function fadeOver(to) {
  const o = state.over;
  if (!o) return;
  if (state.overFade?.to === to || (!state.overFade && o.alpha === to)) return;
  if (reducedMotion()) { o.alpha = to; state.overFade = null; syncHidden(); return; }
  state.overFade = { from: o.alpha, to, t0: performance.now(), ms: OVER_FADE_MS };
  startTicker();
}

/** layers A (and its light L) and C are not drawn while layer B covers them fully (they would be under the fog anyway) */
function syncHidden() {
  const covered = !!(state.over && !state.over.destroyed && state.over.alpha >= 1);
  if (state.mesh && !state.mesh.destroyed) state.mesh.mesh.renderable = !covered;
  if (state.light && !state.light.destroyed) state.light.mesh.renderable = !covered;
  if (state.beyond && !state.beyond.destroyed) state.beyond.mesh.renderable = !covered;
}

/** a player's token moved / came / went, the scene's vision changed: A or B again (no re-read) */
function onLayerChange() {
  if (!canvas?.ready || !state.shownHex) return;
  try {
    const d = decision();
    if (layerNow(d) === state.layer) return;
    ensureOver(d, !!state.mesh);
    syncHidden();
  } catch (e) { warnOnce("layer", e); }
}

/* -------------------------------------------- */
/*  Refresh, transitions and the frame ticker   */
/* -------------------------------------------- */

function startTicker() {
  if (state.tick || !canvas?.app?.ticker) return;
  state.tick = frame;
  canvas.app.ticker.add(frame);
}

function stopTicker() {
  if (state.tick) canvas?.app?.ticker?.remove(state.tick);
  state.tick = null;
}

/** one frame of whatever animates: the transition (colour, glow fade), the live crossfade, layer B's fade; stops when idle */
function frame() {
  if (!canvas?.ready) { state.anim = null; state.overFade = null; return stopTicker(); }
  const now = performance.now();
  let busy = false;
  const a = state.anim;
  if (a) {
    const k = Math.min(1, (now - a.t0) / a.ms), e = ease(k);
    if (a.from && a.to) paint(mixOklab(a.from, a.to, e));
    if (a.fadeTo !== undefined) setAmount(a.fadeFrom + (a.fadeTo - a.fadeFrom) * e);
    if (k >= 1) { state.anim = null; a.after?.(); } else busy = true;
  }
  if (state.edges) {
    const m = state.edges.share(now);
    for (const x of meshes()) x.mix = m;
    if (m < 1) busy = true;
  }
  const f = state.overFade;
  if (f && state.over) {
    const k = Math.min(1, (now - f.t0) / f.ms);
    state.over.alpha = f.from + (f.to - f.from) * ease(k);
    syncHidden();
    if (k >= 1) state.overFade = null; else busy = true;
  }
  if (!busy) stopTicker();
}

/**
 * Brings the board to what the settings say: the colour (with a transition from what is shown), the glow mesh built, faded in
 * or out, layer B for a player. reason: "ready" (a new canvas, the map read in), "reread" (a fresh read of it in), "setting",
 * "flag", "preview", "api", "live" (a live re-read: the colour and the glow follow over smoothMs, nothing fades in or out).
 */
export function refresh(reason = "api") {
  if (!canvas?.ready || !canvas.scene) return;
  try {
    const t = targetNow({ cachedOnly: reason === "unread" }), d = t.d, live = reason === "live";
    // a map not read yet: what onConfigure put on the board (the previous scene's colour) stays until the read is in
    if (!t.hex && !t.entry && d.mode !== "off" && reason !== "unread" && mapPending()) return;
    if (!t.hex) {
      // Foundry's own colour again (mode off, the client switched off, no map)
      const had = !!state.shownHex || !!state.mesh || !!state.over || !!state.beyond;
      state.anim = null;
      resetLive();
      dropBoard();
      setShown(null);
      if (had) canvas.environment.initialize();
      return;
    }
    // from what is on the board: our colour, else Foundry's own (the first scene, a map read only now)
    const wasShown = state.shownHex ? state.shown : labOfFoundry();
    const smooth = live && wantsSmooth(d) ? d.smoothMs : 0;
    const running = state.anim;
    if (!live) state.anim = null;
    const glow = d.mode === "glow" && ensureMesh(d, t.entry, smooth);
    if (live) {
      // a live re-read: the colour follows (a running transition just gets the new target)
      if (running && running.fadeTo !== undefined) running.to = t.lab;
      else if (!wasShown || deltaE(wasShown, t.lab) < 1e-3 || !smooth) { state.anim = null; paint(t.lab); }
      else state.anim = { from: wasShown, to: t.lab, t0: performance.now(), ms: smooth };
    } else if (!glow && state.mesh) {
      // glow -> flat: fade the glow out, then drop it
      const m = state.mesh;
      if (wantsTransition(d)) state.anim = { from: wasShown ?? t.lab, to: t.lab, fadeFrom: m.amount, fadeTo: 0, t0: performance.now(), ms: d.transitionMs, after: () => { if (state.mesh === m) destroyMesh(); for (const f of frames()) f.setLook({ strength: 0 }); } };
      else destroyMesh();
    } else if (wantsTransition(d) && (wasShown || (glow && state.mesh.amount < 1))) {
      state.anim = { from: wasShown ?? t.lab, to: t.lab, fadeFrom: glow ? state.mesh.amount : 0, fadeTo: glow ? 1 : 0, t0: performance.now(), ms: d.transitionMs };
      stats.transitions++;
    } else if (glow) setAmount(1);
    if (state.anim) { startTicker(); frame(); } else paint(t.lab);
    // the seen source (glow, high quality): the capture after the fog, then layer B after it
    if (glow && tracked(d)) ensureSeen(d); else dropSeen();
    // layer B shows the glow while layer A has one (also while it fades out after a switch to a flat mode)
    ensureOver(d, !!state.mesh);
    ensureBeyond(d, !!state.mesh);
    syncHidden();
    if (d.fellBack) warnOnce("low", `${MODULE_ID} | low quality on this client: the glow shows as the flat average colour`);
    // a video map: read again once its frames run (the first frame may be black)
    if (t.entry?.video && reason === "ready") {
      clearTimeout(state.videoTimer);
      state.videoTimer = setTimeout(() => entryNow({ fresh: true }), 1500);
    }
    if (!live) {
      liveTicking(d.live === "continuous" && glow, d.liveHz);
      if (d.live !== "off" && ["ready", "setting", "flag", "api"].includes(reason)) scheduleRead(reason);
      else if (d.live === "off" && state.liveEntry) { state.liveEntry = null; refresh("setting"); }
    }
  } catch (e) { warnOnce("refresh", e); }
}

/** live changes fade over smoothMs (also with reduced motion: a fade is calmer than a jump at 6 Hz) */
const wantsSmooth = (d) => d.smoothMs > 0;

/* -------------------------------------------- */
/*  Live: the map as shown, read again          */
/* -------------------------------------------- */

/** a live read soon: coalesced (one pending at a time, at most EVENT_GAP_MS after the previous), after a rendered frame */
function scheduleRead(why = "event") {
  if (!canvas?.ready) return;
  const d = decision();
  if (d.live === "off" || d.mode === "off") return;
  const L = state.live, now = performance.now();
  const n = nextRead(now, L.last, L.pendingAt);
  if (!n.schedule) return;
  L.pendingAt = n.at;
  L.timer = setTimeout(() => {
    L.timer = 0;
    afterFrame(() => { L.pendingAt = null; liveRead(why); });
  }, Math.max(0, n.at - now));
}

/**
 * Reads the map as shown: its background, the tiles over it and moinen-maps' damage drawn small, read back, analysed; the
 * board follows over smoothMs. Nothing over the map: the map picture's own analysis (the static read) is used again.
 * kind "tick" (continuous): only while a video plays, the mean only (the glow's background), the palette kept. kind "force"
 * (the API, dev): the map as shown is read even with nothing over it.
 */
function liveRead(kind = "event") {
  const L = state.live;
  L.last = performance.now();
  if (!canvas?.ready || L.busy) return;
  try {
    const d = decision();
    if (d.live === "off" || d.mode === "off") return;
    const bg = background(), rect = canvas.dimensions.sceneRect;
    if (!bg || bg.destroyed || !bg.visible || !bg.texture?.baseTexture?.valid) return;
    const tiles = tilesOver(rect), damage = damageLayer();
    const video = hasVideo([bg, ...tiles.map((t) => t.mesh)]);
    if (kind === "tick" && !video) { stats.liveSkipped++; return; }
    if (kind !== "force" && !tiles.length && !damage && !(kind === "tick" && video)) {
      // nothing over the map: the picture's own read (cached) is what the board shows
      if (state.liveEntry) { state.liveEntry = null; refresh("live"); }
      return;
    }
    const t0 = performance.now();
    state.source ??= new MapSource();
    const tex = bg.texture, picPx = Math.max(tex.width, tex.height) * (tex.baseTexture.resolution || 1);
    const rt = state.source.render({ rect, side: sourceSide(picPx), background: bg, tiles, damage });
    if (!rt) return;
    // the reduction is drawn now; the bytes come a frame or two later (no GPU round trip on this frame)
    L.busy = true;
    const read = readTextureAsync(rt, { maxSide: LIVE_SIDE });
    pushMs(stats.liveMs, performance.now() - t0);
    read.then((pix) => {
      if (state.live !== L) return;          // the board went meanwhile
      L.busy = false;
      if (!pix || !canvas.ready) return;
      const t1 = performance.now();
      const prev = state.liveEntry, meanOnly = kind === "tick" && !!prev;
      const an = analyse(pix, { palette: !meanOnly });
      if (meanOnly) an.palette = prev.an.palette;
      state.liveEntry = { key: "live", pix, an, edges: new Map(), bakes: new Map(), video };
      stats.liveReads++;
      refresh("live");
      pushMs(stats.liveAsyncMs, performance.now() - t1);
    }, (e) => { if (state.live === L) L.busy = false; warnOnce("live read", e); });
  } catch (e) { L.busy = false; warnOnce("live", e); }
}

function liveTick() {
  const L = state.live, now = performance.now();
  if (now < L.nextTick) return;
  L.nextTick = now + 1000 / L.hz;
  if (L.pendingAt === null && !L.busy) liveRead("tick");
}

/** the continuous mode's ticker (after the frame's render) on / off */
function liveTicking(on, hz = 6) {
  const L = state.live, T = canvas?.app?.ticker;
  L.hz = hz;
  if (on && !L.tick && T) { L.tick = liveTick; L.nextTick = performance.now() + 1000 / hz; T.add(liveTick, null, PIXI.UPDATE_PRIORITY.UTILITY); }
  else if (!on && L.tick) { T?.remove(L.tick); L.tick = null; }
}

function resetLive() {
  const L = state.live;
  clearTimeout(L.timer); clearTimeout(L.settle);
  liveTicking(false);
  state.live = { timer: 0, pendingAt: null, last: null, nextTick: 0, tick: null, settle: 0 };
  state.liveEntry = null;
  state.source?.destroy();
  state.source = null;
}

/** moinen-maps' damage on screen changed: read now (coalesced) and once more when its entry has played */
function onDamage() {
  scheduleRead("damage");
  clearTimeout(state.live.settle);
  state.live.settle = setTimeout(() => scheduleRead("settle"), SETTLE_MS);
}

/* -------------------------------------------- */
/*  The seen source: the edge as this client sees it */
/* -------------------------------------------- */

/** the map picture's edge bands at a depth (cached on the entry) */
function staticEdges(entry, depth) {
  let e = entry.edges.get(depth);
  if (!e) { e = edgesOf(entry.pix, entry.an.trim, depth); entry.edges.set(depth, e); }
  return e;
}

const linOfRgb = (rgb) => rgb.map((c) => srgbToLinear(Math.min(1, Math.max(0, c))));

/** seenBake's `seen` for the map source of a player: the map picture where the player's vision reaches the edge */
const MAP_IN_VISION = "map";

/**
 * The glow's bake through the edge as this client sees it (tracked): the seen source's, and the map source's for a player.
 * The seen source's bake: the seen edges (null: none now; MAP_IN_VISION: the map picture where the player's vision reaches) merged with what was seen before and the map picture under the
 * scene's darkness, baked like the map source's; the background colour = the merged edges' perceptual mean (trimmed: as dark or
 * bright as the edge looks; analyse.mjs edgesLab), toned like the flat
 * colours. -> {data, base: [r, g, b] sRGB 0..1} or null
 */
function seenBake(d, entry, seen, now = performance.now(), vis = undefined) {
  const dims = canvas.dimensions;
  if (!entry || !dims) return null;
  const S = state.seen, hold = S?.hold ?? newHold();
  const pic = staticEdges(entry, d.glow.depth);
  const fallback = scaleEdges(pic, linOfRgb(ambientRgb()));
  // a player on a token-vision scene: what is not in the player's vision now looks like Foundry's fog over it
  const fog = fogMode() ? { vis: vis === undefined ? visionOf(dims.sceneRect, d.glow.depth) : vis, est: fogEstimate(pic, fallback, dims.sceneRect, d.glow.depth) } : null;
  if (seen === MAP_IN_VISION) seen = fog ? inVisionOnly(fallback, fog.vis) : fallback;
  const merged = mergeSeen(seen, fallback, hold, now, HOLD_MS, fog);
  const data = bakeEdge(merged, dims.sceneRect.width, dims.sceneRect.height, d.glow);
  if (!data) return null;
  const m = edgesLab(merged);
  // the background's lightness floor only for the lit share of the edge (all in fog: as dark as the fog)
  const share = litShare(merged.lit);
  const lab = m ? toned(m, share < 1 ? { ...d.tone, lMin: d.tone.lMin * share } : d.tone) : labOfHex(state.shownHex || "#000000");
  const base = fromOklab(lab).map((c) => Math.min(1, Math.max(0, c / 255)));
  if (S && seen) S.merged = true;
  return { data, base };
}

/** the seen source on for decision d: its capture node (after the fog, before layer B), its ticker at liveHz */
function ensureSeen(d) {
  const host = canvas.visibility?.parent, vis = canvas.visibility;
  if (!host || !vis) { dropSeen(); return; }
  const capture = d.source === "seen";
  // the map source for a player has no copy of the screen (switching sources: a new hold, the edge read afresh)
  if (state.seen && !!state.seen.cap !== capture) dropSeen();
  if (!state.seen) {
    state.seen = { cap: capture ? new SeenCapture(`${MODULE_ID}-seen`) : null, hold: newHold(), busy: false, next: 0, tick: null, merged: false, hz: d.liveHz, dirty: true };
    if (capture) stats.captures++;
  }
  const S = state.seen;
  S.hz = d.liveHz;
  S.dirty = true;     // options, a live re-read, the map: bake again on the next tick
  if (S.cap) placeAfter(host, vis, S.cap.node);
  if (!S.tick && canvas.app?.ticker) {
    S.tick = () => seenTick(S);
    S.next = 0;
    canvas.app.ticker.add(S.tick, null, PIXI.UPDATE_PRIORITY.UTILITY);
  }
}

/** is any of the map on screen now (the stage transform, no rotation) */
function mapOnScreen() {
  const r = canvas.dimensions?.sceneRect, R = canvas.app?.renderer;
  if (!r || !R) return false;
  const m = canvas.stage.worldTransform, sw = R.screen.width, sh = R.screen.height;
  return !!pictureRect(r, { a: m.a, d: m.d, tx: m.tx, ty: m.ty, res: 1, W: sw, H: sh }, sw, sh);
}

/**
 * The seen source's ticker (after the frame's render): a copy taken on the last frame is read (async); else, every 1 / hz s,
 * the next frame is armed for a copy, or, with the map off screen, the held colours just fade on (a bake without a copy).
 */
function seenTick(S) {
  if (state.seen !== S || !canvas?.ready) return;
  const shot = S.cap?.take();
  if (shot) { seenRead(S, shot); return; }
  const now = performance.now();
  if (S.busy || S.cap?.armed || now < S.next) return;
  if (!S.cap) {
    // the map source for a player: a bake only when something changed (the vision, the exploration, the darkness, the map, the
    // options) or a segment that left the vision is still fading into the fog
    const V = state.vision;
    if (!S.dirty && V && !V.dirty && now > V.at + HOLD_MS + 1000 / Math.max(1, S.hz)) return;
    S.next = now + 1000 / Math.max(1, S.hz);
    S.dirty = false;
    seenApply(S, MAP_IN_VISION, now);
    stats.mapBakes++;
    pushMs(stats.mapBakeMs, performance.now() - now);
    return;
  }
  S.next = now + 1000 / Math.max(1, S.hz);
  if (mapOnScreen()) { S.cap.arm(); return; }
  stats.seenOff++;
  seenApply(S, null, now);
}

/** a copy of the screen: read it back (fenced), cut the edge bands, apply */
function seenRead(S, { rt, view }) {
  S.busy = true;
  readTextureAsync(rt, { maxSide: SEEN_SIDE, opaque: true }).then((pix) => {
    if (state.seen !== S) return;
    S.busy = false;
    if (!pix || !canvas?.ready) { stats.seenSkipped++; return; }
    const t0 = performance.now(), d = decision();
    const rect = canvas.dimensions.sceneRect;
    const seen = seenEdges(pix, view, rect, d.glow.depth);
    if (seen) hideUnseen(seen, rect, d.glow.depth);
    seenApply(S, seen, t0);
    stats.seenReads++;
    pushMs(stats.seenAsyncMs, performance.now() - t0);
    pushMs(stats.seenMs, t0 - view.at);
  }, (e) => { if (state.seen === S) S.busy = false; warnOnce("seen read", e); });
}

/**
 * A GM looking through tokens: edge segments outside what those tokens see now are dropped from the copy (NaN): there they keep
 * what was seen last, fading into the map picture (the GM's view is not a player's: no fog look). A player's are kept: the fog
 * in the copy IS what the player sees there (seenBake, visionOf).
 */
function hideUnseen(seen, rect, depth) {
  if (fogMode() || !canvas.scene?.tokenVision || !canvas.effects?.visionSources?.some((s) => s.active)) return;
  const t0 = performance.now();
  for (const side of ["top", "right", "bottom", "left"]) {
    const a = seen[side];
    for (let i = 0; i < a.length / 3; i++) {
      if (Number.isNaN(a[i * 3])) continue;
      let ok = false;
      try { ok = canvas.visibility.testVisibility(bandPoint(side, i, rect, depth), { tolerance: 0 }); } catch { /* keep it out */ }
      if (!ok) a[i * 3] = a[i * 3 + 1] = a[i * 3 + 2] = NaN;
    }
  }
  pushMs(stats.seenTests, performance.now() - t0);
}

/** a player on a token-vision scene (the GM's view is never changed: a GM looking through tokens keeps the map's fallback) */
const fogMode = () => !game.user?.isGM && !!canvas.scene?.tokenVision;

/** the glow bakes through the edge as this client sees it: the seen source, or any source for a player (fogMode) */
const tracked = (d) => d.mode === "glow" && (d.source === "seen" || fogMode());

/**
 * A player's vision over the edge: per side Uint8Array(SEGMENTS), 1 where the band's middle is in the player's vision now
 * (every segment, on screen or not); all 0 without an active vision source (Foundry shows the player only fog then).
 */
function visionOf(rect, depth) {
  // the same until Foundry refreshes the vision (sightRefresh: a token moved, a wall, a light, a door): the tests are skipped
  // between (512 point tests cost 1 to 20 ms by the sources round)
  const key = `${rect.x},${rect.y},${rect.width},${rect.height},${depth}`, C = state.vision;
  if (C && C.key === key && !C.dirty) return C.vis;
  const t0 = performance.now(), out = {};
  const any = !!canvas.effects?.visionSources?.some((s) => s.active);
  for (const side of ["top", "right", "bottom", "left"]) {
    const a = out[side] = new Uint8Array(SEGMENTS);
    if (!any) continue;
    for (let i = 0; i < SEGMENTS; i++) {
      try { a[i] = canvas.visibility.testVisibility(bandPoint(side, i, rect, depth), { tolerance: 0 }) ? 1 : 0; } catch { a[i] = 0; }
    }
  }
  pushMs(stats.seenTests, performance.now() - t0);
  // `at`: when the vision over the edge last changed (a segment that left it fades into the fog for HOLD_MS from then)
  const same = C && C.key === key && ["top", "right", "bottom", "left"].every((s) => C.vis[s].every((v, i) => v === out[s][i]));
  state.vision = { key, vis: out, dirty: false, at: same ? C.at : performance.now() };
  return out;
}

/**
 * Foundry's fog over a segment never read from the screen while out of the player's vision (off screen): unexplored, the
 * fog's colour (canvas.colors.fogUnexplored); explored, Foundry's explored fog (VisibilityFilter: half the board under it, the
 * map times the scene's ambient here, plus half of exploredColor x (the map + its brightness)). -> (side, i) => [r, g, b] linear
 */
function fogEstimate(pic, fallback, rect, depth) {
  const col = (c, d) => { try { return c?.rgb ?? d; } catch { return d; } };
  const un = linOfRgb(col(canvas.colors?.fogUnexplored, [0, 0, 0])), ec = col(canvas.colors?.fogExplored, [0, 0, 0]);
  const srgb = (v) => linearToSrgb(Math.min(1, Math.max(0, v)));
  const over = overlayEdges(depth), bg = col(canvas.colors?.background, [1, 1, 1]);
  // the unexplored fog with a fog overlay picture (VisibilityFilter): the overlay times the scene's background colour where the
  // overlay is opaque (its edge band over the map, or its mean when Foundry tiles it over the scene), the fog's colour elsewhere
  const unAt = (side, i) => {
    const o = !over ? null : over.mean ?? over.edges[side].subarray(i * 3, i * 3 + 3);
    if (!o || Number.isNaN(o[0])) return un;
    return [0, 1, 2].map((c) => srgbToLinear(Math.min(1, srgb(o[c]) * bg[c])));
  };
  return (side, i) => {
    let explored = false;
    try { explored = !!canvas.fog?.isPointExplored?.(bandPoint(side, i, rect, depth)); } catch { /* unexplored */ }
    if (!explored) return unAt(side, i);
    const k = i * 3, b = [0, 1, 2].map((c) => srgb(pic[side][k + c])), u = [0, 1, 2].map((c) => srgb(fallback[side][k + c]));
    if (b.some(Number.isNaN)) return unAt(side, i);
    const reflec = 0.2126 * b[0] + 0.7152 * b[1] + 0.0722 * b[2];
    return [0, 1, 2].map((c) => srgbToLinear(Math.min(1, 0.5 * Math.min(1, ec[c] * reflec + b[c] * ec[c]) + 0.5 * u[c])));
  };
}

/**
 * The scene's fog overlay picture (Foundry's visibility overlay) as the fog estimate needs it: {edges} its edge bands when it is
 * laid over the map (the map picture's size: Foundry aligns it with the map), {mean} its mean colour when Foundry tiles it over
 * the scene; null without one or while it is read (async, cached like a map picture: the estimate takes it from the next bake).
 * Linear light, NaN = transparent.
 */
function overlayEdges(depth) {
  const fo = canvas.visibility?.visibilityOverlay, tex = fo?.texture, bkg = background();
  if (!tex?.baseTexture?.valid) return null;
  const entry = entryOfTexture(tex, `fog-overlay|${tex.baseTexture.cacheId ?? ""}`, { then: () => { if (state.seen) state.seen.dirty = true; } });
  if (!entry) return null;
  const bt = tex.baseTexture, mt = bkg?.texture?.baseTexture;
  if (mt && bt.realWidth === mt.realWidth && bt.realHeight === mt.realHeight) return { edges: staticEdges(entry, depth) };
  const m = entry.an.mean?.lab;
  return { mean: m ? oklabToLinear(m) : [NaN, NaN, NaN] };
}

/**
 * A player's flat colours (fogMode, a flat mode, no colour the GM fixed): the analysis of the part of the map this player has
 * explored (Foundry's exploration tested on a grid, analyse.mjs exploredAnalysis), so the colour never shows what lies under the
 * unexplored fog; null while nothing is explored (Foundry's own colour, so its fog shows). Cached until the exploration changes
 * (canvas.fog's "explored" event) or the map's read does.
 */
function exploredAnOf(entry) {
  const X = state.explored;
  if (X && X.entry === entry && !X.dirty) return X.an;
  const r = canvas.dimensions?.sceneRect;
  if (!r || !canvas.fog?.isPointExplored) return null;
  const t0 = performance.now();
  const gw = Math.max(1, Math.round(EXPLORED_GRID * Math.min(1, r.width / r.height))), gh = Math.max(1, Math.round(EXPLORED_GRID * Math.min(1, r.height / r.width)));
  const grid = new Uint8Array(gw * gh);
  let any = false;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    let e = false;
    try { e = canvas.fog.isPointExplored({ x: r.x + ((x + 0.5) / gw) * r.width, y: r.y + ((y + 0.5) / gh) * r.height }); } catch { /* unexplored */ }
    if (e) { grid[y * gw + x] = 1; any = true; }
  }
  const an = any ? exploredAnalysis(entry.pix, entry.an.trim, grid, gw, gh)?.an ?? null : null;
  state.explored = { entry, an, dirty: false };
  stats.explored++;
  pushMs(stats.exploredMs, performance.now() - t0);
  return an;
}

/** Foundry's exploration changed (its pixels read back, at most every 500 ms): a player's fog estimate and flat colour follow */
function onExplored() {
  if (state.seen) state.seen.dirty = true;
  if (!state.explored) return;
  state.explored.dirty = true;
  if (!canvas?.ready || !fogMode()) return;
  const d = decision();
  if (FLAT_MODES.includes(d.mode) && !d.color) refresh("explored");
}

/** a seen bake onto the glow (seen: the copy's edges, null = none now, MAP_IN_VISION), crossfaded over smoothMs */
function seenApply(S, seen, now) {
  const d = decision();
  if (d.mode !== "glow" || !tracked(d) || !state.mesh) return;
  const entry = state.liveEntry ?? entryNow({ cachedOnly: true });
  const b = seenBake(d, entry, seen, now);
  if (!b) return;
  putEdge(b.data, wantsSmooth(d) ? d.smoothMs : 0, b.base);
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
  stopTicker();
  state.vision = null;
  state.explored = null;
  if (state.onExplored) { try { state.onExplored.fog.removeEventListener("explored", state.onExplored.fn); } catch { /* gone */ } state.onExplored = null; }
  state.anim = null;
  clearTimeout(state.videoTimer);
  resetLive();
  dropBoard();
  // keep state.shown (the next scene starts from it) but forget that it is on this board
  state.shownHex = "";
}

function onUpdateScene(scene, changes) {
  if (scene.id !== canvas?.scene?.id) return;
  if (foundry.utils.hasProperty(changes, `flags.${MODULE_ID}`) || foundry.utils.hasProperty(changes, `flags.-=${MODULE_ID}`)) refresh("flag");
  // token vision switched: for a player it decides what is read (explored only, in vision only), not just the layer
  else if ("tokenVision" in changes) { if (game.user?.isGM) onLayerChange(); else refresh("flag"); }
}

/** a SceneConfig tab's or a LevelConfig's unsaved values (doc: the Scene or the Level; null = the saved ones again) */
export function setPreview(doc, flag) {
  const isLevel = doc?.documentName === "Level";
  const key = isLevel ? "levelPreview" : "preview";
  const next = flag ? (isLevel ? { levelId: doc.id, flag: cleanFlag(flag) } : { sceneId: doc.id, flag: cleanFlag(flag) }) : null;
  if (!next && !state[key]) return;
  state[key] = next;
  if (isLevel ? doc.id === canvas?.level?.id : doc.id === canvas?.scene?.id) refresh("preview");
}

function onUpdateLevel(level, changes) {
  if (!canvas?.ready || level.id !== canvas.level?.id) return;
  if (foundry.utils.hasProperty(changes, `flags.${MODULE_ID}`) || foundry.utils.hasProperty(changes, `flags.-=${MODULE_ID}`)) refresh("flag");
}

/** the glow settings window's unsaved values (null = the saved ones again) */
export function setWorldPreview(values) {
  state.worldPreview = values ? { ...values, glow: cleanGlow(values.glow), tone: cleanTone(values.tone) } : null;
  refresh("preview");
}

/**
 * The colours of a scene's map for the configuration tab and the API: {primary, secondary, average (each {hex}), edge:
 * Uint8Array | null, src}. level: which of the scene's Levels (default levelOf: the board's viewed one, else the opening one).
 */
export async function colorsOf(scene = canvas?.scene, { glow = null, tone = null, level = levelOf(scene) } = {}) {
  if (!scene) return null;
  const onBoard = scene.id === canvas?.scene?.id && (!level || level.id === canvas.level?.id);
  let entry = null, src = "";
  if (onBoard) {
    src = canvas.level?.background?.src ?? "";
    const mesh = background();
    if (mesh && !mesh.destroyed) entry = await entryOfTextureAsync(mesh.texture, src);
  }
  else {
    src = level?.background?.src ?? "";
    if (src) {
      try { entry = await entryOfTextureAsync(await foundry.canvas.loadTexture(src), src); } catch (e) { warnOnce("preview read", e); }
    }
  }
  if (!entry) return { src, primary: null, secondary: null, average: null, edge: null };
  const d = decision(scene, level);
  const colors = flatColors(entry.an, tone ?? d.tone);
  const dims = onBoard ? canvas.dimensions.sceneRect : { width: scene.width ?? entry.pix.w, height: scene.height ?? entry.pix.h };
  const edge = bakeOf(entry, glow ?? d.glow, dims.width, dims.height);
  return { src, ...colors, edge };
}

/**
 * The eyedropper of the scene tab: the map's colour at a scene point of the board (the small read: a few map pixels round it,
 * the map as shown in the live mode), toned like the flat colours. -> {raw, hex} ("#rrggbb"), null outside the map / unread.
 */
export function pickAt(point) {
  const r = canvas?.dimensions?.sceneRect;
  if (!r || !point || outside(point, r)) return null;
  const entry = state.liveEntry ?? entryNow();
  if (!entry) return null;
  const { data, w, h } = entry.pix;
  const raw = sampleAt(data, w, h, ((point.x - r.x) / r.width) * w - 0.5, ((point.y - r.y) / r.height) * h - 0.5, 1);
  if (!raw) return null;
  return { raw, hex: hex(fromOklab(toned(labOfHex(raw), decision().tone))) };
}

function api() {
  return {
    version: 1,
    colorsOf,
    /** read the board's map again and redraw the colour / glow */
    rebake() { entryNow({ fresh: true }); },
    /** GM: the world's mode ("off" | "primary" | "secondary" | "average" | "glow") */
    async setMode(mode) { if (!MODES.includes(mode)) throw new Error(`${MODULE_ID} | unknown mode ${mode}`); return game.settings.set(MODULE_ID, "mode", mode); },
    decision,
    /** dev: one live read now ("force": even with nothing over the map; "tick": as the continuous mode does) */
    liveRead,
    /** dev: counters and timings; the meshes (A, B, C), the layer, the cache, live */
    debug: () => ({ stats, cache: [...cache.keys()], shown: state.shownHex, mesh: state.mesh, over: state.over, beyond: state.beyond, layer: state.layer, anim: !!state.anim,
      ticking: !!state.tick, live: { ...state.live, entry: !!state.liveEntry, source: state.source }, colorLib: COLOR_VERSION,
      light: state.light, clip: state.clip, seen: state.seen, edgesLit: state.edgesLit, vision: state.vision, explored: state.explored })
  };
}

Hooks.once("init", () => {
  registerSettings();
  registerSceneConfig({ setPreview, colorsOf, pickAt });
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
Hooks.on("canvasReady", () => {
  // a player's exploration: the fog estimate and the flat colours follow it (FogManager dispatches "explored")
  const fog = canvas.fog;
  // a player's explored colour worked out while the board was drawn may predate Foundry's first read of the exploration
  state.explored = null;
  if (fog?.addEventListener && !state.onExplored) { fog.addEventListener("explored", onExplored); state.onExplored = { fog, fn: onExplored }; }
  afterFrame(() => refresh("ready"));
});
Hooks.on("updateScene", onUpdateScene);
Hooks.on("updateLevel", onUpdateLevel);
Hooks.on("canvasTearDown", () => { if (!game.ready) return; for (const e of cache.values()) if (e.video) cache.delete(e.key); });
// layer B: the user's own tokens in / out of the padding. Where they are DRAWN (ownOutside): updateToken comes at the start of a
// move (the document still at its start), so the layer is checked again on each refresh of an own token's position, every
// frame of its animation and once at its end; the check is a few comparisons until the answer changes.
const onToken = (doc) => { if (doc?.parent?.id === canvas?.scene?.id && doc.isOwner && !game.user.isGM) onLayerChange(); };
Hooks.on("createToken", onToken);
Hooks.on("deleteToken", onToken);
Hooks.on("updateToken", (doc, changes) => { if (["x", "y", "width", "height", "ownership"].some((k) => k in changes)) onToken(doc); });
function onOwnRefresh(token, flags) {
  if (!flags?.refreshPosition && !flags?.refreshSize) return;
  if (game.user?.isGM || !state.shownHex || !token?.document?.isOwner) return;
  if (ownOutside() !== state.ownOut) onLayerChange();
}
Hooks.on("refreshToken", onOwnRefresh);
// a player's vision over the edge is tested again after Foundry refreshed the vision
for (const h of ["sightRefresh", "initializeVisionSources", "initializeLightSources"]) Hooks.on(h, () => { if (state.vision) state.vision.dirty = true; });
// a token drawn or removed (a new board, another level, a token the user just got)
Hooks.on("drawToken", (token) => { if (!game.user?.isGM && token?.document?.isOwner) afterFrame(onLayerChange); });
Hooks.on("destroyToken", (token) => { if (!game.user?.isGM && token?.document?.isOwner && canvas?.ready) afterFrame(onLayerChange); });
Hooks.on("updateActor", (actor, changes) => { if ("ownership" in changes && !game.user.isGM) onLayerChange(); });
// layers B and C multiply by the scene's ambient themselves (layer A gets darkness from Foundry's lighting); every darkness step
// the seen source: layers A and L follow the padding's illumination (A divides by it); its colours follow on the next copy
Hooks.on("initializeCanvasEnvironment", () => {
  // the map source for a player: its bake holds the darkness (lit like the seen source's): bake again on the next tick
  if (state.seen && !state.seen.cap) state.seen.dirty = true;
  const a = ambientNow(), l = lighting();
  for (const f of frames()) f.setLook({ ambient: a });
  for (const m of [state.mesh, state.light]) if (m && !m.destroyed) m.setLook({ ambient: a, ...l });
});
// live: tiles (a drawn tile has its texture), moinen-maps' damage
const onTile = (x) => { const doc = x?.document ?? x; if (doc?.parent?.id === canvas?.scene?.id) scheduleRead("tile"); };
for (const h of ["createTile", "updateTile", "deleteTile", "drawTile"]) Hooks.on(h, onTile);
Hooks.on("moinenMapsDestruction", (kind) => { if (kind === "loaded" || kind === "edited") onDamage(); });
Hooks.on("moinenMapsDepthLink", (kind) => { if (kind === "shown") onDamage(); });
// a context loss frees every GPU object: the reader's shader goes with it
Hooks.on("tearDownPrimaryCanvasGroup", () => { if (canvas?.app?.renderer?.gl?.isContextLost?.()) disposeReader(); });
export { forgetTexture };
