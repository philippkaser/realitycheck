import { useFrame } from '@react-three/fiber'
import { useMemo } from 'react'
import * as THREE from 'three'
import { lerp, makeNoise, rng } from '../gen/random'
import { patch, type PatchOptions } from '../render/shared'
import { quality } from '../state'
import type { World } from './assets'

/** Triplanar scan with moss settling on whatever faces up. Works on any geometry, UVs or not. */
export const mossy = (world: World, o: { key: string; base: 'rock' | 'oakbark'; scale: number; moss: number; useUv?: boolean }): PatchOptions => ({
  key: `mossy-${o.key}`,
  uniforms: { bC: { value: world.tex[`${o.base}_c`] }, bN: { value: world.tex[`${o.base}_n`] }, mC: { value: world.tex.moss_c }, mN: { value: world.tex.moss_n } },
  vPars: 'varying vec3 vWN; varying vec3 vL; varying vec3 vLN; varying vec2 vU2;',
  vBody: /* glsl */ `
    vU2 = uv;
    vL = transformed; vLN = normal;
    #ifdef USE_INSTANCING
      { mat3 k = mat3(instanceMatrix); vec3 s = vec3(length(k[0]), length(k[1]), length(k[2]));
        vL = transformed * s + instanceMatrix[3].xyz * 0.37; vWN = normalize(k * (normal / (s * s))); }
    #else
      vWN = normalize(mat3(modelMatrix) * normal);
    #endif`,
  fPars: /* glsl */ `
    uniform sampler2D bC, bN, mC, mN; varying vec3 vWN; varying vec3 vL; varying vec3 vLN; varying vec2 vU2; vec3 gWN; float gR; float gGround;
    vec4 tri(sampler2D t, vec3 p, vec3 w) { return texture2D(t, p.zy) * w.x + texture2D(t, p.xz) * w.y + texture2D(t, p.xy) * w.z; }`,
  fReplace: [
    ['#include <map_fragment>', /* glsl */ `
    {
      vec3 N = normalize(vWN);
      vec3 lw = pow(abs(normalize(vLN)), vec3(5.0)); lw /= dot(lw, vec3(1.0));
      vec3 ww = pow(abs(N), vec3(5.0)); ww /= dot(ww, vec3(1.0));
      ${o.useUv
        ? 'vec3 c = texture2D(bC, vU2).rgb; vec3 n = texture2D(bN, vU2).xyz; vec3 d = N; { vec3 e = normalize(cross(N, vec3(0.0, 1.0, 0.0) + 1e-3)); vec2 q = n.xy * 2.0 - 1.0; d = normalize(N + e * q.x * 1.1 + cross(e, N) * q.y * 1.1); }'
        : `vec3 P = vL * ${o.scale.toFixed(3)};
      vec3 c = tri(bC, P, lw).rgb; vec3 n = tri(bN, P, lw).xyz;
      vec2 nx = texture2D(bN, P.zy).xy * 2.0 - 1.0, ny = texture2D(bN, P.xz).xy * 2.0 - 1.0, nz = texture2D(bN, P.xy).xy * 2.0 - 1.0;
      vec3 d = normalize(N + (vec3(0.0, nx.y, nx.x) * lw.x + vec3(ny.x, 0.0, ny.y) * lw.y + vec3(nz.x, nz.y, 0.0) * lw.z) * 1.3);`}
      gR = n.z;
      float ns = texture2D(uNoise, vW.xz * 0.21 + vW.y * 0.13).r, nf = texture2D(uNoise, vW.xz * 1.7 + vW.y).g;
      gGround = vW.y - groundAt(vW.xz);
      float skirt = 1.0 - smoothstep(0.0, 0.42, gGround + (nf - 0.5) * 0.25);
      float m = smoothstep(0.42, 0.72, d.y * 0.62 + ns * 0.55 + (nf - 0.5) * 0.35 + skirt * 0.30 - ${(1 - o.moss).toFixed(2)} * 0.5);
      vec3 mc = tri(mC, vW * 0.62, ww).rgb * vec3(0.40, 0.52, 0.30) * (0.55 + 0.75 * nf);
      vec2 mn = texture2D(mN, vW.xz * 0.62).xy * 2.0 - 1.0;
      c = mix(c * 1.25 * mix(0.7, 1.0, smoothstep(0.0, 0.3, gGround)), mc, m);
      gWN = normalize(mix(d, normalize(N + vec3(mn.x, 0.0, -mn.y) * 0.9 + (nf - 0.5) * 0.35), m));
      gR = mix(gR, 0.95, m);
      // damp line where it meets the lake
      float wet = smoothstep(0.32, 0.05, vW.y);
      c *= mix(1.0, 0.42, wet); gR = mix(gR, 0.36, wet * smoothstep(-0.04, 0.03, vW.y));
      diffuseColor.rgb = c;
    }`],
    ['#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gR, 0.05, 1.0);'],
    ['#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(gWN, 0.0)).xyz);'],
  ],
  ao: 'mix(0.5, 1.0, smoothstep(-0.05, 0.4, gGround))',
})

function logGeometry(seed: number, len: number, rad: number) {
  const { noise } = makeNoise(seed)
  const r = rng(seed)
  const rings = 40
  const sides = 22
  const p: number[] = []
  const n: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  const radius = (t: number, a: number) => rad * lerp(1.12, 0.78, t) * (1 + 0.09 * noise(Math.cos(a) * 1.4 + 5, Math.sin(a) * 1.4 + t * 6) + 0.05 * Math.cos(a * 5 + t * 2))
  for (let i = 0; i <= rings; i++) {
    const t = i / rings
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2
      const rr = radius(t, a)
      // splintered ends
      const jag = (i === 0 ? -1 : i === rings ? 1 : 0) * (0.05 + 0.22 * Math.abs(noise(Math.cos(a) * 3, Math.sin(a) * 3 + i)))
      p.push((t - 0.5) * len + jag, Math.sin(a) * rr + noise(t * 2.2, seed) * 0.09, Math.cos(a) * rr + noise(t * 2, seed + 9.5) * 0.12)
      n.push(0, Math.sin(a), Math.cos(a))
      uv.push((k / sides) * 2, (t * len) / 1.1)
    }
  }
  const w = sides + 1
  for (let i = 0; i < rings; i++)
    for (let k = 0; k < sides; k++) {
      const a = i * w + k
      idx.push(a, a + w, a + 1, a + 1, a + w, a + w + 1)
    }
  // end caps: pale broken heartwood, sunk slightly
  for (const [i, s] of [[0, -1], [rings, 1]] as const) {
    const c = p.length / 3
    const base = i * w
    p.push((i / rings - 0.5) * len - s * 0.06, p[(base + 0) * 3 + 1] * 0 + noise((i / rings) * 2.2, seed) * 0.09, noise((i / rings) * 2, seed + 9.5) * 0.12)
    n.push(s, 0, 0)
    uv.push(0.5, 0.5)
    for (let k = 0; k < sides; k++) s > 0 ? idx.push(c, base + k, base + k + 1) : idx.push(c, base + k + 1, base + k)
  }
  // a couple of snapped limbs
  for (let b = 0; b < 3; b++) {
    const t = lerp(0.25, 0.85, r())
    const a = lerp(0.2, 2.9, r())
    const l = lerp(0.18, 0.7, r())
    const base = p.length / 3
    const cx = (t - 0.5) * len
    for (let i = 0; i <= 3; i++)
      for (let k = 0; k <= 6; k++) {
        const g = (k / 6) * 6.283
        const rr = lerp(0.055, 0.02, i / 3)
        const out = rad * 0.7 + (i / 3) * l
        p.push(cx + Math.cos(g) * rr + i * 0.05, Math.sin(a) * out + Math.sin(g) * rr * Math.abs(Math.cos(a)), Math.cos(a) * out + Math.sin(g) * rr * Math.sin(a))
        n.push(Math.cos(g), Math.sin(g) * Math.abs(Math.cos(a)), Math.sin(g) * Math.sin(a))
        uv.push(k / 9, i * 0.2)
      }
    for (let i = 0; i < 3; i++)
      for (let k = 0; k < 6; k++) {
        const q = base + i * 7 + k
        idx.push(q, q + 7, q + 1, q + 1, q + 7, q + 8)
      }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geo.setIndex(idx)
  return geo
}

export function Rocks({ world }: { world: World }) {
  const { group, buckets } = useMemo(() => {
    const q = quality()
    const g = new THREE.Group()
    for (const n of ['rock_c', 'rock_n', 'moss_c', 'moss_n', 'litter_c', 'litter_n', 'maple_c', 'maple_n', 'needles_c', 'needles_n', 'oakbark_c', 'oakbark_n', 'planks_c', 'planks_n'] as const) world.tex[n].anisotropy = q.anisotropy
    const mat = patch(new THREE.MeshStandardMaterial(), mossy(world, { key: 'rock', base: 'rock', scale: 0.55, moss: 0.75 }))
    const M = new THREE.Matrix4()
    const P = new THREE.Vector3()
    const S = new THREE.Vector3()

    // Three silhouettes from one scan: as found, rolled onto its side, and standing.
    const turn = [new THREE.Euler(-0.4, 0, 0), new THREE.Euler(1.35, 0.4, 0), new THREE.Euler(0.3, 0, 1.5)]
    const { boulders } = world.layout
    // Bucket by 40 m squares so whole clusters are frustum-culled, and swap to simpler meshes together.
    const squares = new Map<string, typeof boulders>()
    for (const b of boulders) {
      const big = b.s.x > 0.55 ? 0 : 1
      const key = `${Math.floor(b.x / 40)}|${Math.floor(b.z / 40)}|${b.kind}|${big}`
      const list = squares.get(key)
      if (list) list.push(b)
      else squares.set(key, [b])
    }
    const shapes = turn.map((e) => world.rocks.map((r) => r.clone().applyMatrix4(M.makeRotationFromEuler(e))))
    const buckets: { near: THREE.InstancedMesh; far: THREE.InstancedMesh; at: THREE.Sphere; swap: number; gone: number }[] = []
    for (const [key, list] of squares) {
      const [, , kind, big] = key.split('|').map(Number)
      const make = (geo: THREE.BufferGeometry) => {
        const m = new THREE.InstancedMesh(geo, mat, list.length)
        list.forEach((b, i) => m.setMatrixAt(i, M.compose(P.set(b.x, b.y, b.z), b.q, S.copy(b.s))))
        m.castShadow = m.receiveShadow = true
        m.computeBoundingSphere()
        g.add(m)
        return m
      }
      const near = make(shapes[kind][big])
      const far = make(shapes[kind][big + 1])
      buckets.push({ near, far, at: near.boundingSphere!, swap: (big ? 16 : 30) * q.lod, gone: big ? 70 : 200 })
    }

    const bark = patch(new THREE.MeshStandardMaterial(), mossy(world, { key: 'log', base: 'oakbark', scale: 1, moss: 0.95, useUv: true }))
    world.layout.logs.forEach((l, i) => {
      const m = new THREE.Mesh(logGeometry(500 + i, l.len, l.r), bark)
      m.position.set(l.x, l.y, l.z)
      m.rotation.set(0, l.yaw, l.pitch, 'YXZ')
      m.castShadow = m.receiveShadow = true
      g.add(m)
    })
    return { group: g, buckets }
  }, [world])
  useFrame(({ camera }) => {
    for (const b of buckets) {
      const d = b.at.distanceToPoint(camera.position)
      b.near.visible = d < b.swap
      b.far.visible = d >= b.swap && d < b.gone
    }
  }, -3)
  return <primitive object={group} />
}
