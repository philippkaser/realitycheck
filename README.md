# Reality Check

A photorealistic walking simulator that runs in the browser. You walk through a pine wood to a lake, carrying a lucid
dreamer's list of five ways to tell whether you are awake.

Bun, Vite, React, React Three Fiber, three.js.

![The start of the trail, looking into the sun](docs/trail.jpg)
![A chair at the end of the pier](docs/pier.jpg)

Both are unedited frames from the game at the High preset.

## Run it

```sh
bun install
bun run dev      # http://localhost:5173
bun run build    # type-check and bundle to dist/
```

It needs WebGL 2 and wants a real GPU. Picture quality is under Esc. The first run picks a preset from the graphics
driver's name; resolution, then model detail, drop by themselves if frames get slow. The scans make it a 55 MB download.

| Input | Action |
| --- | --- |
| W A S D / arrows / left stick / left thumb | walk |
| Shift / right trigger | hurry |
| Mouse / right stick / right thumb | look (drag, if the browser refuses to capture the mouse) |
| Right button, F / left trigger | look closer |
| E, click / A / tap | touch |
| Tab | your list |
| Esc | pause and settings |

## How the picture is made

- **Everything that grows or lies on the ground is a scan.** Trees, saplings, ferns, grass, bilberry, moss, rocks, stumps, logs,
  roots and fallen branches are Poly Haven models, cut down offline to two to four levels of detail each
  (`scripts/build-models.py`). Needles on the saplings are real geometry up close.
- **Light** comes from one photographed HDR sky. It is rotated and warped so its real sun lines up with the directional light,
  and the same sky provides the ambient light and reflections (`src/world/Sky.tsx`). Every model also carries a baked measure
  of how much open sky each of its vertices sees.
- **Ground** blends four scanned materials by height, path distance, moss, slope and shoreline. Around the walker it is a dense
  mesh displaced by the scans' own height maps, so litter and pebbles have real relief and cast small shadows
  (`src/world/Terrain.tsx`).
- **Levels of detail** cross-fade through a dither that the temporal filter dissolves, so nothing pops. Trees end as cards baked
  from eight sides at start-up (`src/world/Flock.ts`, `src/world/impostor.ts`).
- **Anti-aliasing** is temporal: each frame is jittered and blended with the last ones, which also turns stochastic
  cut-outs into soft edges on needles and grass (`src/render/TaaPass.ts`).
- **Air** is a half-resolution pass that marches each view ray through height fog and asks the sun's shadow map whether light
  reaches each step. That draws the shafts between the trees. The same pass computes ambient occlusion (`src/render/AirPass.ts`).
- **Lake and mirror** render true planar reflections in HDR, with fog applied from the reflection's own depth
  (`src/render/PlanarReflector.ts`).
- **Film** is AgX tone mapping, a light grade, bloom, lens fall-off and grain (`src/render/FilmEffect.ts`).
- **Sound** is synthesised with Web Audio, with no samples. Footsteps depend on the surface and land when the camera dips
  (`src/audio/audio.ts`).

## Where to change things

| To change | Edit |
| --- | --- |
| Trail, lake, story locations, tree placement | `src/world/layout.ts` |
| Tree species | `src/world/species.ts` |
| Rocks, ferns, grass and saplings | `src/world/Things.tsx` |
| Narration and the list | `src/story/script.ts` |
| Quality presets | `src/render/quality.ts` |

Two URL parameters help when working on the look: `?at=x,z,yaw,pitch` starts anywhere in the world, and `?quality=ultra`
forces a preset. Add `&fixed` to turn off dynamic resolution.

`public/assets` is checked in. To rebuild it: `scripts/fetch-assets.py`, then `scripts/build-textures.py` and
`scripts/build-models.py` (Python, with `bpy` for the models; each header lists what to install).

Everything photographed or scanned is CC0. Sources and licences are in [public/CREDITS.md](public/CREDITS.md), which ships with the build next to the licences of the bundled libraries.
