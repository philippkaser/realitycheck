import * as THREE from 'three'
import { makeNoiseTexture, U } from '../render/shared'
import { quality } from '../state'
import { Layout, RES } from './layout'
import { loadPack, type Pack } from './models'
import { assemble, type TreeMesh } from './species'

/** scanned surfaces: `<name>_c` colour (and cut-out), `<name>_n` normal.xy plus one more channel */
const SCANS = [
  'litter', 'mossy', 'trail', 'shore', 'trunk_a', 'trunk_b', 'trunk_c', 'fir_bark', 'pine_bark', 'fir_twig', 'pine_twig', 'fern', 'grass', 'herb', 'strand',
  'rocks1', 'rocks2', 'stump1', 'stump2', 'log1', 'log2', 'roots_a', 'roots_b', 'branches', 'planks', 'siding', 'stonewall', 'chair', 'gilt',
] as const
const PACKS = ['fir', 'pine', 'young', 'small', 'floor', 'stone', 'wood', 'props'] as const
type Scan = (typeof SCANS)[number]
export type TexName = `${Scan}_c` | `${Scan}_n` | 'sky' | 'sky_gain'

export type World = {
  layout: Layout
  tex: Record<TexName, THREE.Texture>
  packs: Record<(typeof PACKS)[number], Pack>
  trees: TreeMesh[]
}

const url = (f: string) => `${import.meta.env.BASE_URL}assets/${f}`
const nextFrame = () => new Promise<void>((r) => setTimeout(r))

function dataTexture(data: Uint8Array | Float32Array, float: boolean) {
  const t = new THREE.DataTexture(data, RES, RES, float ? THREE.RedFormat : THREE.RGBAFormat, float ? THREE.FloatType : THREE.UnsignedByteType)
  if (!float) t.magFilter = t.minFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}

export async function loadWorld(onProgress: (p: number, label: string) => void): Promise<World> {
  const q = quality()
  const total = SCANS.length * 2 + PACKS.length * 3 + 2
  let done = 0
  const step = (n = 1) => onProgress(((done += n) / total) * 0.8, 'Developing photographs')

  const loader = new THREE.TextureLoader()
  const tex = {} as World['tex']
  const load = async (name: TexName, srgb: boolean, ext = 'webp') => {
    let t: THREE.Texture = await loader.loadAsync(url(`${name}.${ext}`))
    const im = t.image as HTMLImageElement
    if (q.halve && im.width >= 2048 && !name.includes('twig')) {
      // small cards: a quarter of the memory, drawn once through a canvas
      const c = document.createElement('canvas')
      c.width = im.width / 2
      c.height = im.height / 2
      c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height)
      t = new THREE.CanvasTexture(c)
    }
    if (srgb) t.colorSpace = THREE.SRGBColorSpace
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.anisotropy = q.anisotropy
    t.name = name
    tex[name] = t
    step()
  }
  const packs = {} as World['packs']
  await Promise.all([
    ...SCANS.flatMap((n) => [load(`${n}_c`, true), load(`${n}_n`, false)]), load('sky', true), load('sky_gain', false, 'png'),
    ...PACKS.map(async (n) => {
      packs[n] = await loadPack(url(`${n}.bin`))
      step(3)
    }),
  ])
  for (const n of ['sky', 'sky_gain'] as const) {
    tex[n].minFilter = THREE.LinearFilter
    tex[n].generateMipmaps = false
    tex[n].wrapT = THREE.ClampToEdgeWrapping
  }

  const trees = assemble(packs)
  const layout = new Layout()
  let k = 0
  for (const _ of layout.build()) {
    onProgress(0.8 + Math.min(++k / 12, 1) * 0.2, 'Raising the ground')
    await nextFrame()
  }

  U.uHeight.value = dataTexture(layout.height, true)
  U.uSplat.value = dataTexture(layout.splat, false)
  U.uGroundN.value = dataTexture(layout.normal, false)
  U.uNoise.value = makeNoiseTexture()
  onProgress(1, 'Ready')
  return { layout, tex, packs, trees }
}
