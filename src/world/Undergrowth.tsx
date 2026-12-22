import { useFrame } from '@react-three/fiber'
import { useMemo } from 'react'
import * as THREE from 'three'
import { rng } from '../gen/random'
import { depthFor, LAYER, patch, U, type PatchOptions } from '../render/shared'
import { quality } from '../state'
import type { World } from './assets'

/**
 * Everything small that grows or lies on the ground.
 *
 * Each layer is one instanced draw whose instances live on a square tile that wraps around the player in the
 * vertex shader, so the forest floor is endless without any per-frame CPU work. Height, slope and density come
 * from the same textures the terrain uses. The dense layers are cut into a 4x4 grid of draws so that whatever is
 * behind the camera can be skipped.
 */
type Layer = {
  key: string
  /** variants, each scattered on its own */
  geos: THREE.BufferGeometry[]
  tile: number
  /** instances per square metre at quality 1, all variants together */
  density: number
  mat: THREE.MeshStandardMaterial
  /** GLSL: `float keep` from s (splat), n (noise), g (ground y), r (4 randoms), d (distance) */
  keep: string
  /** min and max scale */
  size: [number, number]
  /** 0 upright, 1 follows the slope */
  hug: number
  wind: number
  patch: Partial<PatchOptions>
  shadow?: boolean
  /** split into cells and cull them */
  cells?: boolean
}

const PARS = 'attribute vec4 aSeed; attribute vec4 aSeed2; attribute vec4 aTree; varying vec4 vP; varying float vLow;'

function body(l: Layer) {
  return /* glsl */ `
  { float T_ = ${l.tile.toFixed(2)};
    vec2 c_ = mod(aSeed.xy * T_ - uEye.xz + T_ * 0.5, T_) - T_ * 0.5;
    vec2 p_ = c_ + uEye.xz; float d = length(c_);
    float edge = 1.0 - smoothstep(T_ * 0.40, T_ * 0.5, d);
    // a wrapped instance must look different after it has been recycled
    vec2 home = floor((p_ - aSeed.xy * T_) / T_ + 0.5);
    vec4 r = fract(aSeed2 + dot(home, vec2(0.37, 0.71)));
    float keep = 0.0;
    vec2 wuv = worldUv(p_);
    if (edge > 0.0 && wuv.x > 0.0 && wuv.y > 0.0 && wuv.x < 1.0 && wuv.y < 1.0) {
      vec4 s = textureLod(uSplat, wuv, 0.0);
      vec4 n = textureLod(uNoise, p_ / 23.0, 0.0);
      vec4 n2 = textureLod(uNoise, p_ / 5.3, 0.0);
      float g = groundAt(p_);
      ${l.keep}
      if (keep > r.x) {
        float size = mix(${l.size[0].toFixed(3)}, ${l.size[1].toFixed(3)}, r.y) * edge * smoothstep(0.0, 0.25, keep - r.x + 0.1);
        float a = r.z * 6.2831853; float ca = cos(a), sa = sin(a);
        vec3 q = position; ${l.patch.vBody ?? ''}
        q = vec3(q.x * ca + q.z * sa, q.y, q.z * ca - q.x * sa) * size;
        objectNormal = vec3(objectNormal.x * ca + objectNormal.z * sa, objectNormal.y, objectNormal.z * ca - objectNormal.x * sa);
        vec2 gn = textureLod(uGroundN, wuv, 0.0).xy * 2.0 - 1.0;
        vec3 up = normalize(vec3(gn.x, 1.0, gn.y));
        q.y -= dot(q.xz, up.xz) * ${l.hug.toFixed(2)};
        objectNormal = normalize(mix(objectNormal, objectNormal + vec3(up.x, 0.0, up.z), ${l.hug.toFixed(2)}));
        float gust = 0.6 + 0.4 * sin(uTime * 0.7 + p_.x * 0.21 + p_.y * 0.17) + uGust;
        float tip_ = aTree.x * 1.6; float bend = tip_ * tip_ * ${l.wind.toFixed(3)} * size * gust;
        q.xz += uWind.xz * bend * (0.35 + 0.65 * sin(uTime * 2.3 + p_.x * 1.3 + p_.y * 0.9 + r.w * 6.28));
        q.y -= bend * 0.25;
        // brush past the player's legs
        float push = smoothstep(0.65, 0.1, d) * tip_ * ${l.wind > 0.05 ? '0.22' : '0.0'};
        q.xz += c_ / max(d, 0.05) * push;
        transformed = vec3(p_.x, g, p_.y) + q;
        vP = vec4(tip_, r.w, r.y, s.r); vLow = aTree.z;
      } else keep = 0.0;
    }
    if (keep == 0.0) { transformed = vec3(0.0, -500.0, 0.0); objectNormal = vec3(0.0, 1.0, 0.0); } }
  `
}

/** Seeds in cell order, eight floats per instance, so each cell is a contiguous range of one buffer. */
function seeds(perCell: number, cells: number, r: () => number) {
  const a = new Float32Array(perCell * cells * cells * 8)
  let k = 0
  for (let j = 0; j < cells; j++)
    for (let i = 0; i < cells; i++)
      for (let n = 0; n < perCell; n++) {
        a[k++] = (i + r()) / cells
        a[k++] = (j + r()) / cells
        for (let c = 0; c < 6; c++) a[k++] = r()
      }
  return new THREE.InstancedInterleavedBuffer(a, 8, 1)
}

const CELLS = 4
const wrapTo = (v: number, t: number) => ((((v + t / 2) % t) + t) % t) - t / 2

/** Could any wrapped copy of a cell (centre x, z relative to the eye) be on screen? */
function onScreen(x: number, z: number, tile: number, fx: number, fz: number, half: number) {
  const s = tile / CELLS
  const rad = s * 0.71 + 0.5
  for (const cx of [x, x > 0 ? x - tile : x + tile])
    for (const cz of [z, z > 0 ? z - tile : z + tile]) {
      if (Math.abs(cx) > tile / 2 + s / 2 || Math.abs(cz) > tile / 2 + s / 2) continue
      const d = Math.hypot(cx, cz)
      if (d - rad > tile / 2) continue
      if (d < rad + 0.6) return true
      const off = Math.acos(THREE.MathUtils.clamp((cx * fx + cz * fz) / d, -1, 1))
      if (off < half + Math.asin(rad / d)) return true
    }
  return false
}

export function Undergrowth({ world }: { world: World }) {
  const q = quality()
  const { group, cull } = useMemo(() => {
    const { tex, packs: { floor, wood, stone, pine } } = world
    const std = (n: 'strand' | 'fir_bark' | 'pine_twig' | 'rocks2', cutout: boolean) =>
      new THREE.MeshStandardMaterial({ map: tex[`${n}_c`], normalMap: tex[`${n}_n`], roughness: 0.6, ...(cutout ? { side: THREE.DoubleSide, alphaTest: 0.45 } : {}) })
    const green = (size: number, thin: number, tint: string): Partial<PatchOptions> => ({
      foliage: true, cutout: size, ao: 'vLow',
      fReplace: [
        ['#include <map_fragment>', `diffuseColor *= texture2D(map, vMapUv, -0.5); diffuseColor.rgb *= ${tint};`],
        ['#include <normal_fragment_maps>', '{ vec2 q_ = (texture2D(normalMap, vMapUv).xy * 2.0 - 1.0) * 0.6; normal = normalize(tbn * vec3(q_, sqrt(max(0.05, 1.0 - dot(q_, q_))))); }'],
      ],
      through: `gThrough = diffuseColor.rgb * vec3(1.2, 1.15, 0.8) * ${thin.toFixed(2)} * vLow;`,
    })
    const hard = (tint: string): Partial<PatchOptions> => ({ packed: true, ao: '0.85', fReplace: [['#include <map_fragment>', `diffuseColor.rgb *= texture2D(map, vMapUv).rgb * ${tint};`]] })

    const layers: Layer[] = [
      {
        key: 'moss', geos: [floor.moss_a, floor.moss_d, floor.moss_f, floor.moss_tall_a], tile: 9, density: 230, cells: true, mat: std('strand', true), size: [0.9, 1.9], hug: 1, wind: 0, patch: green(512, 1.0, 'vec3(0.72, 0.78, 0.60) * (0.75 + 0.5 * vP.y)'),
        keep: 'keep = smoothstep(0.52, 0.85, s.g + (n2.g - 0.5) * 0.75) * (1.0 - smoothstep(0.15, 0.45, s.r)) * smoothstep(0.3, 0.6, g);',
      },
      {
        key: 'twigs', geos: [wood.twig_a, wood.twig_d, wood.twig_e, wood.twig_g, wood.twig_h, wood.twig_j], tile: 32, density: 1.7, cells: true, mat: std('fir_bark', false), size: [0.35, 1.15], hug: 1, wind: 0, patch: hard('mix(vec3(1.0), vec3(1.7, 1.55, 1.4), vP.y)'),
        keep: 'keep = 0.8 * (1.0 - 0.7 * s.r) * (0.35 + 0.65 * s.a) * smoothstep(0.02, 0.12, g);',
      },
      {
        key: 'cones', geos: [pine.cone_0, pine.cone_1, pine.cone_2], tile: 22, density: 1.5, cells: true, mat: std('pine_twig', false), size: [0.8, 1.25], hug: 1, wind: 0, patch: hard('mix(vec3(0.6), vec3(1.0), vP.y)'),
        keep: 'keep = smoothstep(0.42, 0.7, n2.r * 0.6 + n.g * 0.4) * (0.15 + 0.85 * s.a) * (1.0 - 0.6 * s.r) * smoothstep(0.3, 0.6, g);',
      },
      {
        key: 'pebbles', geos: [stone.s2_8_2, stone.s2_12_2], tile: 26, density: 1.9, cells: true, mat: std('rocks2', false), size: [0.012, 0.06], hug: 1, wind: 0, patch: hard('(0.6 + 0.6 * vP.y)'),
        keep: 'keep = max(smoothstep(0.35, 0.8, s.r) * 0.6, s.b * 0.95) * smoothstep(0.35, 0.7, n2.g + 0.1);',
      },
    ]

    const group = new THREE.Group()
    const parts: { m: THREE.Mesh; tile: number; x: number; z: number }[] = []
    const r = rng(4242)
    for (const l of layers) {
      const grid = l.cells ? CELLS : 1
      const per = Math.max(1, Math.round((l.tile * l.tile * l.density * q.scatter) / (grid * grid * l.geos.length)))
      const po: PatchOptions = {
        key: `under-${l.key}`, ...l.patch,
        vPars: PARS, vNormal: '', vBody: '',
        fPars: 'varying vec4 vP; varying float vLow;',
      }
      // `objectNormal` is consumed before <begin_vertex>, so all placement happens in the normal stage.
      const place = `vec3 transformed;\n${body(l)}`
      const mat = patch(l.mat, { ...po, vNormal: place, vReplace: [['#include <begin_vertex>', '']] })
      const depth = l.shadow && q.scatter >= 0.65 ? depthFor({ ...po, vReplace: undefined, vNormal: body(l) }, l.mat.map) : null
      for (const geo of l.geos) {
       const buf = seeds(per, grid, r)
       for (let c = 0; c < grid * grid; c++) {
        const g = new THREE.InstancedBufferGeometry()
        g.index = geo.index
        for (const k of ['position', 'normal', 'uv', 'aTree']) g.setAttribute(k, geo.getAttribute(k))
        g.setAttribute('aSeed', new THREE.InterleavedBufferAttribute(buf, 4, c * per * 8))
        g.setAttribute('aSeed2', new THREE.InterleavedBufferAttribute(buf, 4, c * per * 8 + 4))
        g.instanceCount = per
        const m = new THREE.Mesh(g, mat)
        m.frustumCulled = false
        m.receiveShadow = true
        m.layers.set(LAYER.DETAIL)
        if (depth) {
          m.castShadow = true
          m.customDepthMaterial = depth
        }
        group.add(m)
        if (l.cells) parts.push({ m, tile: l.tile, x: ((c % grid) + 0.5) / grid, z: (Math.floor(c / grid) + 0.5) / grid })
       }
      }
    }

    const f = new THREE.Vector3()
    const cull = (camera: THREE.PerspectiveCamera) => {
      const e = camera.position
      camera.getWorldDirection(f)
      const flat = Math.hypot(f.x, f.z)
      // Tilting the head widens the slice of ground in view; the margin also keeps shadows of plants just off screen.
      const half = flat < 0.35 ? Math.PI : Math.atan((Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect) / flat) + 0.12
      for (const p of parts) p.m.visible = onScreen(wrapTo(p.x * p.tile - e.x, p.tile), wrapTo(p.z * p.tile - e.z, p.tile), p.tile, f.x / (flat || 1), f.z / (flat || 1), half)
    }
    return { group, cull }
  }, [world, q])
  useFrame(({ camera }) => cull(camera as THREE.PerspectiveCamera), -3)

  return (
    <>
      <primitive object={group} />
      <Drifting />
    </>
  )
}

/** Dust and pollen turning over in the light. */
function Drifting() {
  const dust = useMemo(() => {
    const r = rng(77)
    const g = new THREE.InstancedBufferGeometry()
    const p = new THREE.PlaneGeometry(1, 1)
    g.index = p.index
    for (const k of ['position', 'uv']) g.setAttribute(k, p.getAttribute(k))
    g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(new Float32Array(420 * 4).map(r), 4))
    g.instanceCount = 420
    const m = new THREE.ShaderMaterial({
      uniforms: { ...U }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uTime; uniform vec3 uWind, uEye; attribute vec4 aSeed; varying vec2 vUv; varying float vA;
        void main() {
          vec3 T_ = vec3(13.0, 5.0, 13.0);
          vec3 v_ = aSeed.xyz * T_ + vec3(uWind.x, 0.0, uWind.z) * uTime * 0.16 + vec3(sin(uTime * 0.31 + aSeed.w * 9.0), sin(uTime * 0.23 + aSeed.w * 17.0) * 0.5, cos(uTime * 0.27 + aSeed.w * 5.0)) * 0.6;
          vec3 c_ = mod(v_ - uEye + T_ * 0.5, T_) - T_ * 0.5;
          vec4 m = viewMatrix * vec4(c_ + uEye, 1.0); float d = -m.z;
          m.xy += position.xy * (0.003 + 0.003 * aSeed.w) * (1.0 + d * 0.12);
          vUv = uv; vA = smoothstep(6.4, 3.0, length(c_)) * smoothstep(0.35, 1.1, d) * (0.5 + 0.5 * sin(uTime * 0.8 + aSeed.w * 40.0));
          gl_Position = projectionMatrix * m; }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunCol; varying vec2 vUv; varying float vA;
        void main() { float r = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(uSunCol * 0.30 * vA * smoothstep(1.0, 0.2, r), 1.0); }`,
    })
    const dust = new THREE.Mesh(g, m)
    dust.frustumCulled = false
    dust.layers.set(LAYER.DETAIL)
    return dust
  }, [])
  useFrame(() => void (dust.visible = U.uDay.value > 0.05))
  return <primitive object={dust} />
}
