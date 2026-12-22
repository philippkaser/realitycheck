# Reality Check

A photorealistic walking simulator that runs in the browser. You walk through an autumn forest to a lake, carrying a lucid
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
driver's name, and resolution drops by itself if frames get slow.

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

- **Light** comes from one photographed HDR sky. It is rotated and warped so its real sun lines up with the directional light,
  and the same sky provides the ambient light and reflections (`src/world/Sky.tsx`).
- **Air** is a half-resolution pass that marches each view ray through height fog and asks the sun's shadow map whether light
  reaches each step. That draws the shafts between the trees. The same pass computes ambient occlusion (`src/render/AirPass.ts`).
- **Ground** blends five scanned materials by path distance, moss, slope and shoreline. The leaf litter is a real forest floor,
  un-projected from an 8K panorama (`scripts/build-assets.py`, `src/world/Terrain.tsx`).
- **Trees** are grown procedurally from photographed bark and twigs, then drawn at three levels of detail. The furthest is a
  card baked from eight sides at start-up, and cards facing the sun stand in for distant trees in the shadow map
  (`src/gen/tree.ts`, `src/world/Forest.tsx`).
- **Undergrowth** (grass, reeds, ferns, fallen leaves, twigs, pebbles) is instanced on tiles that wrap around the player in the
  vertex shader, so the CPU only decides which tiles are on screen (`src/world/Undergrowth.tsx`).
- **Lake and mirror** render true planar reflections in HDR, with fog applied from the reflection's own depth
  (`src/render/PlanarReflector.ts`).
- **Film** is AgX tone mapping, a light grade, bloom, lens fall-off and grain (`src/render/FilmEffect.ts`).
- **Sound** is synthesised with Web Audio, with no samples. Footsteps depend on the surface and land when the camera dips
  (`src/audio/audio.ts`).

## Where to change things

| To change | Edit |
| --- | --- |
| Trail, lake, story locations, tree placement | `src/world/layout.ts` |
| Tree species | `src/gen/species.ts` |
| Narration and the list | `src/story/script.ts` |
| Quality presets | `src/render/quality.ts` |

Two URL parameters help when working on the look: `?at=x,z,yaw,pitch` starts anywhere in the world, and `?quality=ultra`
forces a preset. Add `&fixed` to turn off dynamic resolution.

`public/assets` is checked in. To rebuild it, see the header of `scripts/build-assets.py`.

Asset sources and licences are in [public/CREDITS.md](public/CREDITS.md), which ships with the build next to the licences of the bundled libraries.
