// The seen source: a copy of the board's picture AS THIS CLIENT SEES IT, taken in the middle of the frame, right after the
// visibility group (the fog) and before the interface (grid, token borders and names, drawing frames, controls). So it holds the
// map with its tiles, tokens, drawings and weather (the primary group), lit by Foundry's lighting (darkness, lights and their
// animation, coloration) and covered by this client's fog: what a player does not see is not in it.
//
// One capture node in the rendered group (render() does nothing unless armed: zero cost on other frames). Armed, it copies the
// screen at half size into a RenderTexture (one framebuffer blit: a 2:1 linear blit is an exact 2 x 2 box filter, no shader,
// no read back). After the frame the shared reader (shared/color readTextureAsync, opaque: the screen's alpha is not coverage)
// box-filters the copy down and reads it back behind a fence; the edge bands are then cut from it on the CPU (analyse.mjs
// seenEdges) with the stage's transform recorded at the copy.
//   class SeenCapture   node (add it to the board), arm(), take() -> {rt, view} | null, destroy()

export class SeenCapture {
  constructor(name) {
    this.node = new PIXI.Container();
    this.node.name = name;
    this.node.eventMode = "none";
    this.node.render = (renderer) => this.#onRender(renderer);
    this.rt = null;
    this.armed = false;
    this.shot = null;
    this.skipped = "";      // why the last armed frame copied nothing (dev)
  }

  /** copy the screen on the next rendered frame */
  arm() { this.armed = true; }

  /** the copy of the last armed frame ({rt, view}), once; null when none is waiting */
  take() { const s = this.shot; this.shot = null; return s; }

  #onRender(renderer) {
    if (!this.armed) return;
    this.armed = false;
    try { this.shot = this.#copy(renderer); } catch (e) { this.shot = null; this.skipped = String(e?.message ?? e); }
  }

  /**
   * The blit (as Foundry's FramebufferSnapshot does it, at half size). Only the canvas itself is copied: when the frame is
   * drawn into a render texture (a filter round the board) the stage transform does not map to it, so nothing is taken.
   */
  #copy(renderer) {
    const fbSys = renderer.framebuffer, fb = fbSys.current;
    if (fb) { this.skipped = "board drawn into a render texture"; return null; }
    const gl = renderer.gl;
    if (typeof gl.blitFramebuffer !== "function") { this.skipped = "no WebGL2"; return null; }
    const view = renderer.view, W = view.width, H = view.height;
    if (!(W > 0 && H > 0)) return null;
    const w = Math.max(1, Math.ceil(W / 2)), h = Math.max(1, Math.ceil(H / 2));
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
      this.rt?.destroy(true);
      this.rt = PIXI.RenderTexture.create({ width: w, height: h, resolution: 1, scaleMode: PIXI.SCALE_MODES.LINEAR });
    }
    renderer.batch.flush();
    const viewport = fbSys.viewport;
    // the canvas is stored bottom up: read it flipped so the copy is top down like every PIXI render texture
    fbSys.bind(this.rt.framebuffer, viewport);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, H, W, 0, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    fbSys.bind(null, viewport);
    const m = canvas.stage.worldTransform;
    this.skipped = "";
    return { rt: this.rt, view: { a: m.a, d: m.d, tx: m.tx, ty: m.ty, res: renderer.resolution, W, H, at: performance.now() } };
  }

  destroy() {
    try {
      this.node.parent?.removeChild(this.node);
      this.node.destroy();
      this.rt?.destroy(true);
    } catch (e) { console.warn("moinens-map-edge-glow | seen capture destroy", e); }
    this.rt = null;
    this.shot = null;
  }
}
