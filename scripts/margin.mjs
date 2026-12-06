// The margin outside the map belongs to the glow (owner 2026-12-04: "the lights just go out past the map; this is meant to
// simulate a TV backlight"). While layer A runs, Foundry's lighting is kept on the map: its effect layers (the background
// alterations of vision through three containers, illumination with darkness and every light, coloration, darkness sources)
// each composite their own filter over the board, over a filterArea Foundry sets to the whole screen. MapClip gives each of
// them, instead, the screen
// pixels the map itself covers (the scene rectangle as the stage shows it now, snapped to the device pixels the map is drawn
// into), so no light circle, colour, darkness or vision effect reaches the padding: the filters skip those pixels entirely (it
// is also less GPU work zoomed out). The padding then shows layer A as drawn, lit only by the glow's own pass L (glow-mesh.mjs).
// The getter is read once per layer per frame inside PIXI's FilterSystem.push (a few multiplications). Foundry's own value (set
// in each layer's _draw) is kept by the setter and put back on uninstall: everything as before with the glow off.
// A layer whose filter renders below the target's resolution (Foundry's illumination outside the maximum performance mode: half)
// is composited back with a bilinear read of its low-resolution texture. Where the frame ends inside the screen (right / bottom of
// the map) the last map pixel read a quarter of the empty texel past the frame: at night that pixel lost half its darkness, a
// bright line along the map's right and bottom edges that flickered with every pan / zoom step (owner 2026-12-06, "dolny prawy
// róg"; measured 25 -> 52 luma at darkness 1). farPad() then grows the frame's right / bottom end by the fewest device pixels that
// make the texel that read lands on part of the frame (0 or 1 px at half resolution; the padding pixel it adds is lit as the map).
//   pixelFrame(rect, m, bind, k)   the snapped frame (pure, tested)
//   farPad(w, k)                   device px to add at the far end of a frame w device px wide drawn at k x its resolution (pure)
//   class MapClip               install(layers), uninstall(), installed

/**
 * The screen frame (global CSS px, as PIXI's filterArea) whose device pixels are exactly the ones the map covers. rect: the map
 * (scene px); m: the stage's world transform {a, d, tx, ty} (no rotation); bind: the render target bound now {sf, df, res}
 * (source frame, destination frame, resolution: FilterSystem.roundFrame's mapping, device = ((g - sf.x) * df.w / sf.w + df.x) *
 * res). A pixel belongs to the map when its centre lies in the map (GL's rule: left / top edges in, right / bottom out), so the
 * frame's edges are ceil(edge - 0.5) in device px; whole device px stay as they are through roundFrame. Clipped to the target.
 * k (default 1): the layer's filter resolution / the target's; below 1 the right / bottom ends grow by farPad (see the header).
 * -> {x, y, width, height} (width / height 0: the map is not on the target)
 */
export function pixelFrame(rect, m, { sf, df, res }, k = 1) {
  if (!(sf.width > 0 && sf.height > 0 && df.width > 0 && df.height > 0 && res > 0)) return { x: 0, y: 0, width: 0, height: 0 };
  const devX = (g) => ((g - sf.x) * df.width / sf.width + df.x) * res, devY = (g) => ((g - sf.y) * df.height / sf.height + df.y) * res;
  const toX = (X) => (X / res - df.x) * sf.width / df.width + sf.x, toY = (Y) => (Y / res - df.y) * sf.height / df.height + sf.y;
  const gx0 = m.a * rect.x + m.tx, gx1 = m.a * (rect.x + rect.width) + m.tx;
  const gy0 = m.d * rect.y + m.ty, gy1 = m.d * (rect.y + rect.height) + m.ty;
  // the target's own pixels: [df.x, df.x + df.width] x res
  const lx = Math.round(df.x * res), ly = Math.round(df.y * res), hx = Math.round((df.x + df.width) * res), hy = Math.round((df.y + df.height) * res);
  const X0 = Math.max(lx, Math.ceil(devX(Math.min(gx0, gx1)) - 0.5));
  let X1 = Math.min(hx, Math.ceil(devX(Math.max(gx0, gx1)) - 0.5));
  const Y0 = Math.max(ly, Math.ceil(devY(Math.min(gy0, gy1)) - 0.5));
  let Y1 = Math.min(hy, Math.ceil(devY(Math.max(gy0, gy1)) - 0.5));
  if (!(X1 > X0 && Y1 > Y0)) return { x: toX(lx), y: toY(ly), width: 0, height: 0 };
  X1 = Math.min(hx, X1 + farPad(X1 - X0, k)); Y1 = Math.min(hy, Y1 + farPad(Y1 - Y0, k));
  const x = toX(X0), y = toY(Y0);
  return { x, y, width: toX(X1) - x, height: toY(Y1) - y };
}

/**
 * A frame w device px wide drawn by a filter at k (0 < k <= 1) x the target's resolution has ceil(w x k) texels from its start; the
 * composite reads the last pixel (centre w - 0.5) bilinearly from texels floor((w - 0.5) k - 0.5) and the next one. When that next
 * texel is past the texture's drawn ones (empty), the fewest device px e that make ceil((w + e) k) reach it; 0 at full resolution.
 */
export function farPad(w, k = 1) {
  if (!(k > 0 && k < 1) || !(w > 0)) return 0;
  const need = Math.floor((w - 0.5) * k - 0.5) + 2;   // texels the read needs (index + 1, + 1 for the count)
  let e = 0;
  while (Math.ceil((w + e) * k - 1e-9) < need && e < 64) e++;
  return e;
}

export class MapClip {
  constructor() {
    /** layer -> {value: Foundry's filterArea, rect: our PIXI.Rectangle} */
    this.held = new Map();
  }

  get installed() { return this.held.size > 0; }

  /** layers: Foundry's effect layers (each with its own filter over a screen-wide filterArea); installed ones are kept */
  install(layers) {
    for (const layer of layers) {
      if (!layer || layer.destroyed || this.held.has(layer)) continue;
      const own = Object.getOwnPropertyDescriptor(layer, "filterArea");
      if (own && !("value" in own)) continue;        // someone else's accessor: leave it alone
      const slot = { value: layer.filterArea ?? null, rect: new PIXI.Rectangle(), layer };
      this.held.set(layer, slot);
      Object.defineProperty(layer, "filterArea", {
        configurable: true,
        enumerable: true,
        get: () => this.#frame(slot),
        set: (v) => { slot.value = v; }               // Foundry's next _draw: kept for uninstall
      });
    }
  }

  /** Foundry's own filterArea back on every layer */
  uninstall() {
    for (const [layer, slot] of this.held) {
      try {
        delete layer.filterArea;
        layer.filterArea = slot.value;
      } catch (e) { console.warn("moinens-map-edge-glow | map clip uninstall", e); }
    }
    this.held.clear();
  }

  /** the map's device pixels on the target bound now (read inside FilterSystem.push); Foundry's value without a board */
  #frame(slot) {
    const r = canvas?.dimensions?.sceneRect, R = canvas?.app?.renderer;
    if (!r || !R || !canvas.stage) return slot.value;
    const rts = R.renderTexture, cur = rts.current, res = cur ? cur.resolution : R.resolution;
    // (the resolution PIXI's FilterSystem.push gives the layer's filters: the least of theirs, the target's for none; read here, inside
    // that push, as Foundry's illumination getter means it: half of the target bound now)
    let fres = res;
    for (const f of slot.layer?.filters ?? []) if (f && f.enabled !== false) fres = Math.min(fres, f.resolution || res);
    const out = pixelFrame(r, canvas.stage.worldTransform, { sf: rts.sourceFrame, df: rts.destinationFrame, res }, fres / res);
    const q = slot.rect;
    q.x = out.x; q.y = out.y; q.width = out.width; q.height = out.height;
    return q;
  }
}
