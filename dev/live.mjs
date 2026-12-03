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
  const dbg = API().debug(), m = (which === "B" ? dbg.over : which === "C" ? dbg.beyond : dbg.mesh)?.mesh;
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
