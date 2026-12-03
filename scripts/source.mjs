// The live mode's picture of the map AS SHOWN (plan §3.5): the level's background, the tiles over the map and moinen-maps' damage
// layer, drawn small into our own RenderTexture (never canvas.primary's texture: that one is screen sized, misses the map's
// edges when zoomed in, and holds our own glow). The shared reader (shared/color pixels-gpu) then box-filters it down and reads
// it back. One RenderTexture and a few sprites per board, reused for every read; destroy() frees them.
//   tilesOver(rect)          the tiles drawn into the picture: shown to everyone (not hidden), with a mesh and a texture
//   damageLayer()            moinen-maps' damage container on the board (its read-only depthLink API), or null
//   hasVideo(list)           does a texture of the list play a video (the continuous mode reads only then)
//   class MapSource          render({rect, background, tiles, damage}) -> RenderTexture | null; destroy()

/**
 * the picture's longer side: a quarter of the map picture's, 256..512 px (the reader's box chain then averages it down to the
 * read; map pictures and tiles carry mipmaps, so drawing them smaller is itself an average)
 */
export const sourceSide = (picturePx) => Math.max(256, Math.min(512, Math.ceil((picturePx || 0) / 4)));

const isVideoTex = (tex) => tex?.baseTexture?.resource?.source instanceof HTMLVideoElement;

export function hasVideo(meshes) {
  return meshes.some((m) => m && !m.destroyed && isVideoTex(m.texture));
}

/** tiles over the map rect that everyone sees (hidden ones are the GM's), drawn on this level, with a loaded texture */
export function tilesOver(rect) {
  const out = [];
  for (const t of globalThis.canvas?.tiles?.placeables ?? []) {
    const doc = t.document, m = t.mesh;
    if (!m || m.destroyed || !m.visible || doc.hidden || !(doc.alpha > 0)) continue;
    if (!m.texture?.baseTexture?.valid) continue;
    // scene px from the document (a rotated tile: its circumscribed square)
    const r = Math.hypot(doc.width, doc.height) / 2, cx = doc.x + doc.width / 2, cy = doc.y + doc.height / 2;
    if (cx + r < rect.x || cy + r < rect.y || cx - r > rect.x + rect.width || cy - r > rect.y + rect.height) continue;
    out.push(t);
  }
  return out;
}

/** moinen-maps' damage layer (versioned read-only API), or null */
export function damageLayer() {
  try {
    const link = game.modules.get("moinen-maps")?.api?.destruction?.depthLink;
    if (!link || link.v !== 1) return null;
    const objs = link.layers()?.objs;
    return objs && !objs.destroyed && objs.children.length ? objs : null;
  } catch { return null; }
}

export class MapSource {
  constructor() {
    this.root = new PIXI.Container();
    this.sprites = [];
    this.rt = null;
    this.matrix = new PIXI.Matrix();
  }

  #sprite(i) {
    let s = this.sprites[i];
    if (!s) { s = this.sprites[i] = new PIXI.Sprite(PIXI.Texture.EMPTY); this.root.addChild(s); }
    return s;
  }

  /**
   * The map rect (scene px) drawn small: background mesh, then the tiles (their placement copied from their meshes, the
   * document's alpha, not a hover / occlusion fade), then the damage layer. side = longer side in px. -> the RenderTexture.
   */
  render({ rect, side, background, tiles = [], damage = null, renderer = canvas.app.renderer }) {
    if (!(rect?.width > 0 && rect?.height > 0)) return null;
    const k = side / Math.max(rect.width, rect.height);
    const w = Math.max(1, Math.round(rect.width * k)), h = Math.max(1, Math.round(rect.height * k));
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
      this.rt?.destroy(true);
      this.rt = PIXI.RenderTexture.create({ width: w, height: h });
    }
    const list = [];
    if (background && !background.destroyed && background.texture?.baseTexture?.valid) list.push([background, 1]);
    for (const t of tiles) list.push([t.mesh, t.document.alpha]);
    let i = 0;
    for (const [m, alpha] of list) {
      const s = this.#sprite(i++);
      s.texture = m.texture;
      s.anchor.copyFrom(m.anchor);
      s.transform.setFromMatrix(m.localTransform);
      s.alpha = alpha;
      s.tint = m.tint ?? 0xffffff;
      s.blendMode = m.blendMode ?? PIXI.BLEND_MODES.NORMAL;
      s.visible = true;
    }
    for (let j = i; j < this.sprites.length; j++) { this.sprites[j].visible = false; this.sprites[j].texture = PIXI.Texture.EMPTY; }
    this.root.scale.set(k);
    this.root.position.set(-rect.x * k, -rect.y * k);
    renderer.render(this.root, { renderTexture: this.rt, clear: true });
    if (damage) {
      // the damage container lives in the primary group in scene px: drawn with our scale, then Foundry's next frame puts its
      // world transform back (every frame updates it)
      try {
        this.matrix.set(k, 0, 0, k, -rect.x * k, -rect.y * k);
        renderer.render(damage, { renderTexture: this.rt, clear: false, transform: this.matrix });
      } catch (e) { console.warn("moinens-map-edge-glow | damage layer read", e); }
    }
    // hold no picture: the sprites keep their slots, not the textures
    for (let j = 0; j < i; j++) this.sprites[j].texture = PIXI.Texture.EMPTY;
    return this.rt;
  }

  destroy() {
    try {
      this.root.destroy({ children: true, texture: false, baseTexture: false });
      this.rt?.destroy(true);
    } catch (e) { console.warn("moinens-map-edge-glow | map source destroy", e); }
    this.rt = null;
    this.sprites = [];
  }
}
