import type { Pack } from './models'
import type { TexName } from './assets'
import type * as THREE from 'three'

/** One scanned conifer. `trunk` is a scan of the real butt log and its roots; higher up, tiling bark takes over. */
export type Species = {
  pack: 'fir' | 'pine' | 'young'
  id: string
  trunk?: TexName
  bark: TexName
  twig?: TexName
  /** the nearest version has modelled needles instead of cut-out twigs */
  needles?: boolean
}
const big = (pack: 'fir' | 'pine') => (['a', 'b', 'c'] as const).map((id): Species => ({ pack, id, trunk: `trunk_${id}_c`, bark: `${pack}_bark_c`, twig: `${pack}_twig_c` }))

export const SPECIES: Species[] = [
  ...big('fir'), ...big('pine'),
  ...['ma', 'mb', 'mc'].map((id): Species => ({ pack: 'young', id, bark: 'fir_bark_c', twig: 'fir_twig_c', needles: true })),
  // a dead fir: the same scans with the green left off
  { pack: 'fir', id: 'b', trunk: 'trunk_b_c', bark: 'fir_bark_c' },
  { pack: 'fir', id: 'c', trunk: 'trunk_c_c', bark: 'fir_bark_c' },
]
/** Index ranges into SPECIES. */
export const KIND = { fir: [0, 1, 2], pine: [3, 4, 5], young: [6, 7, 8], snag: [9, 10] } as const

export type TreeLod = { trunk?: THREE.BufferGeometry; wood: THREE.BufferGeometry; leaf?: THREE.BufferGeometry }
export type TreeMesh = { lods: TreeLod[]; height: number; spread: number }

export function assemble(packs: Record<string, Pack>): TreeMesh[] {
  return SPECIES.map((s) => {
    const lods = [0, 1, 2].map((l): TreeLod => {
      const p = packs[s.pack]
      return { trunk: s.trunk && p[`${s.id}${l}_trunk`], wood: p[`${s.id}${l}_wood`], leaf: s.twig && p[`${s.id}${l}_leaf`] }
    })
    const parts = Object.values(lods[0]).filter(Boolean) as THREE.BufferGeometry[]
    const height = Math.max(...parts.map((g) => g.boundingBox!.max.y))
    const spread = Math.max(...parts.flatMap((g) => [g.boundingBox!.max.x, -g.boundingBox!.min.x, g.boundingBox!.max.z, -g.boundingBox!.min.z]))
    return { lods, height, spread }
  })
}
