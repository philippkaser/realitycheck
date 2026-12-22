import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { depthFor, LAYER, patch, type PatchOptions } from '../render/shared'
import { quality } from '../state'
import type { World } from './assets'
import { Flock, reflections, towardsSun, type Beyond, type Breed, type Item } from './Flock'
import { bakeImpostors, VIEWS } from './impostor'
import { FADE, makeScans, type Part } from './scans'
import { SPECIES, type TreeLod } from './species'

const impostorPatch = (rows: number): PatchOptions => ({
  key: 'impostor', cutout: 'coverage', foliage: true,
  vPars: /* glsl */ `attribute float aRow, aFade, aTint; attribute vec2 aSize; varying vec4 vTree; varying vec3 vRight; varying vec3 vFront;`,
  vNormal: '',
  vBody: /* glsl */ `
    { vec3 o_ = instanceMatrix[3].xyz; float sc = length(instanceMatrix[1].xyz);
      float yaw = atan(-instanceMatrix[0].z, instanceMatrix[0].x);
      #ifdef SUNWARD
        vec2 to = normalize(uSunDir.xz);
      #else
        vec2 to = normalize(uEye.xz - o_.xz + 1e-4);
      #endif
      vFront = vec3(to.x, 0.0, to.y); vRight = vec3(to.y, 0.0, -to.x);
      float a = (atan(to.x, to.y) - yaw) / 6.2831853 * ${VIEWS.toFixed(1)};
      float view = mod(floor(a + 0.5 + (aTint - 0.5) * 0.5), ${VIEWS.toFixed(1)});
      vec2 uv_ = (vec2(view, aRow) + vec2(uv.x, uv.y)) / vec2(${VIEWS.toFixed(1)}, ${rows.toFixed(1)});
      vMapUv = uv_;
      vec3 w_ = vRight * position.x * aSize.x * sc + vec3(0.0, position.y * aSize.y * sc, 0.0);
      w_ += vec3(uWind.x, 0.0, uWind.z) * position.y * position.y * 0.16 * sin(uTime * 0.9 + o_.x * 0.13 + o_.z * 0.11);
      mat3 m_ = mat3(instanceMatrix);
      transformed = (transpose(m_) * w_) / (sc * sc);
      vTree = vec4(1.0, aFade, aTint, 0.0);
      vShade = 1.0 - smoothstep(0.2, 0.7, position.y); }`,
  fPars: 'uniform sampler2D uAtlasN; varying vec4 vTree; varying vec3 vRight; varying vec3 vFront; vec4 gA;',
  fReplace: [
    ['#include <clipping_planes_fragment>', FADE],
    ['#include <map_fragment>', /* glsl */ `
      { vec4 t = texture2D(map, vMapUv); gA = texture2D(uAtlasN, vMapUv);
        diffuseColor = vec4(t.rgb * t.rgb, t.a);
        diffuseColor.rgb *= mix(vec3(mix(0.82, 1.12, vTree.z)), mix(vec3(0.80, 0.86, 0.80), vec3(1.08, 1.02, 0.86), vTree.z), gA.a); }`],
    ['#include <normal_fragment_maps>', /* glsl */ `
      { vec2 q = gA.xy * 2.0 - 1.0; vec3 w_ = vRight * q.x + vec3(0.0, q.y, 0.0) + vFront * sqrt(max(0.02, 1.0 - dot(q, q)));
        normal = normalize((viewMatrix * vec4(w_, 0.0)).xyz); }`],
  ],
  ao: 'gA.b',
  through: 'gThrough = diffuseColor.rgb * vec3(1.15, 1.2, 0.8) * 0.55 * gA.a * (0.3 + 0.7 * gA.b);',
})

const attr = (cap: number, size = 1) => {
  const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size)
  a.setUsage(THREE.DynamicDrawUsage)
  return a
}

export function Forest({ world }: { world: World }) {
  const { gl } = useThree()
  const q = quality()

  const forest = useMemo(() => {
    const scans = makeScans(world)
    const up = new THREE.Vector3(0, 1, 0)
    const trees: Item[] = world.layout.trees.map((t) => ({ ...t, s: t.scale, q: new THREE.Quaternion().setFromAxisAngle(up, t.yaw) }))

    const breeds = SPECIES.map((s, k): Breed => {
      const { lods, height } = world.trees[k]
      const parts = (l: TreeLod, near: boolean): Part[] => {
        const out = [scans.part(l.wood, scans.solid(s.bark, { sway: 'tree' }))]
        if (l.trunk && s.trunk) out.push(scans.part(l.trunk, scans.solid(s.trunk, { sway: 'tree', barkFrom: s.bark })))
        if (l.leaf && s.twig) out.push(scans.part(l.leaf, scans.leaf(s.twig, { cut: s.needles && near ? 0 : 2048, mask: true, through: s.pack === 'pine' ? 0.8 : 0.9 })))
        return out
      }
      return {
        lods: lods.map((l, i) => parts(l, i === 0)),
        until: s.needles ? [5.5, 20, 46] : s.pack === 'pine' ? [9, 22, 62] : [11, 26, 66],
        shadow: { parts: parts(lods[2], false), to: 36 },
        radius: height / 2,
      }
    })

    // Beyond the last model: photographs of the same trees, taken from eight sides.
    const imp = bakeImpostors(gl, world)
    const ip = { ...impostorPatch(imp.rows), uniforms: { uAtlasN: { value: imp.normal } } }
    const cards = (sunward: boolean) => {
      const cap = trees.length
      const g = new THREE.PlaneGeometry(1, 1)
      g.translate(0, 0.5, 0)
      const a = { row: attr(cap), fade: attr(cap), tint: attr(cap), size: attr(cap, 2) }
      g.setAttribute('aRow', a.row)
      g.setAttribute('aFade', a.fade)
      g.setAttribute('aTint', a.tint)
      g.setAttribute('aSize', a.size)
      const mat = patch(new THREE.MeshStandardMaterial({ map: imp.color, side: THREE.DoubleSide, roughness: 0.8, alphaTest: 0.45 }), ip)
      const m = new THREE.InstancedMesh(g, mat, cap)
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      m.frustumCulled = false
      if (sunward) {
        const dp = depthFor({ ...ip, key: 'impostor-sun' }, imp.color)
        dp.defines = { ...dp.defines, SUNWARD: 1 }
        m.customDepthMaterial = dp
        m.castShadow = true
        m.layers.set(LAYER.SHADOW_ONLY)
      } else m.receiveShadow = true
      let n = 0
      const M = new THREE.Matrix4()
      const p = new THREE.Vector3()
      const s = new THREE.Vector3()
      const all = [m.instanceMatrix, a.row, a.fade, a.tint, a.size]
      const beyond: Beyond = {
        begin: () => void (n = 0),
        put: (i, fade) => {
          const t = trees[i]
          M.compose(p.set(t.x, t.y, t.z), t.q, s.setScalar(t.s)).toArray(m.instanceMatrix.array, n * 16)
          a.row.array[n] = t.kind
          a.fade.array[n] = fade
          a.tint.array[n] = t.tint
          a.size.array[n * 2] = imp.size[t.kind].w
          a.size.array[n * 2 + 1] = imp.size[t.kind].h
          n++
        },
        end: () => {
          m.count = n
          m.visible = n > 0
          for (const b of all) {
            b.clearUpdateRanges()
            b.addUpdateRange(0, n * b.itemSize)
            b.needsUpdate = true
          }
        },
      }
      return { m, beyond }
    }
    const far = cards(false)
    const sun = cards(true)
    const flock = new Flock(trees, breeds, q.lod, far.beyond)
    flock.group.add(far.m, sun.m)

    const update = (camera: THREE.Camera, dt: number) => {
      flock.update(camera, dt, reflections(camera.position))
      const e = camera.position
      sun.beyond.begin()
      trees.forEach((t, i) => {
        const d = Math.hypot(t.x - e.x, t.z - e.z)
        // Cards only need to exist where their shadow can still land inside the shadow map.
        if (d >= 36 && d < 150 && towardsSun(t.x - e.x, t.z - e.z) > -85) sun.beyond.put(i, 1)
      })
      sun.beyond.end()
    }
    return { group: flock.group, update, dispose: () => { imp.color.dispose(); imp.normal.dispose() } }
  }, [world, gl, q])

  useEffect(() => forest.dispose, [forest])
  useFrame(({ camera }, dt) => {
    camera.updateMatrixWorld()
    forest.update(camera, Math.min(dt, 0.1))
  }, -3)

  return <primitive object={forest.group} />
}
