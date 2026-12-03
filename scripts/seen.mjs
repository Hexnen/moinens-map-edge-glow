// The seen source: a copy of the board's picture AS THIS CLIENT SEES IT, taken in the middle of the frame, right after the
// visibility group (the fog) and before the interface (grid, token borders and names, drawing frames, controls). So it holds the
// map with its tiles, tokens, drawings and weather (the primary group), lit by Foundry's lighting (darkness, lights and their
// animation, coloration) and covered by this client's fog: what a player does not see is not in it.
//
// One capture node in the rendered group (render() does nothing unless armed: zero cost on other frames). Armed, it copies the
// frame at half size into a RenderTexture (one framebuffer blit: a 2:1 linear blit is an exact 2 x 2 box filter, no shader,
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
   * The blit (as Foundry's FramebufferSnapshot does it, at half size) of what the frame drew so far: the canvas itself, or the
   * render texture the board is drawn into (Foundry's SMAA filter round the stage). The view records how scene px map to it.
   */
  #copy(renderer) {
    const fbSys = renderer.framebuffer, fb = fbSys.current, gl = renderer.gl;
    if (typeof gl.blitFramebuffer !== "function") { this.skipped = "no WebGL2"; return null; }
    if (fb && fb.multisample > 0) { this.skipped = "multisampled target"; return null; }
    const rts = renderer.renderTexture, vf = rts.viewportFrame, sf = rts.sourceFrame;
    const W = Math.round(vf.width), H = Math.round(vf.height);
    if (!(W > 0 && H > 0 && sf.width > 0 && sf.height > 0)) { this.skipped = "empty viewport"; return null; }
    const w = Math.max(1, Math.ceil(W / 2)), h = Math.max(1, Math.ceil(H / 2));
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
      this.rt?.destroy(true);
      this.rt = PIXI.RenderTexture.create({ width: w, height: h, resolution: 1, scaleMode: PIXI.SCALE_MODES.LINEAR });
    }
    renderer.batch.flush();
    const viewport = fbSys.viewport, x0 = Math.round(vf.x);
    fbSys.bind(this.rt.framebuffer, viewport);
    if (fb) {
      // a render texture is stored top down like ours
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb.glFramebuffers[fbSys.CONTEXT_UID].framebuffer);
      const y0 = Math.round(vf.y);
      gl.blitFramebuffer(x0, y0, x0 + W, y0 + H, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    } else {
      // the canvas is stored bottom up: read flipped
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      const top = renderer.view.height - Math.round(vf.y);
      gl.blitFramebuffer(x0, top, x0 + W, top - H, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    }
    fbSys.bind(fb, viewport);
    // scene px -> the copied target's device px: (stage transform - sourceFrame origin) x (device / CSS)
    const m = canvas.stage.worldTransform;
    this.skipped = "";
    return { rt: this.rt, view: { a: m.a, d: m.d, tx: m.tx - sf.x, ty: m.ty - sf.y, res: W / sf.width, W, H, at: performance.now() } };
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
