import { useFrame } from '@react-three/fiber'
import { useMemo } from 'react'
import * as THREE from 'three'
import { lerp, rng } from '../gen/random'
import { depthFor, LAYER, patch, U, type PatchOptions } from '../render/shared'
import { quality } from '../state'
import type { World } from './assets'

/**
 * Everything small that grows or lies on the ground.
 *
 * Each layer is one instanced draw whose instances live on a square tile that wraps around the player in the
 * vertex shader, so the forest floor is endless without any per-frame CPU work. Height, slope and density come
 * from the same textures the terrain uses.
 */
type Layer = {
  key: string
  geo: THREE.BufferGeometry
  tile: number
  /** instances per square metre at quality 1 */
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
}

const PARS = 'attribute vec4 aSeed; attribute vec4 aSeed2; attribute vec3 aBlade; varying vec4 vP; varying float vLow;'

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
        float bend = aBlade.x * aBlade.x * ${l.wind.toFixed(3)} * size * gust;
        q.xz += uWind.xz * bend * (0.35 + 0.65 * sin(uTime * 2.3 + p_.x * 1.3 + p_.y * 0.9 + r.w * 6.28));
        q.y -= bend * 0.25;
        // brush past the player's legs
        float push = smoothstep(0.65, 0.1, d) * aBlade.x * ${l.wind > 0 ? '0.22' : '0.0'};
        q.xz += c_ / max(d, 0.05) * push;
        transformed = vec3(p_.x, g, p_.y) + q;
        vP = vec4(aBlade.x, r.w, r.y, s.r); vLow = aBlade.y;
      } else keep = 0.0;
    }
    if (keep == 0.0) { transformed = vec3(0.0, -500.0, 0.0); objectNormal = vec3(0.0, 1.0, 0.0); } }
  `
}

/** aBlade = (0 at root .. 1 at tip, baked occlusion, unused) */
class Geo {
  p: number[] = []
  n: number[] = []
  uv: number[] = []
  b: number[] = []
  i: number[] = []
  v(x: number, y: number, z: number, n: THREE.Vector3Like, u: number, v: number, t: number, ao: number) {
    this.p.push(x, y, z)
    this.n.push(n.x, n.y, n.z)
    this.uv.push(u, v)
    this.b.push(t, ao, 0)
    return this.p.length / 3 - 1
  }
  build() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('aBlade', new THREE.Float32BufferAttribute(this.b, 3))
    g.setIndex(this.i)
    return g
  }
}

function grassTuft(blades: number, segs: number, spread: number, width: number, seed: number) {
  const r = rng(seed)
  const g = new Geo()
  for (let k = 0; k < blades; k++) {
    const a = r() * 6.283
    const rad = Math.sqrt(r()) * spread
    const x = Math.cos(a) * rad
    const z = Math.sin(a) * rad
    const face = a + (r() - 0.5) * 2.4
    const dx = Math.cos(face)
    const dz = Math.sin(face)
    const h = lerp(0.5, 1, r())
    const lean = lerp(0.12, 0.75, r() ** 1.3) * h
    const w = width * lerp(0.7, 1.25, r())
    const base = g.p.length / 3
    for (let s = 0; s <= segs; s++) {
      const t = s / segs
      const bx = x + dx * lean * t * t
      const bz = z + dz * lean * t * t
      const y = h * (t - 0.22 * lean * t * t)
      const ww = w * (1 - t ** 1.7) + 0.0004
      const slope = 2 * lean * t
      // Rounded normals: a flat ribbon lights like paper, a curved one like grass.
      for (const side of [-1, 1]) {
        if (s === segs && side === 1) break
        const n = new THREE.Vector3(-dx * 1 - dz * side * 0.7, slope + 0.55, -dz * 1 + dx * side * 0.7).normalize()
        g.v(bx - dz * ww * side * (s === segs ? 0 : 1), y, bz + dx * ww * side * (s === segs ? 0 : 1), n, side * 0.5 + 0.5, t, t, lerp(0.25, 1, Math.min(1, t * 1.8)))
      }
    }
    for (let s = 0; s < segs - 1; s++) {
      const b = base + s * 2
      g.i.push(b, b + 1, b + 2, b + 1, b + 3, b + 2)
    }
    const b = base + (segs - 1) * 2
    g.i.push(b, b + 1, b + 2)
  }
  return g.build()
}

function fernRosette(fronds: number, segs: number, seed: number) {
  const r = rng(seed)
  const g = new Geo()
  for (let k = 0; k < fronds; k++) {
    const a = (k / fronds) * 6.283 + (r() - 0.5) * 0.7
    const dx = Math.cos(a)
    const dz = Math.sin(a)
    const len = lerp(0.68, 1.08, r())
    const w = len * 0.25
    const rise = lerp(1.15, 0.6, r())
    const sag = lerp(0.95, 1.5, r())
    const twist = (r() - 0.5) * 0.5
    let x = 0
    let y = 0
    let ang = rise
    const base = g.p.length / 3
    for (let s = 0; s <= segs; s++) {
      const t = s / segs
      const n = new THREE.Vector3(-dx * Math.sin(ang), Math.cos(ang), -dz * Math.sin(ang)).multiplyScalar(1)
      const tilt = twist * t
      const sag2 = 0.16 * w
      for (const side of [-1, 0, 1]) {
        const px = dx * x - dz * w * side
        const pz = dz * x + dx * w * side
        const nn = n.clone().addScaledVector(new THREE.Vector3(-dz, 0, dx), side * 0.35).normalize()
        g.v(px, y - Math.abs(side) * sag2 + side * tilt * w, pz, nn, side * 0.5 + 0.5, t, t, lerp(0.35, 1, Math.min(1, t * 1.7 + Math.abs(side) * 0.2)))
      }
      ang -= sag / segs
      x += (Math.cos(ang) * len) / segs
      y += (Math.sin(ang) * len) / segs
    }
    for (let s = 0; s < segs; s++)
      for (let c = 0; c < 2; c++) {
        const b = base + s * 3 + c
        g.i.push(b, b + 3, b + 1, b + 1, b + 3, b + 4)
      }
  }
  return g.build()
}

/** A sapling: a few stems, each carrying crossed photographic twigs. */
function sapling(cards: number, seed: number) {
  const r = rng(seed)
  const g = new Geo()
  for (let k = 0; k < cards; k++) {
    const a = (k / cards) * 6.283 + r() * 0.8
    const lean = lerp(0.15, 0.85, r())
    const len = lerp(0.65, 1.15, r())
    const from = k < 3 ? 0 : lerp(0.1, 0.5, r())
    const d = new THREE.Vector3(Math.cos(a) * lean, 1, Math.sin(a) * lean).normalize()
    const side = new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)).applyAxisAngle(d, r() * 3)
    const n = new THREE.Vector3().crossVectors(side, d)
    if (n.y < 0) n.negate()
    const w = len * 0.42
    const base = g.p.length / 3
    for (let s = 0; s <= 3; s++) {
      const t = s / 3
      const c = d.clone().multiplyScalar(len * t).addScaledVector(d, 0)
      c.y += from - t * t * lean * 0.22 * len
      for (const e of [-1, 1]) {
        const nn = n.clone().lerp(c.clone().normalize(), 0.5).normalize()
        g.v(c.x + side.x * w * e, c.y + side.y * w * e, c.z + side.z * w * e, nn, 0.52 + e * 0.42, t, Math.min(1, t * 0.8 + from), lerp(0.4, 1, t))
      }
    }
    for (let s = 0; s < 3; s++) {
      const b = base + s * 2
      g.i.push(b, b + 1, b + 2, b + 1, b + 3, b + 2)
    }
  }
  return g.build()
}

/** One fallen leaf, curled along its midrib. Sprite is chosen per instance. */
function fallenLeaf() {
  const g = new Geo()
  const N = 3
  for (let j = 0; j <= N; j++)
    for (let i = 0; i <= N; i++) {
      const u = i / N
      const v = j / N
      const x = u - 0.5
      const z = v - 0.5
      const y = 0.10 + x * x * 0.9 - z * 0.12 + Math.abs(z) ** 3 * 1.2
      g.v(x, y, z, new THREE.Vector3(-x * 1.4, 1, 0.12 - z * Math.abs(z) * 2).normalize(), u, v, 0, lerp(0.6, 1, Math.min(1, y * 5)))
    }
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i
      g.i.push(a, a + N + 1, a + 1, a + 1, a + N + 1, a + N + 2)
    }
  return g.build()
}

function deadTwig(seed: number) {
  const r = rng(seed)
  const g = new Geo()
  const stick = (from: THREE.Vector3, dir: THREE.Vector3, len: number, rad: number, depth: number) => {
    const segs = 4
    const p = from.clone()
    const d = dir.clone()
    const base = g.p.length / 3
    for (let s = 0; s <= segs; s++) {
      const rr = rad * (1 - (s / segs) * 0.8)
      const side = new THREE.Vector3(-d.z, 0, d.x).normalize()
      const up = new THREE.Vector3().crossVectors(side, d)
      for (let k = 0; k < 5; k++) {
        const a = (k / 4) * 6.283
        const n = side.clone().multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a))
        g.v(p.x + n.x * rr, p.y + n.y * rr, p.z + n.z * rr, n, k * 0.12, s * 0.2 + depth, 0, 0.8)
      }
      if (depth < 2 && s > 0 && s < segs && r() < 0.75) stick(p, d.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), (r() < 0.5 ? 1 : -1) * lerp(0.5, 1, r())), len * 0.45, rr * 0.6, depth + 1)
      d.x += (r() - 0.5) * 0.35
      d.z += (r() - 0.5) * 0.35
      d.y = (r() - 0.45) * 0.12
      d.normalize()
      p.addScaledVector(d, len / segs)
      p.y = Math.max(p.y, 0.01)
    }
    for (let s = 0; s < segs; s++)
      for (let k = 0; k < 4; k++) {
        const a = base + s * 5 + k
        g.i.push(a, a + 5, a + 1, a + 1, a + 5, a + 6)
      }
  }
  stick(new THREE.Vector3(-0.5, 0.02, 0), new THREE.Vector3(1, 0.02, 0.1).normalize(), 1, 0.016, 0)
  return g.build()
}

export function Undergrowth({ world }: { world: World }) {
  const q = quality()
  const group = useMemo(() => {
    const a2c = q.msaa > 0
    const defines = a2c ? { A2C: 1 } : undefined
    const cut = (map: THREE.Texture, rough = 0.6) => new THREE.MeshStandardMaterial({ map, side: THREE.DoubleSide, roughness: rough, alphaTest: 0.45, alphaToCoverage: a2c })
    const { tex } = world
    for (const n of ['leaf_ash', 'leaf_oak', 'leaf_fallen', 'fern'] as const) tex[n].anisotropy = q.anisotropy

    const grass: Partial<PatchOptions> = {
      foliage: true,
      ao: 'vLow',
      fReplace: [['#include <map_fragment>', /* glsl */ `
        { vec3 green = vec3(0.105, 0.135, 0.030), straw = vec3(0.36, 0.27, 0.105), rust = vec3(0.22, 0.12, 0.04);
          vec3 c = mix(green, straw, smoothstep(0.25, 0.95, vP.y * 0.75 + vP.x * 0.45));
          c = mix(c, rust, smoothstep(0.86, 1.0, vP.y));
          diffuseColor.rgb = c * mix(0.55, 1.15, vP.x) * (0.8 + 0.4 * vP.z); }`]],
      through: 'gThrough = diffuseColor.rgb * vec3(1.15, 1.1, 0.7) * vLow;',
    }
    const leafy = (t: number): Partial<PatchOptions> => ({
      foliage: true, cutout: 1024, ao: 'vLow',
      fReplace: [['#include <map_fragment>', 'diffuseColor *= texture2D(map, vMapUv, -0.5); diffuseColor.rgb *= mix(vec3(0.72, 0.74, 0.7), vec3(1.15, 1.02, 0.85), vP.y);']],
      through: `gThrough = pow(diffuseColor.rgb, vec3(0.85)) * ${t.toFixed(2)} * vLow;`,
    })
    const plain = () => new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.55 })

    const layers: Layer[] = [
      {
        key: 'grass-near', geo: grassTuft(11, 4, 0.11, 0.0062, 1), tile: 30, density: 17, mat: plain(), size: [0.16, 0.50], hug: 0.6, wind: 0.5, patch: grass,
        keep: 'keep = smoothstep(0.34, 0.80, s.g + (n2.r - 0.5) * 0.9) * (1.0 - smoothstep(0.30, 0.62, s.r + (n2.g - 0.5) * 0.35)) * (1.0 - 0.55 * s.a) * smoothstep(0.10, 0.34, g) + 0.02 * step(s.r, 0.2);',
      },
      {
        key: 'grass-far', geo: grassTuft(10, 2, 0.30, 0.013, 2), tile: 96, density: 3.2, mat: plain(), size: [0.22, 0.5], hug: 0.6, wind: 0.5, patch: grass,
        keep: 'keep = smoothstep(0.36, 0.80, s.g + (n2.r - 0.5) * 0.9) * (1.0 - smoothstep(0.1, 0.4, s.r)) * (1.0 - 0.55 * s.a) * smoothstep(0.10, 0.34, g) * smoothstep(9.0, 14.0, d);',
      },
      {
        key: 'reeds', geo: grassTuft(11, 5, 0.17, 0.0042, 3), tile: 80, density: 3, mat: plain(), size: [0.7, 1.55], hug: 0, wind: 0.32, patch: grass,
        keep: 'keep = smoothstep(-0.55, -0.12, g) * (1.0 - smoothstep(0.10, 0.30, g)) * smoothstep(0.46, 0.70, n.r + (n2.g - 0.5) * 0.4) * smoothstep(3.0, 5.5, abs(p_.x));',
      },
      {
        key: 'fallen', geo: fallenLeaf(), tile: 22, density: 34, mat: cut(tex.leaf_fallen, 0.5), size: [0.045, 0.092], hug: 0.95, wind: 0,
        keep: 'keep = (0.35 + 0.65 * smoothstep(0.35, 0.65, n.g)) * mix(1.0, 0.42, s.r) * smoothstep(0.02, 0.12, g) * (0.55 + 0.45 * smoothstep(0.35, 0.6, n2.r));',
        patch: {
          cutout: 1024, ao: 'vLow * 0.9',
          vBody: 'float tip = (r.w - 0.5) * 0.9; q = vec3(q.x, q.y * (0.6 + r.y) + q.x * tip * 0.6 + 0.02, q.z); vMapUv = (uv + vec2(floor(r.w * 3.999), floor(fract(r.w * 17.0) * 1.999))) / vec2(4.0, 2.0);',
          fReplace: [['#include <map_fragment>', 'diffuseColor *= texture2D(map, vMapUv); diffuseColor.rgb *= 0.62 + 0.55 * vP.z;']],
          through: 'gThrough = diffuseColor.rgb * 0.7;',
        },
      },
      {
        key: 'fern', geo: fernRosette(9, 6, 4), tile: 84, density: 0.42, mat: cut(tex.fern, 0.6), size: [0.5, 1.02], hug: 0.35, wind: 0.10, patch: { ...leafy(0.9), cutout: 512 }, shadow: true,
        keep: 'keep = smoothstep(0.46, 0.70, n.b * 0.6 + n.r * 0.5) * (1.0 - smoothstep(0.02, 0.2, s.r)) * smoothstep(0.35, 0.8, g);',
      },
      {
        key: 'sapling-ash', geo: sapling(9, 5), tile: 110, density: 0.045, mat: cut(tex.leaf_ash), size: [0.7, 1.9], hug: 0, wind: 0.06, patch: leafy(1), shadow: true,
        keep: 'keep = smoothstep(0.35, 0.65, n.g) * (1.0 - smoothstep(0.0, 0.05, s.r)) * smoothstep(0.35, 0.8, g);',
      },
      {
        key: 'sapling-oak', geo: sapling(7, 6), tile: 110, density: 0.035, mat: cut(tex.leaf_oak), size: [0.6, 1.6], hug: 0, wind: 0.05, patch: leafy(1), shadow: true,
        keep: 'keep = smoothstep(0.45, 0.7, n.r) * (1.0 - smoothstep(0.0, 0.05, s.r)) * smoothstep(0.35, 0.8, g);',
      },
      {
        key: 'twigs', geo: deadTwig(8), tile: 34, density: 0.9, mat: new THREE.MeshStandardMaterial({ map: tex.oakbark_c, roughness: 0.9 }), size: [0.25, 1.1], hug: 1, wind: 0,
        keep: 'keep = 0.75 * (1.0 - 0.75 * s.r) * smoothstep(0.02, 0.12, g);',
        patch: { ao: '0.8', fReplace: [['#include <map_fragment>', 'diffuseColor.rgb *= texture2D(map, vMapUv).rgb * (0.45 + 0.5 * vP.y);']] },
      },
      {
        key: 'pebbles', geo: world.rocks[1].clone(), tile: 30, density: 2.2, mat: new THREE.MeshStandardMaterial({ map: tex.rock_c, roughness: 0.8 }), size: [0.012, 0.055], hug: 1, wind: 0,
        keep: 'keep = max(smoothstep(0.35, 0.8, s.r) * 0.55, s.b * 0.9) * smoothstep(0.35, 0.7, n2.g + 0.1);',
        patch: { ao: '0.9', fReplace: [['#include <map_fragment>', 'diffuseColor.rgb *= texture2D(map, vW.xz * 3.0 + vW.y * 2.0).rgb * (0.55 + 0.7 * vP.y);']] },
      },
    ]

    const group = new THREE.Group()
    const r = rng(4242)
    for (const l of layers) {
      const n = Math.round(l.tile * l.tile * l.density * q.scatter)
      const g = new THREE.InstancedBufferGeometry()
      g.index = l.geo.index
      for (const k of ['position', 'normal', 'uv', 'aBlade']) {
        const a = l.geo.getAttribute(k)
        if (a) g.setAttribute(k, a)
      }
      const verts = l.geo.getAttribute('position').count
      if (!g.getAttribute('uv')) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(verts * 2), 2))
      if (!g.getAttribute('aBlade')) g.setAttribute('aBlade', new THREE.Float32BufferAttribute(new Float32Array(verts * 3).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3))
      const s1 = new Float32Array(n * 4).map(r)
      const s2 = new Float32Array(n * 4).map(r)
      g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(s1, 4))
      g.setAttribute('aSeed2', new THREE.InstancedBufferAttribute(s2, 4))
      g.instanceCount = n
      const po: PatchOptions = {
        key: `under-${l.key}`, defines, ...l.patch,
        vPars: PARS, vNormal: '', vBody: '',
        fPars: 'varying vec4 vP; varying float vLow;',
      }
      // `objectNormal` is consumed before <begin_vertex>, so all placement happens in the normal stage.
      const place = `vec3 transformed;\n${body(l)}`
      const main: PatchOptions = { ...po, vNormal: place, vReplace: [['#include <begin_vertex>', '']] }
      const mat = patch(l.mat, main)
      const m = new THREE.Mesh(g, mat)
      m.frustumCulled = false
      m.receiveShadow = true
      m.layers.set(LAYER.DETAIL)
      if (l.shadow && q.scatter >= 0.65) {
        m.castShadow = true
        m.customDepthMaterial = depthFor({ ...po, vReplace: undefined, vNormal: body(l) }, l.mat.map)
      }
      group.add(m)
    }
    return group
  }, [world, q])

  return (
    <>
      <primitive object={group} />
      <Drifting world={world} />
    </>
  )
}

/** Leaves letting go of the canopy, and dust turning over in the light. */
function Drifting({ world }: { world: World }) {
  const { leaves, dust } = useMemo(() => {
    const r = rng(77)
    const seeds = (n: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * 4).map(r), 4)
    const wrap = (tile: number, h: number, fall: string) => /* glsl */ `
      vec3 T_ = vec3(${tile.toFixed(1)}, ${h.toFixed(1)}, ${tile.toFixed(1)});
      vec3 v_ = aSeed.xyz * T_ + ${fall};
      vec3 c_ = mod(v_ - uEye + T_ * 0.5, T_) - T_ * 0.5;
      vec3 at = c_ + uEye;`
    const lg = new THREE.InstancedBufferGeometry()
    const leaf = fallenLeaf()
    lg.index = leaf.index
    for (const k of ['position', 'normal', 'uv']) lg.setAttribute(k, leaf.getAttribute(k))
    lg.setAttribute('aSeed', seeds(170))
    lg.instanceCount = 170
    const lm = patch(new THREE.MeshStandardMaterial({ map: world.tex.leaf_fallen, side: THREE.DoubleSide, alphaTest: 0.45, roughness: 0.5 }), {
      key: 'drift', cutout: 1024, vPars: 'attribute vec4 aSeed;',
      vNormal: /* glsl */ `
        vec3 transformed;
        { float w = aSeed.w * 6.28;
          ${wrap(34, 11, 'vec3(uWind.x, 0.0, uWind.z) * uTime * 0.55 + vec3(sin(uTime * 1.1 + w) * 0.5, -uTime * (0.45 + aSeed.w * 0.35), cos(uTime * 0.9 + w * 2.0) * 0.5)')}
          float a = uTime * (1.2 + aSeed.w * 2.0) + w, b = sin(uTime * 1.7 + w) * 1.1;
          mat3 R = mat3(cos(a), 0.0, -sin(a), 0.0, 1.0, 0.0, sin(a), 0.0, cos(a)) * mat3(1.0, 0.0, 0.0, 0.0, cos(b), sin(b), 0.0, -sin(b), cos(b));
          float under = textureLod(uSplat, worldUv(at.xz), 0.0).a;
          float on = step(0.12, under) * step(groundAt(at.xz) + 0.05, at.y);
          transformed = at + R * position * 0.075 * on; objectNormal = R * normal; }`,
      vReplace: [['#include <begin_vertex>', '{ float k = floor(aSeed.w * 3.999); vMapUv = (uv + vec2(k, floor(aSeed.x * 1.999))) / vec2(4.0, 2.0); }']],
      through: 'gThrough = diffuseColor.rgb * 1.1;',
    })
    const leaves = new THREE.Mesh(lg, lm)

    const dg = new THREE.InstancedBufferGeometry()
    const p = new THREE.PlaneGeometry(1, 1)
    dg.index = p.index
    for (const k of ['position', 'uv']) dg.setAttribute(k, p.getAttribute(k))
    dg.setAttribute('aSeed', seeds(520))
    dg.instanceCount = 520
    const dm = new THREE.ShaderMaterial({
      uniforms: { ...U }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uTime; uniform vec3 uWind, uEye; attribute vec4 aSeed; varying vec2 vUv; varying float vA;
        void main() {
          ${wrap(13, 5, 'vec3(uWind.x, 0.0, uWind.z) * uTime * 0.16 + vec3(sin(uTime * 0.31 + aSeed.w * 9.0), sin(uTime * 0.23 + aSeed.w * 17.0) * 0.5, cos(uTime * 0.27 + aSeed.w * 5.0)) * 0.6')}
          vec4 m = viewMatrix * vec4(at, 1.0); float d = -m.z;
          m.xy += position.xy * (0.0035 + 0.004 * aSeed.w) * (1.0 + d * 0.12);
          vUv = uv; vA = smoothstep(6.4, 3.0, length(c_)) * smoothstep(0.35, 1.1, d) * (0.5 + 0.5 * sin(uTime * 0.8 + aSeed.w * 40.0));
          gl_Position = projectionMatrix * m; }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunCol; varying vec2 vUv; varying float vA;
        void main() { float r = length(vUv - 0.5) * 2.0; gl_FragColor = vec4(uSunCol * 0.42 * vA * smoothstep(1.0, 0.2, r), 1.0); }`,
    })
    const dust = new THREE.Mesh(dg, dm)
    for (const m of [leaves, dust]) {
      m.frustumCulled = false
      m.layers.set(LAYER.DETAIL)
    }
    leaves.receiveShadow = true
    return { leaves, dust }
  }, [world])
  useFrame(() => void (dust.visible = U.uDay.value > 0.05))
  return (
    <>
      <primitive object={leaves} />
      <primitive object={dust} />
    </>
  )
}
