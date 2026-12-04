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
//   pixelFrame(rect, m, bind)   the snapped frame (pure, tested)
//   class MapClip               install(layers), uninstall(), installed

/**
 * The screen frame (global CSS px, as PIXI's filterArea) whose device pixels are exactly the ones the map covers. rect: the map
 * (scene px); m: the stage's world transform {a, d, tx, ty} (no rotation); bind: the render target bound now {sf, df, res}
 * (source frame, destination frame, resolution: FilterSystem.roundFrame's mapping, device = ((g - sf.x) * df.w / sf.w + df.x) *
 * res). A pixel belongs to the map when its centre lies in the map (GL's rule: left / top edges in, right / bottom out), so the
 * frame's edges are ceil(edge - 0.5) in device px; whole device px stay as they are through roundFrame. Clipped to the target.
 * -> {x, y, width, height} (width / height 0: the map is not on the target)
 */
export function pixelFrame(rect, m, { sf, df, res }) {
  if (!(sf.width > 0 && sf.height > 0 && df.width > 0 && df.height > 0 && res > 0)) return { x: 0, y: 0, width: 0, height: 0 };
  const devX = (g) => ((g - sf.x) * df.width / sf.width + df.x) * res, devY = (g) => ((g - sf.y) * df.height / sf.height + df.y) * res;
  const toX = (X) => (X / res - df.x) * sf.width / df.width + sf.x, toY = (Y) => (Y / res - df.y) * sf.height / df.height + sf.y;
  const gx0 = m.a * rect.x + m.tx, gx1 = m.a * (rect.x + rect.width) + m.tx;
  const gy0 = m.d * rect.y + m.ty, gy1 = m.d * (rect.y + rect.height) + m.ty;
  // the target's own pixels: [df.x, df.x + df.width] x res
  const lx = Math.round(df.x * res), ly = Math.round(df.y * res), hx = Math.round((df.x + df.width) * res), hy = Math.round((df.y + df.height) * res);
  const X0 = Math.max(lx, Math.ceil(devX(Math.min(gx0, gx1)) - 0.5)), X1 = Math.min(hx, Math.ceil(devX(Math.max(gx0, gx1)) - 0.5));
  const Y0 = Math.max(ly, Math.ceil(devY(Math.min(gy0, gy1)) - 0.5)), Y1 = Math.min(hy, Math.ceil(devY(Math.max(gy0, gy1)) - 0.5));
  if (!(X1 > X0 && Y1 > Y0)) return { x: toX(lx), y: toY(ly), width: 0, height: 0 };
  const x = toX(X0), y = toY(Y0);
  return { x, y, width: toX(X1) - x, height: toY(Y1) - y };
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
      const slot = { value: layer.filterArea ?? null, rect: new PIXI.Rectangle() };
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
    const rts = R.renderTexture, cur = rts.current;
    const out = pixelFrame(r, canvas.stage.worldTransform, { sf: rts.sourceFrame, df: rts.destinationFrame, res: cur ? cur.resolution : R.resolution });
    const q = slot.rect;
    q.x = out.x; q.y = out.y; q.width = out.width; q.height = out.height;
    return q;
  }
}
