# Moinen's Map Edge Glow

A Foundry VTT v14 module. The flat grey around a scene's map takes the map's own colour.

- **Main colour**, **Second colour**, **Average colour**: one colour picked from the map and toned down for a background
  (a desert map gets a dark sand brown, not bright sand). Foundry clears the board with it. No extra drawing, so these
  modes cost nothing per frame (except for players above the fog, below: one flat layer outside the map).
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
| Show above the fog for players | world | on | Players on token-vision scenes see the colour or glow outside the map over the unexplored fog (see below) |
| Live | world | On changes | Off (read once) / On changes / Continuous (video maps) |
| Smoothing (ms) | world | 400 | How long a live change of the colours takes |
| Glow and colour settings | world (GM window) | | Every glow option (depth, reach, blur, falloff, strength, saturation, lightness min / max, sides) and the toning of the flat colours, previewed live |
| Show the map's colour | client | on | Off: this device shows Foundry's own colour |
| Quality | client | High | Low: the flat average colour instead of the glow (no glow mesh) |
| Continuous reads per second | client | 6 | 2 to 10: how often the continuous mode reads a playing video map |

**Per scene:** the scene configuration has an *Edge glow* tab: mode and preset ("as in the module settings" by default), a
fixed colour with an eyedropper (click it, then click the map: its colour there, toned like the flat colours; Esc cancels),
and swatches of the map's colours (click one to fix it) with a strip of the glow's edge colours. Changes preview live and
are kept on Save.

## How it works

- The visible level's background picture is read once per change on the GPU: box-filtered down to at most 256 px and
  read back (no canvas tainting, works with pictures from any host). Black or white border bars are cut off first.
- Flat modes set the colour in Foundry's `configureCanvasEnvironment` hook. Lighting and darkness work on it as on the
  default grey.
- The edge glow bakes a small 512 x 3 edge texture (the map's perimeter; rows are blur levels) and draws one mesh around
  the map, only as wide as the glow reaches. The mesh sits under the map in the primary group, so lighting, darkness, fog
  of war and weather treat it like the background. It is a sibling of the map, so filters on the map (e.g. a parallax
  filter) do not wrap it.
- **Scenes with little or no padding:** Foundry draws the board only inside the scene and its padding; past that it just
  clears the screen. The view still goes there when zoomed out or panned to an edge (Foundry lets it go 40 % of a screen
  past the scene). A second, plain mesh under everything continues the colour and the glow there, so there is no hard edge
  where the padding ends, and on a scene with no padding at all the glow shows wherever the view reaches past the map. It
  follows the scene's darkness, and players with fog of war see it only where they would see the padding (see below).
  Cost: about 0.02 ms of GPU a frame zoomed out (0.05 ms at 2x pixel density), nothing when the view stays on the map.

### Players and fog of war

On scenes with token vision Foundry covers everything outside the map with unexplored fog for players. With *Show above
the fog for players* on (the default), each player's client draws the colour or the glow a second time **over the fog,
outside the map only**:

- It sits right over the fog and under the interface: the grid, drawings, templates, token borders and names stay on top.
  Weather and the map's own filters stay under it (they are part of the map). It is darkened by the scene's darkness itself.
- The map keeps its fog: nothing inside the map's rectangle changes.
- When one of the player's **own** tokens stands outside the map (in the padding), that token sees the padding around it,
  so for that player the layer fades out and the colour is drawn under the fog again, as Foundry draws it. It fades back
  in when the token returns to the map.
- The GM always sees it under the fog (the GM's view is never changed).
- Anything standing in the padding is covered for players whose tokens are all inside the map, even if one of them could
  see that far past the edge. Turn the setting off if your scenes use the padding for play.

### Live

- **On changes** (default): the map is read again **as shown**: its background, the tiles over it (hidden tiles never
  count: they are the GM's) and Moinen's Maps damage, when tiles are created, changed or deleted, when the damage changes
  (`moinenMapsDestruction`, `moinenMapsDepthLink` hooks; once more when its entry has played), or when the level or its
  picture changes (Foundry redraws the board). Bursts are coalesced: at most two reads a second. With nothing over the map
  the map picture's own read is used and nothing extra is done.
- **Continuous**: also every 1/6 s (2 to 10 per second, per device) while a video map or a video tile plays. Only the
  edge glow follows continuously (a flat colour flickering with a video is no background); a low-quality device reads on
  changes only.
- Every live change fades over *Smoothing*. One read costs a small draw on the GPU (at most 1024 px), a read back of 256
  px and the analysis on the CPU; per frame nothing runs except while a change fades (one value a frame).
- Darkness changes need no read: layer A is darkened by Foundry's lighting, layer B multiplies by the scene's ambient.

## API

`game.modules.get("moinens-map-edge-glow").api`:

- `colorsOf(scene?)` → `Promise<{primary, secondary, average, edge}>`: the toned colours (`{hex, lab}`) of a scene's map
- `rebake()`: read the board's map again and redraw
- `setMode(mode)`: GM, the world's mode
- `decision(scene?)`: what this client shows on a scene (mode, glow options, live, layer rules)

## Development

`node dev/run-tests.mjs` runs the unit tests (plain node). The colour code in `scripts/shared/color/` is a byte-identical
copy of a shared library; do not edit it in place.

## License

MIT
