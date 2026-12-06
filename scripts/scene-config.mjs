// The scene configuration's own "Edge glow" tab (GM only): the mode and the glow preset for this scene ("as the world" by
// default), a fixed colour (empty = picked from the map; the flat colour, and the glow's background colour), and preview
// swatches of the map's colours (main / second / average, click one to fix it) with a strip of the baked edge colours, and an
// eyedropper (the next click on the board picks the map's colour there, toned like the flat colours; Esc cancels).
// A real ApplicationV2 tab (an entry in SceneConfig.TABS and a part in SceneConfig.PARTS whose template the render hook
// fills); its inputs are named flags.<module>.<key>, so the window's own Save writes them. Every change is previewed at once
// on this client; closing without Save puts the saved look back.
// The same fields in each Level's own configuration (LevelConfig, Foundry v14 keeps a map picture per Level): empty = as the
// scene; a Level's choice wins over its scene's while that Level is the one seen.
import { MODULE_ID, MODES, PRESETS, cleanFlag } from "./core.mjs";
import { EDGE_N, EDGE_ROWS } from "./analyse.mjs";

const TAB = "mmeg";
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const L = (k) => esc(game.i18n.localize(`MMEG.${k}`));

function addSceneTab() {
  const SC = foundry.applications?.sheets?.SceneConfig;
  if (!SC?.TABS?.sheet?.tabs || !SC.PARTS) return false;
  const tabs = SC.TABS.sheet.tabs;
  if (!tabs.some((t) => t.id === TAB)) tabs.push({ id: TAB, icon: "fa-solid fa-sun", label: "MMEG.Scene.Tab" });
  if (!(TAB in SC.PARTS)) {
    const footer = SC.PARTS.footer;
    if (footer) delete SC.PARTS.footer;
    SC.PARTS[TAB] = { template: `modules/${MODULE_ID}/templates/scene-tab.hbs`, scrollable: [""] };
    if (footer) SC.PARTS.footer = footer;
  }
  return true;
}

/** the baked edge texture as a strip: the perimeter unrolled left to right, near (top) to far (bottom) */
function drawStrip(cv, edge) {
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  if (!edge) { ctx.clearRect(0, 0, cv.width, cv.height); return; }
  const img = ctx.createImageData(EDGE_N, EDGE_ROWS);
  img.data.set(edge);
  const tmp = document.createElement("canvas");
  tmp.width = EDGE_N; tmp.height = EDGE_ROWS;
  tmp.getContext("2d").putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(tmp, 0, 0, cv.width, cv.height);
}

/**
 * The eyedropper: the next left click on the board (captured before Foundry sees it) gives its scene point to pick(point);
 * Esc, a right click or the window closing cancels. -> a function that cancels.
 */
function pickOnBoard(pick, done) {
  const view = canvas?.app?.view;
  if (!view) return () => {};
  const cursor = view.style.cursor;
  view.style.cursor = "crosshair";
  const stop = () => {
    view.style.cursor = cursor;
    view.removeEventListener("pointerdown", onDown, true);
    window.removeEventListener("keydown", onKey, true);
  };
  const onDown = (ev) => {
    ev.preventDefault(); ev.stopImmediatePropagation();
    stop();
    if (ev.button !== 0) return done(null);
    done(pick(canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY })));
  };
  const onKey = (ev) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopImmediatePropagation(); stop(); done(null); } };
  view.addEventListener("pointerdown", onDown, true);
  window.addEventListener("keydown", onKey, true);
  return () => { stop(); };
}

/** The Scene tab and the Level fieldset; deps {setPreview, colorsOf, pickAt} of main.mjs (fieldsFor) */
export function registerSceneConfig(deps) {
  const { setPreview } = deps;
  let tabbed = false;
  try { tabbed = addSceneTab(); } catch (e) { console.warn(`${MODULE_ID} | scene config tab`, e); }
  for (const sheet of ["SceneConfig", "LevelConfig"]) {
    Hooks.on(`close${sheet}`, (app) => { try { setPreview(app.document, null); } catch (e) { console.warn(`${MODULE_ID} | preview`, e); } });
  }
  Hooks.on("renderSceneConfig", (app, element) => {
    try {
      const root = element instanceof HTMLElement ? element : element?.[0];
      const scene = app.document;
      if (!root || !scene) return;
      let tab = root.querySelector(`.tab[data-tab="${TAB}"]`);
      if (!game.user?.isGM) { root.querySelector(`nav [data-tab="${TAB}"]`)?.remove(); tab?.remove(); return; }
      if (!tab && !tabbed) tab = root.querySelector('.tab[data-tab="basics"]');
      if (!tab || tab.querySelector(".mmeg-scene")) return;
      tab.append(fieldsFor(scene, deps));
    } catch (e) { console.warn(`${MODULE_ID} | scene config`, e); }
  });
  // a Level's own fields: a fieldset at the end of the LevelConfig's body (it has no tabs), named flags.<module>.<key> too
  Hooks.on("renderLevelConfig", (app, element) => {
    try {
      const root = element instanceof HTMLElement ? element : element?.[0];
      const level = app.document;
      if (!root || !level?.parent || !game.user?.isGM || root.querySelector(".mmeg-scene")) return;
      const body = root.querySelector('[data-application-part="body"]') ?? root.querySelector(".window-content");
      if (!body) return;
      const set = document.createElement("fieldset");
      set.className = "mmeg-level";
      set.innerHTML = `<legend>${L("Scene.Tab")}</legend>`;
      set.append(fieldsFor(level, deps));
      body.append(set);
    } catch (e) { console.warn(`${MODULE_ID} | level config`, e); }
  });
}

/**
 * The fields of a Scene's tab or a Level's fieldset (doc: the Scene or the Level). setPreview(doc, flag | null): the unsaved
 * values on this client; colorsOf(scene, {level}): the map's colours; pickAt(point): the map's toned colour at a scene point of
 * the board (main.mjs).
 */
function fieldsFor(doc, { setPreview, colorsOf, pickAt }) {
  const isLevel = doc.documentName === "Level";
  const scene = isLevel ? doc.parent : doc;
  const level = isLevel ? doc : undefined;
  const f = cleanFlag(doc.flags?.[MODULE_ID]);
  const n = (k) => `flags.${MODULE_ID}.${k}`;
  const options = (list, prefix, sel) => [`<option value=""${sel ? "" : " selected"}>${L(isLevel ? "Level.Scene" : "Scene.World")}</option>`,
    ...list.map((v) => `<option value="${v}"${v === sel ? " selected" : ""}>${L(`${prefix}.${v}`)}</option>`)].join("");
  const wrap = document.createElement("div");
  wrap.className = "mmeg-scene";
  wrap.innerHTML = `
    <p class="hint">${L(isLevel ? "Level.Intro" : "Scene.Intro")}</p>
    <div class="form-group">
      <label>${L("Settings.Mode.Name")}</label>
      <div class="form-fields"><select name="${n("mode")}">${options(MODES, "Mode", f.mode)}</select></div>
    </div>
    <div class="form-group">
      <label>${L("Settings.Preset.Name")}</label>
      <div class="form-fields"><select name="${n("preset")}">${options(PRESETS, "Preset", f.preset)}</select></div>
      <p class="hint">${L("Scene.PresetHint")}</p>
    </div>
    <div class="form-group">
      <label>${L("Scene.Color")}</label>
      <div class="form-fields">
        <color-picker name="${n("color")}" value="${esc(f.color)}"></color-picker>
        <button type="button" class="mmeg-pick" data-tooltip="${L("Scene.Pick")}"><i class="fa-solid fa-eye-dropper" inert></i></button>
        <button type="button" class="mmeg-clear" data-tooltip="${L("Scene.ClearHint")}"><i class="fa-solid fa-eraser" inert></i></button>
      </div>
      <p class="hint">${L(isLevel ? "Level.ColorHint" : "Scene.ColorHint")}</p>
    </div>
    <fieldset class="mmeg-preview">
      <legend>${L("Scene.Preview")}</legend>
      <div class="mmeg-swatches">
        ${["primary", "secondary", "average"].map((k) => `<button type="button" class="mmeg-swatch" data-key="${k}" disabled>
          <span class="mmeg-chip"></span><span class="mmeg-name">${L(`Mode.${k}`)}</span><code class="mmeg-hex">…</code></button>`).join("")}
      </div>
      <canvas class="mmeg-strip" width="${EDGE_N}" height="24"></canvas>
      <p class="hint mmeg-preview-hint">${L(isLevel ? "Level.PreviewHint" : "Scene.PreviewHint")}</p>
    </fieldset>`;
  const picker = wrap.querySelector("color-picker");
  const prefix = `flags.${MODULE_ID}.`;
  const values = () => {
    const o = {};
    for (const el of wrap.querySelectorAll(`[name^="${prefix}"]`)) o[el.name.slice(prefix.length)] = el.value ?? "";
    return o;
  };
  let queued = 0;
  const onEdit = () => {
    if (queued) return;
    queued = requestAnimationFrame(() => { queued = 0; try { setPreview(doc, values()); } catch (e) { console.warn(`${MODULE_ID} | preview`, e); } });
  };
  wrap.addEventListener("input", onEdit);
  wrap.addEventListener("change", onEdit);
  const setColor = (h) => { picker.value = h; picker.dispatchEvent(new Event("change", { bubbles: true })); };
  wrap.querySelector(".mmeg-clear").addEventListener("click", (ev) => { ev.preventDefault(); setColor(""); });
  let cancelPick = null;
  const pickBtn = wrap.querySelector(".mmeg-pick");
  pickBtn.addEventListener("click", (ev) => {
    ev.preventDefault();
    if (cancelPick) { cancelPick(); cancelPick = null; pickBtn.classList.remove("active"); return; }
    if (scene.id !== canvas?.scene?.id || !canvas.ready || (level && level.id !== canvas.level?.id)) return ui.notifications?.warn(game.i18n.localize("MMEG.Scene.PickNotShown"));
    ui.notifications?.info(game.i18n.localize("MMEG.Scene.PickHint"));
    pickBtn.classList.add("active");
    cancelPick = pickOnBoard(pickAt, (c) => {
      cancelPick = null;
      pickBtn.classList.remove("active");
      if (c?.hex && wrap.isConnected) setColor(c.hex);
    });
  });
  Hooks.once(isLevel ? "closeLevelConfig" : "closeSceneConfig", () => { cancelPick?.(); cancelPick = null; });
  setPreview(doc, null);
  // the map's colours (read on the GPU; a scene or Level not on the board loads its map picture first)
  colorsOf(scene, level ? { level } : {}).then((c) => {
    if (!wrap.isConnected) return;
    for (const b of wrap.querySelectorAll(".mmeg-swatch")) {
      const hex = c?.[b.dataset.key]?.hex;
      b.querySelector(".mmeg-hex").textContent = hex ?? "—";
      if (!hex) continue;
      b.querySelector(".mmeg-chip").style.background = hex;
      b.disabled = false;
      b.dataset.tooltip = game.i18n.localize("MMEG.Scene.UseColor");
      b.addEventListener("click", (ev) => { ev.preventDefault(); setColor(hex); });
    }
    drawStrip(wrap.querySelector(".mmeg-strip"), c?.edge ?? null);
    if (!c?.average) wrap.querySelector(".mmeg-preview-hint").textContent = game.i18n.localize("MMEG.Scene.NoMap");
  }).catch((e) => console.warn(`${MODULE_ID} | scene colours`, e));
  return wrap;
}
