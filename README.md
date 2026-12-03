# Moinen's Map Edge Glow

A Foundry VTT v14 module. The flat grey around a scene's map takes the map's own colour.

- **Main colour**, **Second colour**, **Average colour**: one colour picked from the map and toned down for a background
  (a desert map gets a dark sand brown, not bright sand). Foundry clears the board with it. No extra drawing, so these
  modes cost nothing per frame.
- **Edge glow**: the colours along the map's edges spill out into the padding and fade into the average colour. Near the
  map you see a trace of its edge, further out soft patches of colour. The glow is pinned to the scene and measured in
  grid squares, so it looks the same at every zoom. Presets: **Natural** (default), **Vivid**, **Subtle**. Every option
  is also available under *More*.

Everything runs on each client. Nothing is uploaded or written to the server, and every client computes the same colours.
The GM can still fix a colour per scene by hand.

## Install

Manifest URL:

```
https://github.com/Hexnen/moinens-map-edge-glow/releases/latest/download/module.json
```

## Settings

| Setting | Scope | Default | |
|---|---|---|---|
| Mode | world | Edge glow | Off / Main colour / Second colour / Average colour / Edge glow |
| Glow preset | world | Natural | Natural / Vivid / Subtle / Custom |
| Transition (ms) | world | 600 | Colour change between scenes and after a setting change (instant with reduced motion) |
| Glow and colour settings | world (GM window) | | Every glow option (depth, reach, blur, falloff, strength, saturation, lightness min / max, sides) and the toning of the flat colours, previewed live |
| Show the map's colour | client | on | Off: this device shows Foundry's own colour |
| Quality | client | High | Low: the flat average colour instead of the glow (no glow mesh) |

**Per scene:** the scene configuration has an *Edge glow* tab: mode and preset ("as in the module settings" by default), a
fixed colour, and swatches of the map's colours (click one to fix it) with a strip of the glow's edge colours. Changes
preview live and are kept on Save.

## How it works

- The visible level's background picture is read once per change on the GPU: box-filtered down to at most 256 px and
  read back (no canvas tainting, works with pictures from any host). Black or white border bars are cut off first.
- Flat modes set the colour in Foundry's `configureCanvasEnvironment` hook. Lighting and darkness work on it as on the
  default grey.
- The edge glow bakes a small 512 x 3 edge texture (the map's perimeter; rows are blur levels) and draws one mesh around
  the map, only as wide as the glow reaches, inside the scene's padding. The mesh sits under the map in the primary group,
  so lighting, darkness, fog of war and weather treat it like the background. It is a sibling of the map, so filters on
  the map (e.g. a parallax filter) do not wrap it.

**Players and fog of war:** on scenes with token vision Foundry covers the padding with unexplored fog, so players do not
see the colour there yet. Showing it above the fog for players is planned.

## API

`game.modules.get("moinens-map-edge-glow").api`:

- `colorsOf(scene?)` → `Promise<{primary, secondary, average, edge}>`: the toned colours (`{hex, lab}`) of a scene's map
- `rebake()`: read the board's map again and redraw
- `setMode(mode)`: GM, the world's mode
- `decision(scene?)`: what this client shows on a scene

## Development

`node dev/run-tests.mjs` runs the unit tests (plain node). The colour code in `scripts/shared/color/` is a byte-identical
copy of a shared library; do not edit it in place.

## License

MIT
