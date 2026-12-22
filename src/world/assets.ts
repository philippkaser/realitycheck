import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { SPECIES } from '../gen/species'
import { buildTree, type TreeMesh } from '../gen/tree'
import { makeNoiseTexture, U } from '../render/shared'
import { Layout, RES } from './layout'

const COLOR = [
  'litter_c', 'maple_c', 'needles_c', 'moss_c', 'rock_c', 'oakbark_c', 'planks_c', 'birchbark_c', 'pinebark_c',
  'leaf_aspen', 'leaf_pine', 'leaf_oak', 'leaf_ash', 'leaf_fallen', 'fern', 'sky',
] as const
const DATA = ['litter_n', 'maple_n', 'needles_n', 'moss_n', 'rock_n', 'oakbark_n', 'planks_n', 'birchbark_n', 'pinebark_n'] as const
export type TexName = (typeof COLOR)[number] | (typeof DATA)[number] | 'sky_gain'

export type World = {
  layout: Layout
  tex: Record<TexName, THREE.Texture>
  trees: [TreeMesh, TreeMesh][]
  rocks: [THREE.BufferGeometry, THREE.BufferGeometry]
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
  const total = COLOR.length + DATA.length + 3
  let done = 0
  const step = () => onProgress((++done / total) * 0.6, 'Developing photographs')

  const loader = new THREE.TextureLoader()
  const tex = {} as World['tex']
  const load = async (name: TexName, srgb: boolean, ext = 'webp') => {
    const t = await loader.loadAsync(url(`${name}.${ext}`))
    if (srgb) t.colorSpace = THREE.SRGBColorSpace
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.name = name
    tex[name] = t
    step()
  }
  const gltf = new GLTFLoader()
  const rock = async (f: string) => {
    const scene = (await gltf.loadAsync(url(f))).scene
    let geo!: THREE.BufferGeometry
    scene.updateMatrixWorld(true)
    scene.traverse((o) => {
      if (o instanceof THREE.Mesh) geo = (o.geometry as THREE.BufferGeometry).clone().applyMatrix4(o.matrixWorld)
    })
    // The scan is a hand-sized stone lying in a tilted pose: centre it and normalise to a 1 m radius.
    geo.computeBoundingBox()
    const c = geo.boundingBox!.getCenter(new THREE.Vector3())
    const s = geo.boundingBox!.getSize(new THREE.Vector3())
    geo.translate(-c.x, -c.y, -c.z)
    geo.scale(2 / Math.max(s.x, s.y, s.z), 2 / Math.max(s.x, s.y, s.z), 2 / Math.max(s.x, s.y, s.z))
    geo.computeVertexNormals()
    step()
    return geo
  }

  const [r0, r1] = await Promise.all([
    rock('rock0.glb'), rock('rock1.glb'),
    ...COLOR.map((n) => load(n, true)), ...DATA.map((n) => load(n, false)), load('sky_gain', false, 'png'),
  ] as [Promise<THREE.BufferGeometry>, Promise<THREE.BufferGeometry>, ...Promise<void>[]])
  for (const n of ['sky', 'sky_gain'] as const) {
    tex[n].minFilter = THREE.LinearFilter
    tex[n].generateMipmaps = false
    tex[n].wrapT = THREE.ClampToEdgeWrapping
  }

  const layout = new Layout()
  let k = 0
  for (const _ of layout.build()) {
    onProgress(0.6 + Math.min(++k / 11, 1) * 0.2, 'Raising the ground')
    await nextFrame()
  }

  const trees: World['trees'] = []
  for (const [i, s] of SPECIES.entries()) {
    trees.push([buildTree(s.spec, s.seed, 0), buildTree(s.spec, s.seed, 1)])
    onProgress(0.8 + (i / SPECIES.length) * 0.2, 'Growing trees')
    await nextFrame()
  }

  U.uHeight.value = dataTexture(layout.height, true)
  U.uSplat.value = dataTexture(layout.splat, false)
  U.uGroundN.value = dataTexture(layout.normal, false)
  U.uNoise.value = makeNoiseTexture()
  onProgress(1, 'Ready')
  return { layout, tex, trees, rocks: [r0, r1] }
}
