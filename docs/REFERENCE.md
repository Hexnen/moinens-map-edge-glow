# Moinen's Map Edge Glow

A Foundry VTT v14 module. The flat grey around a scene's map takes the map's own colour.

- **Main colour**, **Second colour**, **Average colour**: one colour picked from the map and toned down for a background
  (a desert map gets a dark sand brown, not bright sand). Foundry clears the board with it. No extra drawing, so these
  modes cost nothing per frame (except for players above the fog, below: one flat layer outside the map).
- **Edge glow**: the colours along the map's edges spill out into the padding and fade into the average colour. Near the
  map you see a trace of its edge, further out soft patches of colour. The glow is pinned to the scene and measured in
  grid squares, so it looks the same at every zoom. Presets: **Natural** (default), **Vivid**, **Subtle**. Every option
  is also available under *More*. By default the glow takes **what is seen** at the edge, lit: darkness, lights and their
  colour and animation (a flickering torch, fire, a moving lamp), tiles, tokens, drawings and weather, like a TV backlight
  (below).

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
| Glow source | world | What is seen | What is seen (lit) / The map picture (unlit, darkened with the scene). For players on token-vision scenes both show only what the player sees or remembers (below) |
| Live | world | On changes | The map picture as the source: Off (read once) / On changes / Continuous (video maps) |
| Smoothing (ms) | world | 400 | How long a live change of the colours takes (a flicker, a moving light, a new tile) |
| Glow and colour settings | world (GM window) | | Every glow option (depth, reach, blur, falloff, strength, saturation, lightness min / max, sides) and the toning of the flat colours, previewed live |
| Show the map's colour | client | on | Off: this device shows Foundry's own colour |
| Quality | client | High | Low: the flat average colour instead of the glow (no glow mesh) |
| Reads per second | client | 6 | 2 to 10: how often this device reads what is seen (or, with the map picture, a playing video map) |

**Per scene:** the scene configuration has an *Edge glow* tab: mode and preset ("as in the module settings" by default), a
fixed colour with an eyedropper (click it, then click the map: its colour there, toned like the flat colours; Esc cancels),
and swatches of the map's colours (click one to fix it) with a strip of the glow's edge colours. Changes preview live and
are kept on Save.

**Per level:** each level's configuration (Foundry v14 keeps a map picture per level) has the same fields in an *Edge glow*
section, "as in the scene" by default. A field a level sets wins over the scene's while that level is the one shown (a fixed
colour picked for one level's map does not have to fit another's).

## How it works

- The visible level's background picture is read once per change on the GPU: box-filtered down to at most 256 px and
  read back (no canvas tainting, works with pictures from any host). Black or white border bars are cut off first.
- Flat modes set the colour in Foundry's `configureCanvasEnvironment` hook. Lighting and darkness work on it as on the
  default grey (only the edge glow keeps Foundry's lighting on the map).
- The edge glow bakes a small 512 x 3 edge texture (the map's perimeter; rows are blur levels) and draws one mesh around
  the map over the whole padding (past the glow's reach it shows the background colour, so the glow has no outer edge;
  linear and exponential falloffs end flat). The mesh sits under the map in the primary group, so fog of war treats it
  like the background. It is a sibling of the map, so filters on the map (e.g. a parallax
  filter) do not wrap it.
- **Scenes with little or no padding:** Foundry draws the board only inside the scene and its padding; past that it just
  clears the screen. The view still goes there when zoomed out or panned to an edge (Foundry lets it go 40 % of a screen
  past the scene). A second, plain mesh under everything continues the colour and the glow there, so there is no hard edge
  where the padding ends, and on a scene with no padding at all the glow shows wherever the view reaches past the map. It
  follows the scene's darkness, and players with fog of war see it only where they would see the padding (see below).
  Cost: about 0.02 ms of GPU a frame zoomed out (0.05 ms at 2x pixel density), nothing when the view stays on the map.

### What is seen (the default glow source)

- Once every 1/6 s (*Reads per second*), in the middle of a frame, right after the fog and before the interface, the frame
  is copied at half size on the GPU (one framebuffer blit). The copy holds the map as this client sees it: its picture,
  tiles, tokens, drawings and weather, lit by Foundry (darkness, light colour, coloration, animation) and covered by this
  client's fog. The grid, token borders, names, rulers and controls are drawn after it, so they never colour the glow.
- The copy is box-filtered down to 256 px and read back **asynchronously** (behind a fence, a frame or two later: no
  stall on the main thread); the edge bands are cut from it on the CPU (about 2 ms a read). A player's vision over the
  edge (512 point tests, 1 to 3 ms) is tested again only after Foundry refreshed the vision (a token moved, a door, a
  light), not on every read. Changes fade over
  *Smoothing*, so a flickering torch makes the glow breathe instead of flash.
- **Colours are averaged as they look** (OKLab, a perceptual colour space), not as light: each edge segment, the blur along
  the edge and the background. The background takes the **typical** edge, the middle fifth of the segments by lightness,
  so a dark night map with a few lamps at its edges gets a dark background while each lamp still tints its own part of
  the glow (measured: the linear mean gave a 48 grey-green where the edge looked about 31; now about 31).
- **Vision and fog (players):** a player's glow is a backlight of what that player sees, fog included. Each edge segment is
  tested against the player's vision (`canvas.visibility.testVisibility`). In vision it takes the edge as seen, in full
  colour. Out of vision it takes Foundry's fog over that edge, as the copy shows it: a remembered (explored) edge looks
  like Foundry's explored fog for this scene (its explored colour and dimming), a never explored edge reveals nothing and
  is as dark as the unexplored fog (no terrain colours, also on the first frame). A segment that leaves the player's
  vision fades from its last seen colour into that fog over 3 s (a smoothstep: done at 3 s). The lightness floor of the
  toning (*lightness min*, and the background's) applies only to the part of the edge in vision, so a black fog stays
  black: an all-fog edge gives a background as dark as the fog. A light behind a wall, or a lamp carried by a token the
  player cannot see, never colours that player's glow.
- **The GM** sees every edge as the GM's view shows it; an edge not seen (off screen, or outside the vision of tokens the
  GM looks through) keeps its last seen colour and fades over 3 s into the map picture's own colours under the scene's
  darkness.
- Only the part of the map's edge on screen is read; the edges off screen keep their last colours. For a player an edge
  off screen in vision fades to the map picture's colours like the GM's, one out of vision keeps the fog read there last
  (or, never read, Foundry's fog estimated from the exploration: the unexplored colour, or the explored dimming of the map).
- **The padding is the glow's alone**, like the wall behind a TV with a backlight: while the edge glow runs, Foundry's
  lighting stays on the map. Its light circles, colours, darkness sources, the scene's darkness and vision effects are
  drawn only over the map's own pixels (each of Foundry's effect layers gets the screen rectangle of the map, snapped to
  the pixels the map covers, as its filter area), so a torch or a lamp at the edge no longer spills a disc into the
  padding: the glow shows it, through the edge it lights. The glow's night darkness comes from the edge as seen. With the
  glow off (or the module disabled) everything is as Foundry draws it again.
- **Tokens and tiles in the padding** stay visible. They are lit by the glow itself (a small pass over the padding only):
  as bright as the glow there looks against the background's daylight colour, never darker than an unlit spot of the
  map, fully lit under global light. A token's own light or a light placed in the padding lights nothing there. For a
  player whose token stands in the padding, the fog and vision work as usual (only what the token sees is shown).
- The glow in the padding (layer A, under the map in the primary group) still passes the primary group's ambience
  filter and that pass; it undoes both, so the padding, the glow past the padding (layer C) and the glow over the fog
  (layer B) show the same colour at every darkness: no band where they meet.
- Foundry outlines the canvas rectangle (scene + padding) with a dark line; while the glow runs that line is not drawn
  (the glow would show it as a dark band). The map's own outline stays. It comes back with the glow off.
- Measured cost (1600 x 900, RTX 3070 Ti, ANGLE D3D11): the copy 0.013 ms GPU (0.034 ms at 2x pixel density) on a read
  frame only, the reduction about 0.1 ms GPU, 1.7 ms CPU after the read, nothing on other frames; layer A 0.07 ms
  (0.16 ms at 2x), the padding's light 0.01 ms, layer C 0.016 ms (0.05 ms at 2x) a frame. Keeping Foundry's lighting on
  the map saves about 0.02 to 0.03 ms of GPU a frame zoomed out (its filters skip the padding).
- *The map picture* as the source: the map picture and its tiles, unlit, multiplied by the scene's darkness. For the GM
  that is all. For a **player on a token-vision scene** it goes through the same per-segment vision and fog as *What is
  seen*, without a copy of the screen: a segment in the player's vision takes the map picture there (under the scene's
  darkness), one out of vision Foundry's fog (remembered: the explored fog's look, never explored: the unexplored fog),
  fading over the same 3 s when it leaves the vision; the background colour is that edge's typical colour, so the sea under
  the fog no longer tints the padding. It is baked again only when something changed (the vision, the exploration, the
  darkness, the map, an option) or while a segment fades; 0 ms otherwise.

### Players and fog of war

On scenes with token vision Foundry covers everything outside the map with unexplored fog for players. With *Show above
the fog for players* on (the default), each player's client draws the colour or the glow a second time **over the fog,
outside the map only**:

- It sits right over the fog and under the interface: the grid, drawings, templates, token borders and names stay on top.
  Weather and the map's own filters stay under it (they are part of the map). It is darkened by the scene's darkness itself.
- The map keeps its fog: nothing inside the map's rectangle changes.
- When one of the player's **own** tokens stands outside the map (in the padding), that token sees the padding around it,
  so for that player the layer fades out (300 ms) and the colour is drawn under the fog again, as Foundry draws it. It
  fades back in when the token returns to the map. Where the token is **drawn** counts: the switch comes on the frame the
  moving token's centre crosses the map's edge, and is checked again after every move (with several own tokens, one
  outside is enough).
- The GM always sees it under the fog (the GM's view is never changed).
- **Nothing under the fog shows through it**, whatever the mode or source: the glow follows the player's vision and fog
  (above), and a flat colour (main, second or average) is picked from the part of the map **this player has explored**
  (Foundry's exploration tested on a 48 x 48 grid over the map; the unexplored cells' pixels are left out of the palette
  and the mean). With nothing explored yet the player gets Foundry's own fog round the map; as the player explores, the
  colour comes in with the transition and follows what is explored (on Foundry's "explored" event, at most every 0.5 s;
  about 1 ms each). Why not keep the whole map's colour: a flat colour has no place in it, but a sea map's blue or a
  desert's sand still tells a player what lies under the fog before anyone has been there. A colour the GM fixed for the
  scene is the GM's choice and shows as it is. (A scene whose fog exploration is off never has anything explored: its
  players keep Foundry's fog round the map in the flat modes.)
- A **fog overlay picture** (the scene's or level's fog texture) is part of the unexplored fog's look: where an edge is
  never read from the screen, the estimate takes the overlay over the edge (times the scene's background colour, as
  Foundry's fog shader does; its mean colour when Foundry tiles it over the scene) instead of the plain unexplored colour.
  The overlay is read once (async, cached).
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
- Darkness changes need no read: every layer multiplies the map picture's colours by the scene's ambient. (With *What is
  seen* the reads follow the darkness themselves.)

## API

`game.modules.get("moinens-map-edge-glow").api`:

- `colorsOf(scene?, {level?})` → `Promise<{primary, secondary, average, edge}>`: the toned colours (`{hex, lab}`) of a scene's
  map (the level shown on the board, else the one the scene opens on, or `level`)
- `rebake()`: read the board's map again and redraw
- `setMode(mode)`: GM, the world's mode
- `decision(scene?, level?)`: what this client shows on a scene seen on a level (mode, glow options, live, layer rules)

## Development

`node dev/run-tests.mjs` runs the unit tests (plain node). The colour code in `scripts/shared/color/` is a byte-identical
copy of a shared library; do not edit it in place.

## License

MIT
