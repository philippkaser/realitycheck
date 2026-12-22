import { useFrame } from '@react-three/fiber'
import { useMemo } from 'react'
import * as THREE from 'three'
import { patch, U } from '../render/shared'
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

export function groundMaterial(world: World) {
  const t = world.tex
  const uniforms: Record<string, THREE.IUniform> = {}
  const names = ['litter', 'maple', 'needles', 'moss', 'rock'] as const
  for (const n of names) {
    uniforms[`${n}C`] = { value: t[`${n}_c`] }
    uniforms[`${n}N`] = { value: t[`${n}_n`] }
  }
  return patch(new THREE.MeshStandardMaterial({ roughness: 1 }), {
    key: 'ground',
    uniforms,
    fPars: /* glsl */ `
      uniform sampler2D ${names.flatMap((n) => [`${n}C`, `${n}N`]).join(', ')};
      vec3 gN; float gR;
      const mat2 ROT = mat2(0.809, 0.588, -0.588, 0.809);
      struct Layer { vec3 c; vec3 n; };
      Layer pick(sampler2D c, sampler2D n, vec2 uv) { return Layer(texture2D(c, uv).rgb, texture2D(n, uv).rgb); }
    `,
    fReplace: [
      ['#include <map_fragment>', /* glsl */ `
      {
        vec2 p = vec2(vW.x, -vW.z);
        vec4 s = texture2D(uSplat, worldUv(vW.xz));
        vec4 nA = texture2D(uNoise, p / 41.0), nB = texture2D(uNoise, p / 7.3), nC = texture2D(uNoise, p / 1.9);
        vec3 gn = texture2D(uGroundN, worldUv(vW.xz)).xyz;
        float slope = length(gn.xy * 2.0 - 1.0);

        // Leaf litter, sampled at two orientations and swapped by noise so the photograph never visibly repeats.
        float sw = smoothstep(0.42, 0.58, nB.r * 0.7 + nC.g * 0.3);
        Layer L1 = pick(litterC, litterN, p / 2.6);
        Layer L2 = pick(litterC, litterN, ROT * p / 2.9 + 0.37);
        L2.n.xy = ((L2.n.xy * 2.0 - 1.0) * ROT) * 0.5 + 0.5;
        Layer litter = Layer(mix(L1.c, L2.c, sw), mix(L1.n, L2.n, sw));
        Layer gold = pick(mapleC, mapleN, ROT * p / 2.7 + 0.11);
        gold.n.xy = ((gold.n.xy * 2.0 - 1.0) * ROT) * 0.5 + 0.5;
        Layer trail = pick(needlesC, needlesN, p / 2.1);
        trail.c *= vec3(0.50, 0.44, 0.40);
        { // leaves trodden into the trail: lift whole leaves out of the litter photo by brightness
          float k = smoothstep(0.17, 0.30, dot(L2.c, vec3(0.6, 0.35, 0.05))) * smoothstep(0.42, 0.66, nB.g * 0.6 + nC.r * 0.45);
          trail.c = mix(trail.c * mix(0.75, 1.1, nC.g), L2.c * 0.85, k); trail.n = mix(trail.n, L2.n, k); }
        Layer moss = pick(mossC, mossN, p / 3.4);
        moss.c *= vec3(0.62, 0.70, 0.46) * mix(0.7, 1.35, nC.g);
        { // and a few leaves lying on the moss
          float k = smoothstep(0.16, 0.27, dot(L1.c, vec3(0.6, 0.35, 0.05))) * smoothstep(0.40, 0.62, nB.b * 0.5 + nC.r * 0.5);
          moss.c = mix(moss.c, L1.c * 0.9, k); moss.n = mix(moss.n, L1.n, k); }
        Layer rock = pick(rockC, rockN, p / 3.1);

        vec4 h = vec4(dot(litter.c, vec3(0.6)), dot(gold.c, vec3(0.5)), dot(trail.c, vec3(1.2)), dot(moss.c, vec3(1.3)));
        vec4 w;
        w.z = smoothstep(0.32, 0.86, s.r + (nB.r - 0.5) * 0.75 + (nC.g - 0.5) * 0.45);
        w.w = smoothstep(0.50, 0.86, s.g + (nB.g - 0.5) * 0.6 + (nC.r - 0.5) * 0.22) * (1.0 - w.z) * 0.9;
        w.y = smoothstep(0.50, 0.62, nA.r + (nB.g - 0.5) * 0.35) * (1.0 - w.z) * (1.0 - w.w);
        w.x = max(1.0 - w.y - w.z - w.w, 0.0);
        w = max(w * 1.6 + h * step(0.004, w) - 0.55 * max(max(w.x * 1.6 + h.x, w.y * 1.6 + h.y), max(w.z * 1.6 + h.z, w.w * 1.6 + h.w)), 0.0);
        w = w * w; w /= dot(w, vec4(1.0));

        vec3 c = litter.c * w.x + gold.c * w.y + trail.c * w.z + moss.c * w.w;
        vec3 n = litter.n * w.x + gold.n * w.y + trail.n * w.z + moss.n * w.w;
        float rk = smoothstep(0.50, 0.68, slope + (nB.b - 0.5) * 0.25);
        c = mix(c, rock.c * 0.8, rk); n = mix(n, rock.n, rk);

        c *= mix(0.78, 1.16, nA.g) * mix(0.86, 1.1, nB.r);
        // Damp shoreline, then silt under the water.
        float wet = smoothstep(0.55, 0.05, vW.y + (nB.r - 0.5) * 0.3);
        c = mix(c, c * vec3(0.40, 0.37, 0.34), wet);
        c = mix(c, vec3(0.045, 0.038, 0.024), smoothstep(-0.05, -0.9, vW.y));
        diffuseColor.rgb = c * 0.92;
        // Flatten the relief as it shrinks below a pixel, or grazing sun turns litter into scales.
        float far = smoothstep(3.0, 22.0, distance(vW, uEye));
        gN = vec3(mix(n.xy, vec2(0.5), 0.25 + far * 0.6), n.b);
        // Wet sand shines; the lake bed does not, and neither does a shoreline too far away to resolve its grain.
        gR = mix(mix(max(n.b, 0.78), 0.97, far), mix(0.42, 0.8, far), wet * smoothstep(-0.02, 0.05, vW.y));
      }`],
      ['#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gR, 0.05, 1.0);'],
      ['#include <normal_fragment_maps>', /* glsl */ `{
        vec3 wn = inverseTransformDirection(normal, viewMatrix);
        vec2 b = (gN.xy * 2.0 - 1.0) * 1.15;
        wn = normalize(vec3(wn.x + b.x, wn.y, wn.z - b.y));
        normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
      }`],
    ],
  })
}

export function Terrain({ world }: { world: World }) {
  const { group, chunks } = useMemo(() => {
    const mat = groundMaterial(world)
    const group = new THREE.Group()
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
    return { group, chunks }
  }, [world])

  const last = useMemo(() => new THREE.Vector3(1e6, 0, 0), [])
  useFrame(() => {
    const e = U.uEye.value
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
