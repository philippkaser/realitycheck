import { useFrame } from '@react-three/fiber'
import { useMemo } from 'react'
import * as THREE from 'three'
import { LAYER, patch, U } from '../render/shared'
import { quality } from '../state'
import type { World } from './assets'
import { CELL, RES, SIZE, X0, Z0 } from './layout'

const N = 16 // chunks per side
const SPAN = RES / N // height-field cells per chunk
const LODS = [1, 2, 8]

function chunk(world: World, cx: number, cz: number, step: number) {
  const n = SPAN / step
  const skirt = step * 0.5
  const w = n + 3
  const pos = new Float32Array(w * w * 3)
  const nor = new Float32Array(w * w * 3)
  const idx = new Uint16Array((w - 1) * (w - 1) * 6)
  const N0 = world.layout.normal
  for (let j = 0; j < w; j++)
    for (let i = 0; i < w; i++) {
      const ci = Math.min(Math.max(i - 1, 0), n)
      const cj = Math.min(Math.max(j - 1, 0), n)
      const gi = Math.min(cx * SPAN + ci * step, RES - 1)
      const gj = Math.min(cz * SPAN + cj * step, RES - 1)
      const edge = i === 0 || j === 0 || i === w - 1 || j === w - 1
      const k = (j * w + i) * 3
      const g = gj * RES + gi
      pos[k] = X0 + (gi + 0.5) * CELL
      pos[k + 1] = world.layout.height[g] - (edge ? skirt : 0)
      pos[k + 2] = Z0 + (gj + 0.5) * CELL
      const nx = (N0[g * 4] / 255) * 2 - 1
      const nz = (N0[g * 4 + 1] / 255) * 2 - 1
      nor[k] = nx
      nor[k + 1] = Math.sqrt(Math.max(0, 1 - nx * nx - nz * nz))
      nor[k + 2] = nz
    }
  let q = 0
  for (let j = 0; j < w - 1; j++)
    for (let i = 0; i < w - 1; i++) {
      const a = j * w + i
      idx.set([a, a + w, a + 1, a + 1, a + w, a + w + 1], q)
      q += 6
    }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3))
  geo.setIndex(new THREE.BufferAttribute(idx, 1))
  geo.computeBoundingSphere()
  return geo
}

/** Metres per tile, and how far each scan really rises and falls. */
const GROUND = /* glsl */ `
uniform sampler2D litterC, litterN, mossyC, mossyN, trailC, trailN, shoreC, shoreN;
const mat2 ROT = mat2(0.809, 0.588, -0.588, 0.809);
const vec4 RISE = vec4(0.075, 0.110, 0.045, 0.060); // litter, moss, trail, shore
struct Uvs { vec2 a, b, m, t, s; float sw; };
Uvs uvs(vec2 w, vec4 nB, vec4 nC) {
  vec2 p = vec2(w.x, -w.y); Uvs u;
  u.a = p / 1.9; u.b = ROT * p / 2.15 + 0.37; u.m = p / 2.9 + 0.21; u.t = p / 2.3; u.s = p / 3.0;
  // two orientations of the same litter, swapped by noise, so the photograph never visibly repeats
  u.sw = smoothstep(0.44, 0.56, nB.r * 0.7 + nC.g * 0.3);
  return u;
}
/** How much of each surface is here: what the map says, broken up by noise and settled by which one stands higher. */
vec4 blend(vec4 s, float y, vec4 nB, vec4 nC, vec4 h) {
  vec4 w;
  w.z = smoothstep(0.30, 0.80, s.r + (nB.r - 0.5) * 0.7 + (nC.g - 0.5) * 0.35);
  w.w = smoothstep(0.62, 0.30, y + (nB.g - 0.5) * 0.5);
  w.y = smoothstep(0.34, 0.66, s.g + (nB.g - 0.5) * 0.75 + (nC.r - 0.5) * 0.2) * (1.0 - w.z);
  w.x = max(1.0 - w.y - w.z, 0.0);
  w.xyz *= 1.0 - w.w;
  w = w * 1.5 + h * step(0.004, w);
  w = max(w - max(max(w.x, w.y), max(w.z, w.w)) + 0.28, 0.0);
  return w / dot(w, vec4(1.0));
}
`
const SCANNED = ['litter', 'mossy', 'trail', 'shore'] as const

/**
 * The forest floor. With `ring` it is the version near the walker's feet: a dense grid pushed up into the shape the
 * scanner measured, leaf by leaf.
 */
export function groundMaterial(world: World, ring?: { at: THREE.Vector4; inner: THREE.Vector4; fine: number }, micro = false) {
  const uniforms: Record<string, THREE.IUniform> = {}
  for (const n of SCANNED) {
    uniforms[`${n}C`] = { value: world.tex[`${n}_c`] }
    uniforms[`${n}N`] = { value: world.tex[`${n}_n`] }
  }
  if (ring) {
    uniforms.uRing = { value: ring.at }
    uniforms.uInner = { value: ring.inner }
    uniforms.uFine = { value: ring.fine }
  }
  return patch(new THREE.MeshStandardMaterial({ roughness: 1 }), {
    key: `ground-${ring ? 'relief' : 'plain'}-${micro}`,
    uniforms,
    vPars: ring ? `uniform vec4 uRing; uniform float uFine; ${GROUND}` : '',
    // uRing: origin xz, spacing, half width in cells
    vNormal: ring
      ? /* glsl */ `
      vec3 transformed;
      { vec2 g_ = position.xz, o_ = uRing.xy + g_ * uRing.z;
        float far_ = max(abs(o_.x - uEye.x), abs(o_.y - uEye.z)) / (uRing.z * uRing.w);
        // Towards the rim every other vertex slides onto its neighbour, which is exactly the next, coarser grid.
        float k_ = smoothstep(0.72, 0.965, far_);
        vec2 w_ = o_ - mod(abs(g_), 2.0) * sign(g_) * uRing.z * k_;
        float d_ = max(abs(w_.x - uEye.x), abs(w_.y - uEye.z));
        vec2 wuv = worldUv(w_); float y_ = groundAt(w_);
        vec4 s = textureLod(uSplat, wuv, 0.0), nB = textureLod(uNoise, vec2(w_.x, -w_.y) / 7.3, 0.0), nC = textureLod(uNoise, vec2(w_.x, -w_.y) / 1.9, 0.0);
        Uvs u = uvs(w_, nB, nC);
        // read the scan no finer than the grid can follow; depends only on distance, so rings agree where they meet
        float l_ = log2(max(d_ / uRing.w * 2.0, uFine) * 1000.0);
        vec4 h = vec4(mix(textureLod(litterN, u.a, l_).b, textureLod(litterN, u.b, l_).b, u.sw), textureLod(mossyN, u.m, l_ - 0.5).b, textureLod(trailN, u.t, l_ - 0.2).b, textureLod(shoreN, u.s, l_ - 0.6).b);
        vec4 b_ = blend(s, y_, nB, nC, h);
        float rim = uRelief.z > uRelief.x ? 1.0 - smoothstep(0.78, 0.98, d_ / ((uRelief.z - uRelief.x) * 0.5)) : 1.0;
        y_ += dot(b_, h * RISE) * rim;
        // the last row rises a little over the plain terrain: a dip would let low sight lines slip under its edge
        y_ += 0.03 * step(0.995, max(abs(g_.x), abs(g_.y)) / uRing.w) * step(uRelief.z, uRing.x + (uRing.w + 3.0) * uRing.z);
        vec2 gn = textureLod(uGroundN, wuv, 0.0).xy * 2.0 - 1.0;
        transformed = vec3(w_.x, y_, w_.y); objectNormal = vec3(gn.x, sqrt(max(0.05, 1.0 - dot(gn, gn))), gn.y); }`
      : '',
    vReplace: ring ? [['#include <begin_vertex>', 'vShade = 1.0;']] : [],
    fPars: /* glsl */ `
      ${ring ? 'uniform vec4 uInner;' : ''}
      ${GROUND}
      vec3 gN; float gR, gCav;
      vec4 tall(Uvs u) { return vec4(mix(texture2D(litterN, u.a).b, texture2D(litterN, u.b).b, u.sw), texture2D(mossyN, u.m).b, texture2D(trailN, u.t).b, texture2D(shoreN, u.s).b); }
    `,
    fReplace: [
      ['#include <clipping_planes_fragment>', ring
        ? 'if (vW.x > uInner.x && vW.z > uInner.y && vW.x < uInner.z && vW.z < uInner.w) discard;'
        : 'if (vW.x > uRelief.x && vW.z > uRelief.y && vW.x < uRelief.z && vW.z < uRelief.w) discard;'],
      ['#include <map_fragment>', /* glsl */ `
      {
        vec2 p = vec2(vW.x, -vW.z);
        float dist = distance(vW, uEye);
        vec4 s = texture2D(uSplat, worldUv(vW.xz));
        vec4 nA = texture2D(uNoise, p / 41.0), nB = texture2D(uNoise, p / 7.3), nC = texture2D(uNoise, p / 1.9);
        Uvs u = uvs(vW.xz, nB, nC);
        vec3 lA = texture2D(litterN, u.a).xyz, lB = texture2D(litterN, u.b).xyz;
        lB.xy = ((lB.xy * 2.0 - 1.0) * ROT) * 0.5 + 0.5;
        vec3 n0 = mix(lA, lB, u.sw), n1 = texture2D(mossyN, u.m).xyz, n2 = texture2D(trailN, u.t).xyz, n3 = texture2D(shoreN, u.s).xyz;
        vec4 h = vec4(n0.z, n1.z, n2.z, n3.z);
        vec4 w = blend(s, ${ring ? 'groundAt(vW.xz)' : 'vW.y'}, nB, nC, h);

        vec3 lit = mix(texture2D(litterC, u.a).rgb, texture2D(litterC, u.b).rgb, u.sw) ;
        lit = mix(vec3(dot(lit, vec3(0.30, 0.59, 0.11))), lit, 0.80) * vec3(0.74, 0.72, 0.70);
        vec3 c = lit * w.x + texture2D(mossyC, u.m).rgb * vec3(0.50, 0.66, 0.50) * w.y
               + texture2D(trailC, u.t).rgb * vec3(1.02, 1.0, 1.0) * w.z
               + texture2D(shoreC, u.s).rgb * 0.62 * w.w;
        vec3 n = n0 * w.x + n1 * w.y + n2 * w.z + n3 * w.w;
        float hh = dot(w, h), rise = dot(w, h * RISE);
        gCav = mix(0.62, 1.0, smoothstep(0.12, 0.62, hh));

        c *= mix(0.80, 1.12, nA.g) * mix(0.88, 1.08, nB.r);
        // Damp shoreline, then silt under the water.
        float lap = smoothstep(0.42, 0.05, vW.y + (nB.r - 0.5) * 0.25);
        c = mix(c, c * vec3(0.42, 0.40, 0.37), lap);
        c = mix(c, vec3(0.045, 0.038, 0.024), smoothstep(-0.05, -0.9, vW.y));
        diffuseColor.rgb = c;
        // Flatten the relief as it shrinks below a pixel, or grazing sun turns litter into scales.
        float far = smoothstep(4.0, 26.0, dist);
        gN = vec3(mix(n.xy, vec2(0.5), 0.05 + far * 0.6), n.z);
        // Trodden mud keeps a little shine, wet sand more; neither survives distance.
        gR = mix(mix(0.93, 0.74, w.z * (1.0 - hh)), 0.97, far);
        gR = mix(gR, mix(0.40, 0.8, far), lap * smoothstep(-0.02, 0.05, vW.y));

        ${micro ? /* glsl */ `
        // Leaves and moss throw shadows of their own, far finer than the shadow map can hold.
        if (dist < 9.0) {
          vec2 L = uSunDir.xz / uSunDir.y; float top = 0.0;
          for (int i = 1; i <= 4; i++) {
            float up = 0.004 * float(i * i) * (0.75 + 0.5 * tign(gl_FragCoord.xy + 5.0));
            Uvs v = uvs(vW.xz + L * up, nB, nC);
            top = max(top, dot(w, tall(v) * RISE) - rise - up);
          }
          gSun = 1.0 - 0.85 * smoothstep(0.0, 0.007, top) * smoothstep(9.0, 5.0, dist);
        }` : ''}
      }`],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gR, 0.05, 1.0);'],
      ['#include <normal_fragment_maps>', /* glsl */ `{
        vec3 wn = inverseTransformDirection(normal, viewMatrix);
        vec2 b = (gN.xy * 2.0 - 1.0) * 1.1;
        wn = normalize(vec3(wn.x + b.x, wn.y, wn.z - b.y));
        normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
      }`],
    ],
    ao: 'gCav',
  })
}

/**
 * Nested square grids centred on the walker, each twice as coarse as the one inside it. They snap to the world, so the
 * relief stays put while the grids move over it.
 */
class Relief {
  group = new THREE.Group()
  private rings: { mesh: THREE.Mesh; at: THREE.Vector4; inner: THREE.Vector4 }[] = []
  constructor(world: World, count: number, fine: number, private half: number, micro: boolean) {
    for (let l = 0; l < count; l++) {
      const at = new THREE.Vector4(0, 0, fine * 2 ** l, half)
      const inner = new THREE.Vector4()
      const mat = groundMaterial(world, { at, inner, fine: fine * 0.75 }, micro && l < 3)
      const mesh = new THREE.Mesh(this.grid(half, l > 0), mat)
      mesh.frustumCulled = false
      mesh.receiveShadow = true
      mesh.layers.set(LAYER.DETAIL)
      this.group.add(mesh)
      this.rings.push({ mesh, at, inner })
    }
  }
  private grid(half: number, hollow: boolean) {
    const w = half * 2 + 1
    const pos = new Float32Array(w * w * 3)
    for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) pos.set([i - half, 0, j - half], (j * w + i) * 3)
    const idx: number[] = []
    const hole = half / 2 - 1
    for (let j = 0; j < w - 1; j++)
      for (let i = 0; i < w - 1; i++) {
        const x = i - half
        const z = j - half
        if (hollow && x >= -hole && x + 1 <= hole && z >= -hole && z + 1 <= hole) continue
        const a = j * w + i
        // alternate the diagonal, or slopes pick up a grain
        ;(i + j) & 1 ? idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1) : idx.push(a, a + w, a + w + 1, a, a + w + 1, a + 1)
      }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(pos.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3))
    g.setIndex(idx)
    return g
  }
  update(e: THREE.Vector3) {
    let prev: THREE.Vector4 | null = null
    for (const r of this.rings) {
      const s = r.at.z
      r.at.x = Math.floor(e.x / (2 * s) + 0.5) * 2 * s
      r.at.y = Math.floor(e.z / (2 * s) + 0.5) * 2 * s
      if (prev) r.inner.set(prev.x - prev.z * this.half, prev.y - prev.z * this.half, prev.x + prev.z * this.half, prev.y + prev.z * this.half)
      prev = r.at
    }
    // the plain terrain takes over one cell before the last grid ends, so there is always something underneath
    const m = prev!.z * (this.half - 1)
    U.uRelief.value.set(prev!.x - m, prev!.y - m, prev!.x + m, prev!.y + m)
  }
}

export function Terrain({ world }: { world: World }) {
  const { group, chunks, relief } = useMemo(() => {
    const q = quality()
    const relief = new Relief(world, q.relief, q.relief > 3 ? 0.025 : 0.05, q.relief > 2 ? 96 : 64, q.relief > 2)
    const mat = groundMaterial(world)
    const group = new THREE.Group()
    group.add(relief.group)
    const chunks: { x: number; z: number; lods: (THREE.Mesh | null)[]; cur: number; make: (l: number) => THREE.Mesh }[] = []
    for (let cz = 0; cz < N; cz++)
      for (let cx = 0; cx < N; cx++) {
        chunks.push({
          x: X0 + (cx + 0.5) * (SIZE / N), z: Z0 + (cz + 0.5) * (SIZE / N), lods: [null, null, null], cur: -1,
          make: (l) => {
            const m = new THREE.Mesh(chunk(world, cx, cz, LODS[l]), mat)
            m.receiveShadow = true
            m.castShadow = true
            m.matrixAutoUpdate = false
            group.add(m)
            return m
          },
        })
      }
    return { group, chunks, relief }
  }, [world])

  const last = useMemo(() => new THREE.Vector3(1e6, 0, 0), [])
  useFrame(() => {
    const e = U.uEye.value
    relief.update(e)
    // after a jump, build everything at once; while walking, spread it out
    let built = last.distanceToSquared(e) > 25 ? -1e3 : 0
    last.copy(e)
    for (const c of chunks) {
      const d = Math.max(Math.abs(c.x - e.x), Math.abs(c.z - e.z))
      let l = d < 42 ? 0 : d < 110 ? 1 : 2
      if (l === c.cur) continue
      if (!c.lods[l]) {
        if (c.cur >= 0 && built++ > 1) continue
        c.lods[l] = c.make(l)
      }
      if (c.cur >= 0) c.lods[c.cur]!.visible = false
      c.lods[l]!.visible = true
      c.cur = l
    }
  }, -3)

  return <primitive object={group} />
}
