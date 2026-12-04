// moinen-color: the shared colour library of Moinen's Foundry v14 modules (colour spaces, a picture's telling colours, means and
// edge bands, toning). Pure ES modules: no Foundry, no DOM; runs in node, a page and a worker. Vendored byte-identical into each
// module's scripts/shared/color/ by dev-shared/moinen-color/sync.mjs; never edit a copy.
//
//   import { suggestHex, sampleAt, toOklab, deltaE } from "./shared/color/index.mjs";
//   space.mjs   srgbToLinear, linearToSrgb, lin255, toOklab, linearToOklab, fromOklab, oklabToLinear, inGamut, toOklch, fromOklch, deltaE,
//               wrapHue, rgbToHsl, hslToRgb, hex, hexToRgb, parseHex, luminance, contrast
//   palette.mjs SAMPLE, SUGGEST, suggest, suggestHex
//   stats.mjs   sampleAt, mean, meanLab, edgeBand, borderTrim, edgeStrips
//   tone.mjs    TONE, tone, fitChroma, mixOklab
//   pixels-gpu.mjs READ, readSize, readTaps, readTexture, readTextureAsync, unpremultiply, forgetTexture, disposeReader (the GPU reader: PIXI 7, the
//               only file that touches browser / Foundry globals, and only when called)
export { VERSION } from "./version.mjs";
export { STAMP } from "./stamp.mjs";
export * from "./space.mjs";
export * from "./palette.mjs";
export * from "./stats.mjs";
export * from "./tone.mjs";
export * from "./pixels-gpu.mjs";
