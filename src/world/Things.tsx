import { useFrame } from '@react-three/fiber'
import { useMemo } from 'react'
import { LAYER } from '../render/shared'
import { quality } from '../state'
import type { TexName, World } from './assets'
import { Flock, reflections, type Breed } from './Flock'
import type { Pack } from './models'
import { makeScans, type Part } from './scans'

/** Everything with a fixed place on the forest floor: rocks, logs, stumps, bared roots, fallen branches, ferns, seedlings. */
export function Things({ world }: { world: World }) {
  const q = quality()
  const flocks = useMemo(() => {
    const scans = makeScans(world)
    const { stone, wood, small, floor } = world.packs
    const solid = (pack: Pack, name: string, tex: TexName, lods: number[], until: number[], shadow: number, damp = true): Breed => {
      const m = scans.solid(tex, { damp })
      const parts = lods.map((l) => [scans.part(pack[`${name}${l}`], m)])
      const box = pack[`${name}${lods[0]}`].boundingBox!
      return { lods: parts, until, radius: Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) / 2, shadow: shadow ? { parts: parts[Math.min(1, parts.length - 1)], to: shadow } : undefined }
    }
    const heavy: Record<string, Breed> = {}
    for (let i = 1; i <= 13; i++) {
      const set = i < 7 ? 1 : 2
      heavy[`s${set}_${i}`] = solid(stone, `s${set}_${i}_`, `rocks${set}_c`, [0, 1, 2], [9, 30, 130], 44)
    }
    for (const n of ['stump1', 'stump2', 'log1', 'log2'] as const) heavy[n] = solid(wood, `${n}_`, `${n}_c`, [0, 1, 2], [8, 26, 110], 44)
    heavy.roots_a = solid(wood, 'roots_a_', 'roots_a_c', [0, 1], [8, 50], 0, false)
    heavy.roots_b = solid(wood, 'roots_b_', 'roots_b_c', [0, 1], [8, 50], 0, false)

    const light: Record<string, Breed> = {}
    for (const v of 'abc') light[`branch_${v}`] = solid(wood, `branch_${v}_`, 'branches_c', [0, 1], [6, 32], 12, false)
    for (const v of 'abcd') {
      const m = scans.leaf('fern_c', { cut: 1024, sway: 'plant', through: 0.95, tint: 'mix(vec3(0.78, 0.86, 0.66), vec3(1.0, 0.92, 0.62), vTree.z * vTree.z)', bump: 0.6 })
      const parts = [0, 1].map((l) => [scans.part(floor[`fern_${v}${l}`], m)])
      light[`fern_${v}`] = { lods: parts, until: [8, 42], shadow: { parts: parts[1], to: 16 }, radius: 0.6 }
    }
    const blades = scans.leaf('grass_c', { cut: 1024, sway: 'plant', through: 0.9, tint: 'mix(vec3(0.80, 0.84, 0.72), vec3(1.25, 1.05, 0.78), vTree.z)', bump: 0.5 })
    for (const v of ['mid_a', 'mid_b', 'mid_c', 'tall_b', 'tall_c', 'large_b', 'large_c'])
      light[`grass_${v}`] = { lods: [0, 1, 2].map((l) => [scans.part(floor[`grass_${v}${l}`], blades)]), until: [4.5, 13, v[0] === 'l' ? 70 : 42], radius: 0.4 }
    const berry = scans.leaf('herb_c', { cut: 1024, sway: 'plant', through: 0.8, tint: 'mix(vec3(0.42, 0.55, 0.30), vec3(0.62, 0.66, 0.36), vTree.z)', bump: 0.6 })
    for (const v of 'abd') light[`herb_${v}`] = { lods: [0, 1, 2].map((l) => [scans.part(floor[`herb_${v}${l}`], berry)]), until: [3.5, 9, 38], radius: 0.3 }
    for (const kind of ['fir', 'pine'] as const) {
      const needles = scans.leaf(`${kind}_twig_c`, { cut: 0, sway: 'plant', mask: true, through: 0.9 })
      const stem = scans.solid(`${kind}_bark_c`, { sway: 'plant' })
      for (const v of 'abc') {
        const parts = [0, 1, 2].map((l): Part[] => [scans.part(small[`${kind}_${v}${l}_leaf`], needles), scans.part(small[`${kind}_${v}${l}_wood`], stem)])
        light[`small_${kind}_${v}`] = { lods: parts, until: [3.2, 11, 46], shadow: { parts: parts[2], to: 18 }, radius: 0.65 }
      }
    }

    const flock = (breeds: Record<string, Breed>, layer: number, share: number) => {
      const names = Object.keys(breeds)
      const items = world.layout.things.filter((t) => t.kind in breeds && (share >= 1 || (t.tint * 97.3) % 1 < share)).map((t) => ({ ...t, kind: names.indexOf(t.kind) }))
      return new Flock(items, names.map((n) => breeds[n]), q.lod, undefined, layer)
    }
    return [flock(heavy, LAYER.MAIN, 1), flock(light, LAYER.DETAIL, Math.max(0.5, q.scatter))]
  }, [world, q])

  useFrame(({ camera }, dt) => {
    const seen = reflections(camera.position)
    for (const f of flocks) f.update(camera, Math.min(dt, 0.1), seen)
  }, -3)
  return flocks.map((f, i) => <primitive key={i} object={f.group} />)
}
