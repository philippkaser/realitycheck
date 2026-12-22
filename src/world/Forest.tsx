import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { SPECIES } from '../gen/species'
import { depthFor, LAYER, patch, SUN_DIR, type PatchOptions } from '../render/shared'
import { quality } from '../state'
import type { World } from './assets'
import { bakeImpostors, VIEWS } from './impostor'

const WIND = /* glsl */ `
  { mat3 m_ = mat3(instanceMatrix); float s2 = dot(m_[0], m_[0]);
    vec3 o_ = instanceMatrix[3].xyz;
    float ph = o_.x * 0.13 + o_.z * 0.11;
    float g_ = 0.55 + 0.45 * sin(uTime * 0.31 + ph * 0.4) + uGust;
    float flex = aTree.x * aTree.x;
    vec3 sway = vec3(uWind.x, 0.0, uWind.z) * flex * (0.10 + 0.13 * sin(uTime * 0.9 + ph)) * g_;
    sway += vec3(sin(uTime * 1.7 + aTree.y), sin(uTime * 2.1 + aTree.y * 1.7) * 0.6, cos(uTime * 1.5 + aTree.y)) * aTree.x * 0.045 * g_;
    sway += vec3(sin(uTime * 5.3 + aTree.y * 5.0 + position.x * 3.0), cos(uTime * 6.1 + aTree.y * 3.0 + position.z * 3.0), sin(uTime * 4.7 + position.y * 2.0)) * aTree.w * 0.022 * g_;
    transformed += (transpose(m_) * sway) / s2; }
  vTree = vec4(aTree.z, aFade, aTint, 0.0);
  vShade = 1.0 - smoothstep(3.0, 15.0, position.y);
`
const TREE_PARS = 'attribute vec4 aTree; attribute float aFade, aTint; varying vec4 vTree;'
/** Dithered cross-fade: aFade > 0 keeps that fraction of pixels, < 0 keeps the complementary set. */
const FADE = /* glsl */ `
  { float d_ = ign(gl_FragCoord.xy); if (vTree.y >= 0.0 ? d_ > vTree.y : d_ <= -vTree.y) discard; }
`

/** Boughs dissolve as the walker pushes through them instead of being sliced open by the near plane. */
const BRUSH = /* glsl */ `
  { float e_ = distance(vW, uEye); if (e_ < 0.95 && ign(gl_FragCoord.xy + 17.0) > smoothstep(0.35, 0.95, e_)) discard; }
`

const barkPatch: PatchOptions = {
  key: 'bark', packed: true, vPars: TREE_PARS, vBody: WIND, ao: 'vTree.x', fPars: 'varying vec4 vTree;',
  fReplace: [
    ['#include <clipping_planes_fragment>', FADE],
    ['#include <map_fragment>', /* glsl */ `
      diffuseColor.rgb *= texture2D(map, vMapUv).rgb;
      { // moss creeps up the shaded side and pools at the roots
        float low = 1.0 - smoothstep(0.1, 2.6, vW.y - groundLow(vW.xz));
        float m = low * smoothstep(0.35, 0.75, texture2D(uNoise, vW.xy * 0.55 + vW.z * 0.31).r + low * 0.28 - 0.12);
        diffuseColor.rgb = mix(diffuseColor.rgb * mix(0.75, 1.1, vTree.z), vec3(0.085, 0.105, 0.028) * (0.5 + texture2D(uNoise, vW.xy * 3.1 + vW.z * 2.3).g), m * 0.8);
      }`],
  ],
}
barkPatch.fPars += '\nfloat groundLow(vec2 p) { return texelFetch(uHeight, ivec2(clamp((p - W0) / 0.625 - 0.5, vec2(0.0), vec2(1023.0))), 0).r; }'

const leafPatch = (key: string, thin: number): PatchOptions => ({
  key, foliage: true, cutout: 1024, vPars: TREE_PARS, vBody: WIND, ao: 'vTree.x * mix(1.0, 0.8, vTree.x)',
  fPars: 'varying vec4 vTree;',
  fReplace: [
    ['#include <clipping_planes_fragment>', FADE + BRUSH],
    ['#include <map_fragment>', /* glsl */ `
      diffuseColor *= texture2D(map, vMapUv, -0.6);
      diffuseColor.rgb *= mix(vec3(0.82, 0.90, 0.80), vec3(1.12, 1.0, 0.86), vTree.z);`],
  ],
  through: `gThrough = pow(diffuseColor.rgb, vec3(0.85)) * ${thin.toFixed(2)} * (0.35 + 0.65 * vTree.x);`,
})

const impostorPatch = (rows: number): PatchOptions => ({
  key: 'impostor', cutout: 192, foliage: true,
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
        diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.82, 0.90, 0.80), vec3(1.12, 1.0, 0.86), vTree.z), gA.a); }`],
    ['#include <normal_fragment_maps>', /* glsl */ `
      { vec2 q = gA.xy * 2.0 - 1.0; vec3 w_ = vRight * q.x + vec3(0.0, q.y, 0.0) + vFront * sqrt(max(0.02, 1.0 - dot(q, q)));
        normal = normalize((viewMatrix * vec4(w_, 0.0)).xyz); }`],
  ],
  ao: 'gA.b',
  through: 'gThrough = pow(diffuseColor.rgb, vec3(0.85)) * 0.8 * gA.a * (0.35 + 0.65 * gA.b);',
})

type Batch = { meshes: THREE.InstancedMesh[]; fade: THREE.InstancedBufferAttribute; tint: THREE.InstancedBufferAttribute; cap: number; n: number; near: number }

export function Forest({ world }: { world: World }) {
  const { gl } = useThree()
  const q = quality()

  const forest = useMemo(() => {
    const group = new THREE.Group()
    const { trees } = world.layout
    const a2c = q.msaa > 0
    const defines = a2c ? { A2C: 1 } : undefined
    const aniso = (t: THREE.Texture) => ((t.anisotropy = q.anisotropy), t)

    const mats = SPECIES.map(({ spec }) => {
      const bark = patch(
        new THREE.MeshStandardMaterial({ map: aniso(world.tex[`${spec.bark}_c`]), normalMap: aniso(world.tex[`${spec.bark}_n`]), normalScale: new THREE.Vector2(1.5, 1.5) }),
        barkPatch,
      )
      if (!spec.leaf) return { bark, barkDepth: depthFor(barkPatch, null), leaf: null, leafDepth: null }
      const lp = leafPatch('leaf', spec.leaf === 'leaf_pine' ? 0.55 : 1.15)
      lp.key += spec.leaf === 'leaf_pine' ? '-pine' : ''
      const map = aniso(world.tex[spec.leaf])
      const leaf = patch(new THREE.MeshStandardMaterial({ map, side: THREE.DoubleSide, roughness: spec.leaf === 'leaf_pine' ? 0.62 : 0.55, alphaTest: 0.45, alphaToCoverage: a2c }), { ...lp, defines })
      return { bark, barkDepth: depthFor(barkPatch, null), leaf, leafDepth: depthFor(lp, map) }
    })

    const attr = (cap: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1)
      a.setUsage(THREE.DynamicDrawUsage)
      return a
    }
    const perKind = SPECIES.map((_, k) => trees.filter((t) => t.kind === k).length)

    const batches: Batch[][] = [0, 1].map((lod) =>
      SPECIES.map((_, k) => {
        const cap = Math.min(perKind[k], lod ? 420 : 90)
        const b: Batch = { meshes: [], fade: attr(cap), tint: attr(cap), cap, n: 0, near: 0 }
        const src = world.trees[k][lod]
        const add = (geo: THREE.BufferGeometry | null, mat: THREE.Material | null, depth: THREE.Material | null) => {
          if (!geo || !mat || !depth) return
          const g = geo.clone()
          g.setAttribute('aFade', b.fade)
          g.setAttribute('aTint', b.tint)
          const m = new THREE.InstancedMesh(g, mat, cap)
          m.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
          m.frustumCulled = false
          m.castShadow = m.receiveShadow = true
          m.customDepthMaterial = depth
          // Only the nearest trees cast true geometry into the shadow map; the rest use sun-facing cards.
          m.onBeforeShadow = () => void (m.count = b.near)
          m.onAfterShadow = () => void (m.count = b.n)
          b.meshes.push(m)
          group.add(m)
        }
        add(src.bark, mats[k].bark, mats[k].barkDepth)
        add(src.leaves, mats[k].leaf, mats[k].leafDepth)
        return b
      }),
    )

    const imp = bakeImpostors(gl, world)
    const ip = { ...impostorPatch(imp.rows), uniforms: { uAtlasN: { value: imp.normal } }, defines }
    const quad = () => {
      const g = new THREE.PlaneGeometry(1, 1)
      g.translate(0, 0.5, 0)
      return g
    }
    const cards = (sunward: boolean) => {
      const cap = trees.length
      const g = quad()
      const rows = attr(cap)
      const fade = attr(cap)
      const tint = attr(cap)
      const size = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2)
      size.setUsage(THREE.DynamicDrawUsage)
      g.setAttribute('aRow', rows)
      g.setAttribute('aFade', fade)
      g.setAttribute('aTint', tint)
      g.setAttribute('aSize', size)
      const mat = patch(new THREE.MeshStandardMaterial({ map: imp.color, side: THREE.DoubleSide, roughness: 0.8, alphaTest: 0.45, alphaToCoverage: a2c && !sunward }), { ...ip, key: 'impostor' })
      const m = new THREE.InstancedMesh(g, mat, cap)
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      m.frustumCulled = false
      if (sunward) {
        const dp = depthFor({ ...ip, key: 'impostor-sun', vBody: `${ip.vBody}` }, imp.color)
        dp.defines = { ...dp.defines, SUNWARD: 1 }
        m.customDepthMaterial = dp
        m.castShadow = true
        m.layers.set(LAYER.SHADOW_ONLY)
      } else m.receiveShadow = true
      group.add(m)
      return { m, rows, fade, tint, size, n: 0 }
    }
    const far = cards(false)
    const sun = cards(true)

    const M = new THREE.Matrix4()
    const quat = new THREE.Quaternion()
    const up = new THREE.Vector3(0, 1, 0)
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()
    const matrices = new Float32Array(trees.length * 16)
    trees.forEach((t, i) => {
      M.compose(pos.set(t.x, t.y, t.z), quat.setFromAxisAngle(up, t.yaw), scl.setScalar(t.scale)).toArray(matrices, i * 16)
    })

    const put = (b: Batch, i: number, fade: number) => {
      if (b.n >= b.cap) return
      for (const m of b.meshes) for (let k = 0; k < 16; k++) m.instanceMatrix.array[b.n * 16 + k] = matrices[i * 16 + k]
      b.fade.array[b.n] = fade
      b.tint.array[b.n] = trees[i].tint
      b.n++
    }
    const putCard = (c: typeof far, i: number, fade: number) => {
      const t = trees[i]
      for (let k = 0; k < 16; k++) c.m.instanceMatrix.array[c.n * 16 + k] = matrices[i * 16 + k]
      c.rows.array[c.n] = t.kind
      c.fade.array[c.n] = fade
      c.tint.array[c.n] = t.tint
      c.size.array[c.n * 2] = imp.size[t.kind].w
      c.size.array[c.n * 2 + 1] = imp.size[t.kind].h
      c.n++
    }
    const flush = (a: THREE.InstancedBufferAttribute, n: number) => {
      a.clearUpdateRanges()
      a.addUpdateRange(0, n * a.itemSize)
      a.needsUpdate = true
    }

    /** current level of detail per tree, the one it is fading from, and how far along the fade is */
    const level = new Int8Array(trees.length).fill(-1)
    const from = new Int8Array(trees.length)
    const mix = new Float32Array(trees.length).fill(1)
    const order: { i: number; d: number }[] = trees.map((_, i) => ({ i, d: 0 }))
    const frustum = new THREE.Frustum()
    const last = new THREE.Vector3(1e6, 0, 0)
    const sphere = new THREE.Sphere()

    /** Sort every tree into full geometry, reduced geometry, or photographic card. */
    const update = (camera: THREE.Camera, lodScale: number, dt: number) => {
      frustum.setFromProjectionMatrix(M.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
      const e = camera.position
      const jumped = last.distanceToSquared(e) > 25
      last.copy(e)
      const D0 = 21 * lodScale
      const D1 = 62 * lodScale
      const NEAR = 34 * Math.min(lodScale, 1.2)
      const near: typeof order = []
      const rest: typeof order = []
      far.n = sun.n = 0
      for (const b of batches.flat()) b.n = b.near = 0
      for (const o of order) {
        const t = trees[o.i]
        o.d = Math.hypot(t.x - e.x, t.z - e.z)
        // Hysteresis plus a short timed dissolve: never a pop, and never a permanent dither pattern.
        const l = level[o.i]
        const want = o.d < D0 - (l === 0 ? -1.5 : 0) ? 0 : o.d < D1 - (l === 2 ? 4 : 0) ? 1 : 2
        if (want !== l && (l < 0 || mix[o.i] >= 1)) {
          from[o.i] = l
          level[o.i] = want
          mix[o.i] = l < 0 || jumped ? 1 : 0
        }
        ;(o.d < NEAR ? near : rest).push(o)
      }
      near.sort((a, b) => a.d - b.d)
      const file = (o: (typeof order)[number], casts: boolean) => {
        const t = trees[o.i]
        const draw = (l: number, fade: number) => (l === 2 ? putCard(far, o.i, fade) : put(batches[l][t.kind], o.i, fade))
        if (mix[o.i] < 1) {
          mix[o.i] = Math.min(1, mix[o.i] + dt / 0.45)
          if (mix[o.i] < 1) {
            draw(level[o.i], mix[o.i])
            draw(from[o.i], -mix[o.i])
          } else draw(level[o.i], 1)
        } else draw(level[o.i], 1)
        if (casts) for (const l of batches) l[t.kind].near = l[t.kind].n
      }
      for (const o of near) file(o, true)
      for (const o of rest) {
        const t = trees[o.i]
        // Cards only need to exist where their shadow can still land inside the shadow map.
        const along = (t.x - e.x) * SUN_DIR.x + (t.z - e.z) * SUN_DIR.z
        if (o.d < 150 && along > -85) putCard(sun, o.i, 1)
        sphere.center.set(t.x, t.y + 9 * t.scale, t.z)
        sphere.radius = 13 * t.scale
        if (frustum.intersectsSphere(sphere)) file(o, false)
      }
      for (const b of batches.flat()) {
        for (const m of b.meshes) {
          m.count = b.n
          m.visible = b.n > 0
          flush(m.instanceMatrix, b.n)
        }
        flush(b.fade, b.n)
        flush(b.tint, b.n)
      }
      for (const c of [far, sun]) {
        c.m.count = c.n
        c.m.visible = c.n > 0
        for (const a of [c.m.instanceMatrix, c.rows, c.fade, c.tint, c.size]) flush(a, c.n)
      }
    }
    return { group, update, far, dispose: () => { imp.color.dispose(); imp.normal.dispose() } }
  }, [world, gl, q])

  useEffect(() => forest.dispose, [forest])
  useFrame(({ camera }, dt) => {
    camera.updateMatrixWorld()
    forest.update(camera, q.lod, Math.min(dt, 0.1))
  }, -3)

  return <primitive object={forest.group} />
}
