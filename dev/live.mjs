// Live checks on a lane GM page (browser side).   const G = await import("/modules/moinens-map-edge-glow/dev/live.mjs?v=1")
// Reuses moinen-maps' dev tools when that module is on the lane (whole-frame GPU timer, DPR switch, the webm recorder); nothing
// here is shipped (dev/ is not in the release zip).
//   G.scenes()                          scenes with a map picture: [{id, name, src, w, h, padding}]
//   await G.show(id)                    view a scene, wait for the canvas
//   await G.mode(mode, preset?)         world mode / preset (GM; the test world only)
//   await G.mesh({n, which})            GPU ms of a glow mesh's own draw (which "A" ring / "B" over the fog / "C" past the canvas
//                                       rectangle; timer query round it,
//                                       batch flushed), median / p95
//   G.layer()                           this client's layer, B's alpha, A drawn?, the rendered group's children in order
//   await G.liveCost({n, kind})         n live reads (CPU ms each: draw, read back, analyse, bake) + long tasks meanwhile
//   await G.frame({n})                  whole frame GPU / CPU ms (moinen-maps dev/weather-cost.mjs frame())
//   await G.costTable({zooms, dprs})    rows: mode x zoom x DPR -> mesh ms, frame ms
//   await G.leak({n})                   n scene switches + setting changes: PIXI texture caches and GL objects before / after
//   G.longTasks()                       start a Long Tasks observer; G.longTasks(true) -> the list and stop
//   await G.rec(name, ms, moves)        webm via moinen-maps dev/weather-rec.mjs rec() (camera moves via canvas.animatePan)
//   await G.recReal(name, ms, steps)    webm in REAL time (our fades run on performance.now): the canvas captured at 30 fps,
//                                       steps [[atMs, async fn]] run meanwhile; uploaded to the lane's Data/mmeg-rec (a player
//                                       needs the upload permission)
const ID = "moinens-map-edge-glow";
const API = () => game.modules.get(ID).api;
const tick_ = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
const wait = async (ms) => { const end = performance.now() + ms; while (performance.now() < end) await tick_(); };
const r3 = (x) => Math.round(x * 1000) / 1000;
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0; };

export function scenes() {
  return game.scenes.contents.map((s) => {
    const lv = s.initialLevel ?? s.firstLevel;
    return { id: s.id, name: s.name, src: lv?.background?.src ?? "", w: s.width, h: s.height, padding: s.padding, vision: s.tokenVision };
  }).filter((s) => s.src);
}

export async function show(id) {
  const s = game.scenes.get(id);
  await s.view();
  for (let i = 0; i < 60 && !(canvas.ready && canvas.scene?.id === id); i++) await wait(250);
  await wait(800);
  return { scene: canvas.scene?.name, ready: canvas.ready };
}

export async function mode(m, preset = null) {
  await game.settings.set(ID, "mode", m);
  if (preset) await game.settings.set(ID, "preset", preset);
  await wait(900);
  return API().decision();
}

/** GPU time of the glow mesh's draw (its _render wrapped in a timer query, the batch flushed round it) over n stepped frames */
export async function mesh({ n = 120, which = "A" } = {}) {
  const dbg = API().debug(), m = (which === "B" ? dbg.over : which === "C" ? dbg.beyond : which === "L" ? dbg.light : dbg.mesh)?.mesh;
  if (!m) return null;
  const R = canvas.app.renderer, gl = R.gl, ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  if (!ext) return { error: "no EXT_disjoint_timer_query_webgl2" };
  const qs = [], orig = m._render;
  m._render = function (r) {
    r.batch.flush();
    const qq = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, qq);
    try { return orig.call(this, r); } finally { r.batch.flush(); gl.endQuery(ext.TIME_ELAPSED_EXT); qs.push(qq); }
  };
  const T = canvas.app.ticker, st = T.started; T.stop();
  try { let pt = performance.now(); for (let i = 0; i < n; i++) { pt += 1000 / 60; T.update(pt); gl.finish(); } }
  finally { delete m._render; if (st) T.start(); }
  const end = performance.now() + 5000;
  while (performance.now() < end && qs.some((x) => !gl.getQueryParameter(x, gl.QUERY_RESULT_AVAILABLE))) await wait(20);
  const ms = [];
  for (const x of qs) { if (gl.getQueryParameter(x, gl.QUERY_RESULT_AVAILABLE)) ms.push(gl.getQueryParameter(x, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(x); }
  return { draws: ms.length, med: r3(q(ms, 0.5)), p95: r3(q(ms, 0.95)), max: r3(Math.max(0, ...ms)) };
}

export function layer() {
  const d = API().debug(), host = canvas.visibility?.parent;
  return {
    layer: d.layer, overAlpha: d.over?.alpha ?? null, aRenderable: d.mesh?.mesh?.renderable ?? null, live: d.live.entry, ticking: d.ticking,
    rendered: host?.children.map((c) => `${c.name || c.constructor.name}${c.zIndex ? `(z${c.zIndex})` : ""}`) ?? [],
    stats: { ...d.stats, analyseMs: undefined, bakeMs: undefined, liveMs: d.stats.liveMs.slice(-10) }
  };
}

/** n live reads in a row (each its own frame apart): CPU ms of each (draw small, read back, analyse, bake, refresh) */
export async function liveCost({ n = 20 } = {}) {
  const st = API().debug().stats, before = st.liveReads;
  longTasks();
  const ms = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    API().liveRead("force");
    ms.push(performance.now() - t0);
    await wait(200);
  }
  const lt = longTasks(true), a = st.liveAsyncMs.slice(-n);
  return { reads: st.liveReads - before, call: { med: r3(q(ms, 0.5)), p95: r3(q(ms, 0.95)), max: r3(Math.max(0, ...ms)) },
    taken: { med: r3(q(a, 0.5)), p95: r3(q(a, 0.95)), max: r3(Math.max(0, ...a)) }, longTasks: lt };
}

export async function frame(o = {}) {
  const C = await import("/modules/moinen-maps/dev/weather-cost.mjs");
  return C.frame(o);
}

/** the board fully zoomed out (min scale) or at a zoom, centred on the map */
export function view(scale) {
  const r = canvas.dimensions.sceneRect;
  canvas.pan({ x: r.x + r.width / 2, y: r.y + r.height / 2, scale: scale ?? canvas.dimensions.scale?.min ?? 0.2 });
  for (let i = 0; i < 3; i++) canvas.app.ticker.update(performance.now());
}

/** mode x zoom x DPR: the glow mesh's GPU ms and the whole frame (GPU, CPU) */
export async function costTable({ modes = ["glow", "average", "off"], zooms = [null, 0.5, 1], dprs = [1, 2], n = 120 } = {}) {
  const H = await import("/modules/moinen-maps/dev/perf-harness.mjs");
  const rows = [], dpr0 = canvas.app.renderer.resolution;
  try {
    for (const dpr of dprs) {
      await H.setDPR(dpr);
      for (const md of modes) {
        await mode(md);
        for (const z of zooms) {
          view(z ?? undefined); await wait(300);
          const f = await frame({ n });
          rows.push({ mode: md, zoom: z ?? "min", dpr, screen: `${canvas.app.renderer.view.width}x${canvas.app.renderer.view.height}`, mesh: md === "glow" ? await mesh({ n }) : null, frame: f });
        }
      }
    }
  } finally { await H.setDPR(dpr0); }
  return rows;
}

/** GL objects PIXI keeps (textures managed, geometries / buffers bound) and the texture caches */
export function glCounts() {
  const R = canvas.app.renderer;
  return {
    managedTextures: R.texture.managedTextures.length,
    baseTextureCache: Object.keys(PIXI.utils.BaseTextureCache).length,
    textureCache: Object.keys(PIXI.utils.TextureCache).length,
    geometries: Object.keys(R.geometry.managedGeometries ?? {}).length,
    buffers: Object.keys(R.buffer?.managedBuffers ?? {}).length,
    meshInPrimary: canvas.primary.children.filter((c) => c.name === ID).length,
    overInRendered: (canvas.visibility?.parent?.children ?? []).filter((c) => c.name === `${ID}-over`).length,
    beyondInRendered: (canvas.visibility?.parent?.children ?? []).filter((c) => c.name === `${ID}-beyond`).length,
    seenInRendered: (canvas.visibility?.parent?.children ?? []).filter((c) => c.name === `${ID}-seen`).length,
    lightInEffects: (canvas.effects?.children ?? []).filter((c) => c.name === `${ID}-light`).length,
    clipped: (API().debug().clip?.held?.size ?? 0),
    tickers: canvas.app.ticker.count,
    stats: { ...API().debug().stats, analyseMs: undefined, bakeMs: undefined }
  };
}

/** n switches between scenes a / b (each with a setting change in between): counts before / after */
export async function leak({ a, b, n = 20 } = {}) {
  await show(a); await wait(1000);
  const before = glCounts();
  const modes = ["glow", "average", "primary", "glow", "secondary"];
  for (let i = 0; i < n; i++) {
    await show(i % 2 ? a : b);
    await mode(modes[i % modes.length]);
  }
  await show(a); await mode("glow"); await wait(1500);
  return { before, after: glCounts() };
}

let obs = null, tasks = [];
export function longTasks(stop = false) {
  if (stop) { obs?.disconnect(); obs = null; const t = tasks; tasks = []; return t; }
  tasks = [];
  obs = new PerformanceObserver((l) => { for (const e of l.getEntries()) tasks.push({ at: r3(e.startTime), ms: r3(e.duration) }); });
  obs.observe({ type: "longtask", buffered: false });
  return true;
}

/** a webm of `ms` with camera moves: [[atMs, {x, y, scale, duration}]] (scene px) */
export async function rec(name, ms, moves = []) {
  const R = await import("/modules/moinen-maps/dev/weather-rec.mjs");
  return R.rec(name, ms, { during: moves.map(([at, p]) => [at, () => canvas.animatePan(p)]) });
}

/** a real-time recording of the canvas (MediaRecorder at 30 fps), uploaded to Data/mmeg-rec/<name>.webm -> {bytes, path} */
/**
 * a real-time recording of the canvas, uploaded to Data/mmeg-rec/<name>.webm -> {bytes, path, frames}. The frames are stepped
 * here (ticker stopped, one update + capture every 1/30 s of real time), so a hidden pane (throttled animation frames) still
 * records every frame on time; steps [[atMs, async fn]] run between frames.
 */
export async function recReal(name, ms, steps = [], { fps = 30 } = {}) {
  const V = canvas.app.view, C = Object.assign(document.createElement("canvas"), { width: V.width, height: V.height });
  const g2 = C.getContext("2d"), st = C.captureStream(0), track = st.getVideoTracks()[0];
  const rc = new MediaRecorder(st, { mimeType: "video/webm;codecs=vp9", videoBitsPerSecond: 8e6 }), parts = [];
  rc.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  const T = canvas.app.ticker, was = T.started;
  const todo = [...steps].sort((x, y) => x[0] - y[0]);
  let frames = 0;
  T.stop();
  rc.start(500);
  try {
    const t0 = performance.now();
    let next = t0;
    while (performance.now() - t0 < ms) {
      while (todo.length && performance.now() - t0 >= todo[0][0]) { const [, fn] = todo.shift(); try { await fn(); } catch (e) { console.warn("recReal step", e); } }
      T.update(performance.now());
      g2.drawImage(V, 0, 0);
      track.requestFrame();
      frames++;
      next += 1000 / fps;
      while (performance.now() < next) await tick_();
    }
  } finally { if (was) T.start(); }
  await new Promise((r) => { rc.onstop = r; rc.stop(); });
  const blob = new Blob(parts, { type: "video/webm" });
  const FP = foundry.applications.apps.FilePicker.implementation;
  try { await FP.createDirectory("data", "mmeg-rec"); } catch { /* there */ }
  await FP.upload("data", "mmeg-rec", new File([blob], `${name}.webm`, { type: "video/webm" }), {}, { notify: false });
  return { bytes: blob.size, path: `mmeg-rec/${name}.webm`, frames };
}

/* -------------------------------------------- */
/*  The seen source (2026-12-03)                */
/* -------------------------------------------- */
// const G = await import("/modules/moinens-map-edge-glow/dev/live.mjs?v=2")
//   await G.litScene({src, name})       a test scene (night, token vision, padding): a flickering torch at the left edge, a red siren
//                                       at the top edge, a green lamp at the right edge behind a wall (a player in the map cannot
//                                       see it), a blue lamp token to walk along the bottom edge, Test Gracz 1's token inside the map
//                                       -> {sceneId, ids}
//   G.edgeAt(side, f, row)              the glow's edge colour shown now at a side / fraction (row 0 near) -> [r, g, b] 0..255
//   G.sides()                           mean edge colour per side (row 0) now
//   await G.seenCost({n})               GPU ms of the copy (blit) and the reduction (timer queries) over n armed frames; CPU ms
//   G.recStart(fps) / await G.recStop() a webm of the canvas in a page variable; G.recChunk(i, size) its base64 parts
//   await G.walk(tokenId, pts, ms)       a token walked along points (its light moves; animated by Foundry)

const SIDES_ = ["top", "right", "bottom", "left"];

export async function litScene({ src, name = "ZZ-mmeg-lit", w = 1536, h = 1024, grid = 40, darkness = 0.85, padding = 0.25 } = {}) {
  const old = game.scenes.getName(name);
  if (old) await old.delete();
  const s = await Scene.create({ name, width: w, height: h, padding, tokenVision: true, grid: { size: grid, distance: 5 },
    environment: { darknessLevel: darkness, globalLight: { enabled: false } }, fog: { exploration: true },
    levels: [{ name: "L", background: { src } }] });
  await show(s.id);
  const r = canvas.dimensions.sceneRect, u = (px) => (px / grid) * 5;   // px -> distance units
  const L = (x, y, config) => ({ x: r.x + x, y: r.y + y, config: { dim: u(260), bright: u(110), alpha: 0.6, luminosity: 0.5, ...config } });
  const lights = await s.createEmbeddedDocuments("AmbientLight", [
    L(60, h * 0.5, { color: "#ff8a2a", animation: { type: "torch", speed: 6, intensity: 8 } }),
    L(w * 0.5, 60, { color: "#ff1a1a", animation: { type: "siren", speed: 4, intensity: 6 } }),
    L(w - 60, h * 0.5, { color: "#22ff55", animation: { type: "pulse", speed: 3, intensity: 5 } })
  ]);
  // a wall that hides the green lamp (right edge) from the player's token
  await s.createEmbeddedDocuments("Wall", [{ c: [r.x + w - 260, r.y + 20, r.x + w - 260, r.y + h - 20] }]);
  const actor = game.actors.find((a) => a.type) ?? null;
  const p1 = game.users.getName("Test Gracz 1");
  const tok = (x, y, extra) => ({ actorId: actor?.id ?? null, actorLink: false, x: r.x + x, y: r.y + y, width: 1, height: 1, texture: { src: "icons/svg/mystery-man.svg" }, ...extra });
  const tokens = await s.createEmbeddedDocuments("Token", [
    tok(w * 0.55, h - 120, { name: "MMEG player", sight: { enabled: true, range: u(520) }, ownership: p1 ? { default: 0, [p1.id]: 3 } : {} }),
    tok(120, h - 80, { name: "MMEG lamp", sight: { enabled: false }, light: { dim: u(300), bright: u(120), color: "#2a6bff", alpha: 0.8, luminosity: 0.5 } })
  ]);
  return { sceneId: s.id, lights: lights.map((l) => l.id), tokens: tokens.map((t) => t.id), player: p1?.id ?? null };
}

/** the edge texture shown now (the crossfade included) at perimeter side / fraction, row 0..2 -> [r, g, b] */
export function edgeAt(side, f, row = 0) {
  const E = API().debug(), e = E.mesh?.edges ?? E.over?.edges;
  if (!e) return null;
  const r = canvas.dimensions.sceneRect, W = r.width, H = r.height, P = 2 * (W + H);
  const s = side === "top" ? f * W : side === "right" ? W + f * H : side === "bottom" ? W + H + (1 - f) * W : 2 * W + H + (1 - f) * H;
  const N = e.to.baseTexture.width, i = Math.min(N - 1, Math.floor((s / P) * N)), m = e.share();
  const at = (t) => [0, 1, 2].map((k) => t.baseTexture.resource.data[(row * N + i) * 4 + k]);
  const a = at(e.from), b = at(e.to);
  return a.map((v, k) => Math.round(v + (b[k] - v) * m));
}

export function sides() {
  const out = {};
  for (const s of SIDES_) {
    const c = [0, 0, 0];
    for (let f = 0.05; f < 1; f += 0.1) edgeAt(s, f).forEach((v, k) => (c[k] += v / 10));
    out[s] = c.map(Math.round);
  }
  return out;
}

/** GPU ms of the capture's blit and of the reduction that follows it, over n captures (timer queries round both) */
export async function seenCost({ n = 30 } = {}) {
  const S = API().debug().seen;
  if (!S) return { error: "no seen source" };
  const R = canvas.app.renderer, gl = R.gl, ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  if (!ext) return { error: "no timer query" };
  const blit = [], red = [], cpuBlit = [];
  const node = S.cap.node, orig = node.render;
  node.render = function (r) {
    if (!S.cap.armed) return orig.call(this, r);
    r.batch.flush();
    const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    const t0 = performance.now();
    try { return orig.call(this, r); } finally { cpuBlit.push(performance.now() - t0); gl.endQuery(ext.TIME_ELAPSED_EXT); blit.push(q); }
  };
  const C = await import("../scripts/shared/color/index.mjs");
  const before = API().debug().stats.seenReads;
  await wait(n * 1000 / (S.hz || 6) + 1500);
  node.render = orig;
  const done = async (qs) => {
    const end = performance.now() + 4000;
    while (performance.now() < end && qs.some((x) => !gl.getQueryParameter(x, gl.QUERY_RESULT_AVAILABLE))) await wait(20);
    const ms = qs.filter((x) => gl.getQueryParameter(x, gl.QUERY_RESULT_AVAILABLE)).map((x) => gl.getQueryParameter(x, gl.QUERY_RESULT) / 1e6);
    qs.forEach((x) => gl.deleteQuery(x));
    return { n: ms.length, med: r3(q(ms, 0.5)), p95: r3(q(ms, 0.95)), max: r3(Math.max(0, ...ms)) };
  };
  // the blit queries resolved first: on ANGLE a query begun while others are pending also counted queued frame work
  const blitMs = await done(blit);
  // the reduction alone, measured the same way on the last copy
  for (let i = 0; i < 10 && S.cap.rt; i++) {
    // finish first: on ANGLE the query otherwise also counts the frame still queued before it (5.5 ms instead of 0.11)
    gl.finish();
    const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    const p = C.readTextureAsync(S.cap.rt, { maxSide: 256, opaque: true });
    gl.endQuery(ext.TIME_ELAPSED_EXT); red.push(q); await p; await wait(50);
  }
  const st = API().debug().stats, last = (a) => a.slice(-n);
  const sum = (a) => ({ med: r3(q(a, 0.5)), p95: r3(q(a, 0.95)), max: r3(Math.max(0, ...a)) });
  return { reads: st.seenReads - before, screen: `${R.view.width}x${R.view.height}`, res: R.resolution, gpuBlit: blitMs, gpuReduce: await done(red),
    cpuBlitCall: sum(cpuBlit), cpuAfterRead: sum(last(st.seenAsyncMs)), copyToApplied: sum(last(st.seenMs)), visionTests: sum(last(st.seenTests)) };
}

let REC = null;
export function recStart(fps = 30) {
  const V = canvas.app.view, st = V.captureStream(fps);
  const rc = new MediaRecorder(st, { mimeType: "video/webm;codecs=vp9", videoBitsPerSecond: 6e6 }), parts = [];
  rc.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  rc.start(500);
  REC = { rc, parts, b64: null };
  return true;
}
export async function recStop() {
  const R = REC;
  await new Promise((r) => { R.rc.onstop = r; R.rc.stop(); });
  const buf = new Uint8Array(await new Blob(R.parts, { type: "video/webm" }).arrayBuffer());
  let s = ""; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  R.b64 = btoa(s);
  return R.b64.length;
}
export const recChunk = (i, size = 4e6) => REC.b64.slice(i * size, (i + 1) * size);

/** a token walked through scene points (relative to the map's top-left) with Foundry's movement animation */
export async function walk(tokenId, pts, ms = 6000) {
  const r = canvas.dimensions.sceneRect, doc = canvas.scene.tokens.get(tokenId);
  for (const [x, y] of pts) {
    await doc.update({ x: r.x + x, y: r.y + y }, { animation: { duration: ms / pts.length } });
    await wait(ms / pts.length);
  }
}

/* -------------------------------------------- */
/*  Perceptual background (2026-12-04)          */
/* -------------------------------------------- */
// await G.bgVariants()   the last copy of the screen (the seen source) read again and its edge reduced every way: per segment
//   linear (the 0.3.0 way) or OKLab; background linear mean (0.3.0), OKLab mean trimmed 0 / 0.1 / 0.2 / 0.3, median. Each as
//   the toned background (hex, grey byte ~ OKLab L, L). Reference: the band's own pixels, OKLab mean and median L (how the edge
//   looks), and the map source's background (the map picture's mean x the scene's ambient, toned). The whole map must be on screen.
export async function bgVariants({ trims = [0, 0.1, 0.2, 0.3, 0.5] } = {}) {
  const S = API().debug().seen;
  if (!S?.cap?.rt) return { error: "no seen copy" };
  const C = await import("../scripts/shared/color/index.mjs");
  const A = await import("../scripts/analyse.mjs");
  const K = await import("../scripts/core.mjs");
  const R = canvas.app.renderer, m = canvas.stage.worldTransform;
  const pix = await C.readTextureAsync(S.cap.rt, { maxSide: 256, opaque: true });
  const W = R.view.width, H = R.view.height, view = { a: m.a, d: m.d, tx: m.tx, ty: m.ty, res: W / R.screen.width, W, H };
  const rect = canvas.dimensions.sceneRect, d = API().decision(), depth = d.glow.depth;
  const r = A.pictureRect(rect, view, pix.w, pix.h);
  if (!r) return { error: "map not on screen" };
  const tone = d.tone, out = (lab) => { const t = K.toned(lab, tone), rgb = C.fromOklab(t); return { hex: C.hex(rgb), L: r3(t[0]), rawL: r3(lab[0]) }; };
  const strips = (space) => C.edgeStrips(pix.data, pix.w, pix.h, { depth, segments: A.SEGMENTS, rect: r, space });
  const flat = (s) => ["top", "right", "bottom", "left"].flatMap((k) => s[k]).filter(Boolean);
  const lin = flat(strips("linear")), ok = flat(strips("oklab"));
  const linMean = [0, 1, 2].map((k) => lin.reduce((a, x) => a + C.lin255(x.rgb[k]), 0) / lin.length);
  const res = { segments: ok.length, old_linear: out(C.linearToOklab(linMean)) };
  for (const t of trims) res[`oklab_trim${t}`] = out(C.meanLab(ok.map((x) => x.lab), { trim: t }));
  res.module_now = out(A.edgesLab(A.edgesOf(pix, r, depth)));
  // the band's own pixels
  const labs = [];
  const dd = Math.max(1, Math.round(depth * Math.min(r.x1 - r.x0, r.y1 - r.y0)));
  for (let y = r.y0; y < r.y1; y++) for (let x = r.x0; x < r.x1; x++) {
    if (x >= r.x0 + dd && x < r.x1 - dd && y >= r.y0 + dd && y < r.y1 - dd) continue;
    const i = (y * pix.w + x) * 4; labs.push(C.toOklab([pix.data[i], pix.data[i + 1], pix.data[i + 2]]));
  }
  res.band_px = { n: labs.length, meanL: r3(C.meanLab(labs)[0]), medianL: r3(C.meanLab(labs, { trim: 0.5 })[0]), p90L: r3(labs.map((x) => x[0]).sort((a, b) => a - b)[Math.floor(labs.length * 0.9)]) };
  // the map source's background under the scene's darkness
  try {
    const c = await API().colorsOf(), amb = canvas.environment.colors.background.rgb.map((v) => C.srgbToLinear(v));
    const avgLin = C.oklabToLinear(c.average.lab).map((v, k) => v * amb[k]);
    // (the map source's glow: the toned average, times the ambient in the shader: no second toning)
    const lab = C.linearToOklab(avgLin.map((v) => Math.max(0, v)));
    res.map_source = { hex: C.hex(C.fromOklab(lab)), L: r3(lab[0]) };
  } catch (e) { res.map_source = String(e); }
  res.shown = API().debug().shown;
  return res;
}

/** the whole map on screen (share of the view) */
export function fit(share = 0.8) {
  const r = canvas.dimensions.sceneRect, s = canvas.app.renderer.screen;
  canvas.pan({ x: r.x + r.width / 2, y: r.y + r.height / 2, scale: Math.min(s.width / r.width, s.height / r.height) * share });
}

/** OKLab L of the edge segments on the last copy (p10 .. max) */
export async function segL() {
  const C = await import("../scripts/shared/color/index.mjs"), A = await import("../scripts/analyse.mjs");
  const S = API().debug().seen, pix = await C.readTextureAsync(S.cap.rt, { maxSide: 256, opaque: true });
  const R = canvas.app.renderer, m = canvas.stage.worldTransform;
  const e = A.seenEdges(pix, { a: m.a, d: m.d, tx: m.tx, ty: m.ty, res: R.view.width / R.screen.width, W: R.view.width, H: R.view.height }, canvas.dimensions.sceneRect, API().decision().glow.depth);
  const L = [];
  for (const k of SIDES_) { const a = e[k]; for (let i = 0; i < a.length; i += 3) if (!Number.isNaN(a[i])) L.push(C.linearToOklab([a[i], a[i + 1], a[i + 2]])[0]); }
  L.sort((x, y) => x - y);
  const p = (f) => r3(L[Math.floor(f * (L.length - 1))]);
  return { n: L.length, p10: p(0.1), p25: p(0.25), p50: p(0.5), p75: p(0.75), p90: p(0.9), max: p(1) };
}

/** the colour (as seen: the copy after the fog) at scene points relative to the map's top-left, mean of `n` copies -> ["x,y: #hex L"] */
export async function probe(pts, { n = 5 } = {}) {
  const C = await import("../scripts/shared/color/index.mjs");
  const S = API().debug().seen, acc = pts.map(() => [0, 0, 0]);
  for (let t = 0; t < n; t++) {
    S.cap.arm(); await wait(250);
    const pix = await C.readTextureAsync(S.cap.rt, { maxSide: 512, opaque: true });
    const R = canvas.app.renderer, m = canvas.stage.worldTransform, r = canvas.dimensions.sceneRect;
    const kx = pix.w / R.screen.width, ky = pix.h / R.screen.height;
    pts.forEach(([x, y], j) => {
      const X = Math.round((m.a * (r.x + x) + m.tx) * kx), Y = Math.round((m.d * (r.y + y) + m.ty) * ky), k = (Y * pix.w + X) * 4;
      for (let c = 0; c < 3; c++) acc[j][c] += pix.data[k + c] / n;
    });
  }
  return pts.map(([x, y], j) => `${Math.round(x)},${Math.round(y)}: ${C.hex(acc[j])} L${C.toOklab(acc[j])[0].toFixed(3)}`);
}

/* -------------------------------------------- */
/*  Fog consistency (2026-12-04)                */
/* -------------------------------------------- */
// The five steps of the fog check on the litScene (a player's token "MMEG player"): unexplored (centre), the left edge seen,
// left remembered (centre), the bottom edge seen (two edges), bottom remembered (centre), the left edge, into the margin, back.
//   G.fogMoves()                       [[atMs, fn]] for recReal / stepRun
//   await G.stepRun(steps, ms)         the ticker stepped at 60 Hz with gl.finish() each frame (a hidden pane's throttled frames
//                                      do not matter) -> CPU ms of each frame

export function fogMoves() {
  const r = canvas.dimensions.sceneRect, doc = canvas.scene.tokens.getName("MMEG player");
  const mv = (x, y) => () => { doc.update({ x: r.x + x, y: r.y + y }, { animation: { duration: 1000 } }); };
  return [[500, mv(60, 492)], [6000, mv(748, 492)], [12000, mv(900, 944)], [18000, mv(748, 492)], [24000, mv(60, 492)], [28000, mv(-200, 492)], [33000, mv(60, 492)]];
}

export async function stepRun(steps, ms) {
  const T = canvas.app.ticker, was = T.started, gl = canvas.app.renderer.gl;
  const todo = [...steps].sort((a, b) => a[0] - b[0]), fr = [];
  T.stop();
  const t0 = performance.now();
  let next = t0;
  try {
    while (performance.now() - t0 < ms) {
      while (todo.length && performance.now() - t0 >= todo[0][0]) { const [, fn] = todo.shift(); try { fn(); } catch (e) { console.warn("stepRun", e); } }
      const a = performance.now();
      T.update(a); gl.finish();
      fr.push(performance.now() - a);
      next += 1000 / 60;
      while (performance.now() < next) await tick_();
    }
  } finally { if (was) T.start(); }
  return fr;
}

/* -------------------------------------------- */
/*  Fog for every source and mode (2026-12-04)  */
/* -------------------------------------------- */
// G.fogState()   what this client draws round the map now: decision (mode, source), layer, B's alpha, the background colour
//   (flat: shown; glow: the tracked base), the edge colour per side (row 0), Foundry's fog colours, the explored analysis,
//   costs (map-source bakes, explored analyses, vision tests)
export function fogState() {
  const D = API().debug(), d = API().decision(), e = D.mesh?.edges ?? D.over?.edges;
  const hx = (a) => "#" + [...a].map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("");
  const st = D.stats, sum = (a) => (a.length ? { n: a.length, med: r3(q(a, 0.5)), max: r3(Math.max(...a)) } : null);
  return {
    user: game.user.name, mode: d.mode, source: d.source, layer: D.layer, overAlpha: D.over?.alpha ?? null, edgesLit: D.edgesLit,
    shown: D.shown, base: e ? hx(e.base1) : null, sides: e && D.mesh ? sides() : null,
    fog: { unexplored: canvas.colors.fogUnexplored.css, explored: canvas.colors.fogExplored.css, overlay: !!canvas.visibility?.visibilityOverlay },
    explored: D.explored ? { has: !!D.explored.an, mean: D.explored.an?.mean?.hex ?? null } : null,
    cost: { mapBakes: st.mapBakes, mapBakeMs: sum(st.mapBakeMs), exploredMs: sum(st.exploredMs), visionTests: sum(st.seenTests) }
  };
}

// A player's fog run on the litScene (token "MMEG player" owned by the player): G.preview sets this client's world values
// (glow-config preview, no GM needed), resetFog() deletes the player's own exploration with the token in the centre,
// fogCase(name, preview, {rec, ms, to}) centre (unexplored) -> an edge (seen) -> centre (remembered), fogState() at each step,
// long tasks, costs; rec: a real-time webm uploaded to Data/mmeg-rec (the folder must exist: a player cannot create it).
let EXPL = 0, EXPL_FOG = null;
export async function preview(values) { (await import("../scripts/glow-config.mjs")).GlowConfig.preview(values); }
export async function resetFog() {
  const r = canvas.dimensions.sceneRect, doc = canvas.scene.tokens.getName("MMEG player");
  await Promise.race([doc.update({ x: r.x + 748, y: r.y + 492 }, { animate: false }), wait(5000)]);
  await wait(800);
  const ex = canvas.fog.exploration;
  // (a player may delete the own exploration though the document says isOwner false)
  if (ex?.id) { try { await Promise.race([ex.delete(), wait(5000)]); } catch (e) { console.warn("resetFog", e); } }
  await wait(2500);
}
export async function fogCase(name, values, { rec = true, ms = 20000, to = [60, 492] } = {}) {
  if (EXPL_FOG !== canvas.fog) { EXPL_FOG = canvas.fog; canvas.fog.addEventListener("explored", () => EXPL++); }
  await preview(values);
  await resetFog();
  fit(0.62);
  await wait(1500);
  const r = canvas.dimensions.sceneRect, doc = canvas.scene.tokens.getName("MMEG player"), LOG = [];
  const snap = (tag) => () => { const s = fogState(); LOG.push({ tag, shown: s.shown, base: s.base, sides: s.sides, layer: s.layer, explored: s.explored?.mean ?? s.explored, exploredEvents: EXPL }); };
  const mv = (x, y) => () => { doc.update({ x: r.x + x, y: r.y + y }, { animation: { duration: 1000 } }); };
  const T0 = performance.now(), lt = [], po = new PerformanceObserver((l) => { for (const e of l.getEntries()) lt.push(`${Math.round(e.startTime - T0)}:${Math.round(e.duration)}`); });
  po.observe({ type: "longtask" });
  const before = structuredClone(API().debug().stats);
  const steps = [[300, snap("start")], [3500, snap("unexplored")], [4000, mv(...to)], [9500, snap("edge-seen")], [10000, mv(748, 492)],
    [12000, snap("edge-leaving+1s")], [15500, snap("edge-remembered+4.5s")], [19500, snap("edge-remembered")]];
  let res = null, frames = null;
  if (rec) res = await recReal(name, ms, steps);
  else {
    // the ticker stepped at 60 Hz (a hidden pane runs no animation frames): CPU ms of each frame
    const fr = await stepRun(steps, ms), sorted = [...fr].sort((a, b) => a - b);
    frames = { n: fr.length, med: r3(q(sorted, 0.5)), p99: r3(q(sorted, 0.99)), max: r3(sorted.at(-1) ?? 0), over50: fr.filter((x) => x > 50).length };
  }
  po.disconnect();
  const st = API().debug().stats;
  return { res, frames, LOG, longTasks: lt, cost: { mapBakes: st.mapBakes - before.mapBakes, mapBakeMs: st.mapBakeMs.slice(-30), exploredN: st.explored - before.explored,
    exploredMs: st.exploredMs.slice(-10), visionTests: st.seenTests.slice(-10) } };
}
