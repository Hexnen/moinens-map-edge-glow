# Moinen's Map Edge Glow

[![Foundry VTT v14](https://img.shields.io/badge/Foundry_VTT-v14-f06a2f)](https://foundryvtt.com)
[![Latest release](https://img.shields.io/github/v/release/Hexnen/moinens-map-edge-glow?label=release)](https://github.com/Hexnen/moinens-map-edge-glow/releases/latest)

The flat grey around a scene's map takes the map's own colour. Pick one colour from the map, or let the colours along the
map's edges spill out into the padding and fade away, like the backlight behind a TV. Everything runs on each client:
nothing is uploaded or written to the server.

![The same scene zoomed out: Foundry's grey padding, and the edge glow](docs/images/edge-glow.webp)
<sub>Left: Foundry's own background. Right: the edge glow (preset Natural) on the same map and view.</sub>

## Features

| | |
|---|---|
| **Flat colours** | Main colour, second colour or average colour of the map, toned down for a background; no cost per frame |
| **Edge glow** | The edge colours spill into the padding and fade into the average colour; pinned to the scene, the same at every zoom |
| **What is seen** | By default the glow reads the edge as it is lit: darkness, a flickering torch, tiles, tokens and weather |
| **Fog of war** | A player's glow shows only what that player sees or has explored; nothing under the fog shows through |
| **Per scene and level** | A mode, a preset or a fixed colour (with an eyedropper) per scene, and per level of a v14 scene |
| **Presets** | Natural, Vivid and Subtle, or every option by hand, previewed live |

## Settings

The scene configuration has an **Edge glow** tab: mode and preset ("As in the module settings" by default), a **Fixed
colour** with an eyedropper (click it, then click the map), and swatches of the map's colours with a strip of the glow's
edge colours; click a swatch to fix that colour. Each level's configuration has the same fields, and a level's choice
wins while that level is shown.

**Configure Settings → Moinen's Map Edge Glow → Glow and colour settings** (GM) opens every option of the glow (depth,
reach in squares, blur, strength, saturation, lightness range, falloff, sides) and how the flat colours are toned.
Changing an option switches the preset to **Custom**.

![The Edge glow tab of the scene configuration and the Edge glow settings window](docs/images/settings.webp)
<sub>Left: one scene's mode, preset and fixed colour, with the colours found in its map. Right: the world's glow options; both preview live.</sub>

Other settings: **Mode**, **Glow preset**, **Glow source** (what is seen, or the map picture), **Live** (how often the map
is read again), **Transition** and **Show above the fog for players** (world); **Show the map's colour**, **Quality** and
**Reads per second** (per device, for weaker computers).

## Installation

In Foundry: **Add-on Modules → Install Module**, paste this manifest URL and click **Install**:

```
https://github.com/Hexnen/moinens-map-edge-glow/releases/latest/download/module.json
```

Then enable **Moinen's Map Edge Glow** in your world.

**Requirements**

- Foundry VTT **v14**.
- A scene with a background picture (the colours come from it). Video maps work too, with **Live: Continuous**.

## Getting started

1. Enable the module. Every scene with a map picture gets the edge glow (preset Natural) at once.
2. Zoom out or pan to the map's edge to see it.
3. To change the look for the whole world, open **Glow and colour settings**; for one scene, use its **Edge glow** tab.

## For module developers

`game.modules.get("moinens-map-edge-glow").api` gives the toned colours of a scene's map (`colorsOf`), redraws the glow
(`rebake`) and tells what a client shows on a scene (`decision`). How the glow reads the screen, handles fog and lighting,
and what it costs: [docs/REFERENCE.md](docs/REFERENCE.md).

## Credits

Made by Hexnen. Licence: [MIT](LICENSE). Bugs and ideas: [issues](https://github.com/Hexnen/moinens-map-edge-glow/issues).
