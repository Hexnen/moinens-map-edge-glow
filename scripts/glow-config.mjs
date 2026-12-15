// The GM's glow settings window (module settings > "Edge glow settings"): the preset, and under "More" every glow option
// (editing one switches the preset to Custom) plus the flat modes' toning. Every change shows at once on this client (a
// preview, nothing written); Save writes the world settings, closing without Save puts the saved look back.
import { MODULE_ID, PRESETS, FALLOFFS, SIDES, GLOW_RANGES, TONE_RANGES, PRESET_VALUES, cleanGlow, cleanTone, glowOf, glowWrites } from "./core.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const L = (k) => game.i18n.localize(k);

export class GlowConfig extends HandlebarsApplicationMixin(ApplicationV2) {
  /** set by main.mjs: (values | null) => void, the live preview on this client */
  static preview = null;

  static DEFAULT_OPTIONS = {
    id: "mmeg-glow-config",
    tag: "form",
    classes: ["mmeg-glow-config"],
    window: { title: "MMEG.Settings.Menu.Name", icon: "fa-solid fa-sliders", contentClasses: ["standard-form"] },
    position: { width: 520, height: "auto" },
    form: { handler: GlowConfig.#onSubmit, closeOnSubmit: true, submitOnChange: false }
  };

  static PARTS = {
    form: { template: `modules/${MODULE_ID}/templates/glow-config.hbs`, scrollable: [""] },
    footer: { template: "templates/generic/form-footer.hbs" }
  };

  /** the values the window shows (the saved ones on first render) */
  #values = null;
  /** the saved values as the window first showed them (glow: the sliders): Save writes only what differs from these */
  #shown = null;
  /** "More" stays open across the re-render a preset change makes */
  #more = null;

  #saved() {
    const g = (k) => game.settings.get(MODULE_ID, k);
    return { preset: g("preset"), glow: cleanGlow(g("glow")), tone: cleanTone(g("tone")) };
  }

  async _prepareContext(options) {
    const ctx = await super._prepareContext(options);
    const v = (this.#values ??= this.#saved());
    if (!this.#shown) this.#shown = { preset: v.preset, glow: glowOf(v.preset, v.glow), tone: { ...v.tone } };
    const glow = glowOf(v.preset, v.glow);
    const opt = (list, prefix, sel) => list.map((value) => ({ value, label: L(`MMEG.${prefix}.${value}`), selected: value === sel }));
    return Object.assign(ctx, {
      presets: opt(PRESETS, "Preset", v.preset),
      more: this.#more ?? v.preset === "custom",
      ranges: Object.entries(GLOW_RANGES).map(([key, [min, max, step]]) => ({ key, min, max, step, value: glow[key], label: L(`MMEG.Glow.${key}`), hint: L(`MMEG.Glow.${key}Hint`) })),
      falloffs: opt(FALLOFFS, "Falloff", glow.falloff),
      sides: opt(SIDES, "Sides", glow.sides),
      tones: Object.entries(TONE_RANGES).map(([key, [min, max, step]]) => ({ key, min, max, step, value: v.tone[key], label: L(`MMEG.Tone.${key}`) })),
      buttons: [{ type: "submit", icon: "fa-solid fa-floppy-disk", label: "SETTINGS.Save" }]
    });
  }

  /** the form's values: {preset, glow, tone} */
  #read() {
    const fd = new foundry.applications.ux.FormDataExtended(this.element).object;
    const o = foundry.utils.expandObject(fd);
    return { preset: PRESETS.includes(o.preset) ? o.preset : "natural", glow: cleanGlow(o.glow), tone: cleanTone(o.tone) };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const form = this.element;
    form.querySelector("details.mmeg-more")?.addEventListener("toggle", (ev) => { this.#more = ev.target.open; });
    let queued = 0;
    const push = () => {
      if (queued) return;
      queued = requestAnimationFrame(() => { queued = 0; try { GlowConfig.preview?.(this.#values); } catch (e) { console.warn(`${MODULE_ID} | preview`, e); } });
    };
    form.addEventListener("change", (ev) => {
      const name = ev.target?.name ?? "";
      const v = this.#read();
      if (name === "preset") {
        // a preset fills the sliders with its values (custom keeps the current ones)
        if (v.preset !== "custom") v.glow = { ...PRESET_VALUES[v.preset] };
        this.#values = v;
        push();
        this.render();
        return;
      }
      if (name.startsWith("glow.") && v.preset !== "custom") {
        v.preset = "custom";
        const sel = form.querySelector('select[name="preset"]');
        if (sel) sel.value = "custom";
      }
      this.#values = v;
      push();
    });
  }

  _onClose(options) {
    super._onClose(options);
    try { GlowConfig.preview?.(null); } catch (e) { console.warn(`${MODULE_ID} | preview`, e); }
  }

  static async #onSubmit(event, form, formData) {
    const o = foundry.utils.expandObject(formData.object);
    const preset = PRESETS.includes(o.preset) ? o.preset : "natural";
    const writes = glowWrites(this.#shown ?? this.#saved(), { preset, glow: o.glow, tone: o.tone });
    for (const key of ["glow", "tone", "preset"]) if (key in writes) await game.settings.set(MODULE_ID, key, writes[key]);
  }
}
