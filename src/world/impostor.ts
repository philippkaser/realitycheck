import * as THREE from 'three'
import { COMMON, U } from '../render/shared'
import type { TexName, World } from './assets'
import { SPECIES } from './species'

export const VIEWS = 8
const CW = 256
const CH = 512
/** each cell is photographed this many times larger, then averaged down: alpha becomes true coverage */
const OVER = 4

export type Impostors = { color: THREE.Texture; normal: THREE.Texture; size: { w: number; h: number }[]; rows: number }

const target = (w: number, h: number) =>
  new THREE.WebGLRenderTarget(w, h, { count: 2, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter })
const OUT = 'layout(location = 0) out highp vec4 oColor; layout(location = 1) out highp vec4 oNormal;'

/**
 * Photographs every tree species from eight sides, using the nearest and fullest model, into one atlas of colour and
 * coverage and one of normal, open sky and "is it leaf".
 */
export function bakeImpostors(gl: THREE.WebGLRenderer, world: World): Impostors {
  const rows = world.trees.length
  const atlas = target(CW * VIEWS, CH * rows)
  const cell = target(CW * OVER, CH * OVER)
  for (const t of atlas.textures) {
    t.anisotropy = 4
    t.mipmapsAutoUpdate = false
  }
  const mat = (map: TexName, kind: 'solid' | 'cutout' | 'needles', bark?: TexName) =>
    new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      glslVersion: THREE.GLSL3,
      uniforms: { ...U, map: { value: world.tex[map] }, bark: { value: world.tex[bark ?? map] } },
      vertexShader: /* glsl */ `
        in vec4 aTree; out vec2 vUv; out vec3 vN, vL; out vec2 vA;
        void main() { vUv = uv; vL = position; vN = normalMatrix * normal; vA = aTree.zw; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        ${OUT}
        ${COMMON}
        uniform sampler2D map, bark; in vec2 vUv; in vec3 vN, vL; in vec2 vA;
        void main() {
          vec4 c = texture(map, vUv, ${kind === 'cutout' ? '-1.0' : '0.0'});
          ${bark ? 'c.rgb = mix(c.rgb, texture(bark, vL.xy * vec2(1.4, 0.7)).rgb, vA.y);' : ''}
          ${kind === 'cutout' ? 'if (c.a < 0.45) discard;' : ''}
          vec3 n = normalize(vN) ${kind === 'solid' ? '* (gl_FrontFacing ? 1.0 : -1.0)' : ''};
          if (n.z < 0.0) n.z = 0.05;
          n = normalize(n);
          // colour is stored in sqrt space to keep the dark greens out of 8-bit trouble
          oColor = vec4(sqrt(c.rgb), 1.0);
          oNormal = vec4(n.xy * 0.5 + 0.5, vA.x, ${kind === 'solid' ? '0.0' : '1.0'});
        }`,
    })
  // Averages a cell down. What is not covered gets typical foliage colours, so mip levels never bleed towards black.
  const shrink = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false,
    uniforms: { tC: { value: cell.textures[0] }, tN: { value: cell.textures[1] } },
    vertexShader: 'out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      ${OUT}
      uniform sampler2D tC, tN; in vec2 vUv;
      void main() {
        vec4 c = textureLod(tC, vUv, ${Math.log2(OVER).toFixed(1)}), n = textureLod(tN, vUv, ${Math.log2(OVER).toFixed(1)});
        bool any_ = c.a > 0.01;
        oColor = vec4(any_ ? c.rgb / c.a : vec3(0.24, 0.27, 0.15), c.a);
        oNormal = any_ ? n / c.a : vec4(0.5, 0.5, 0.6, 1.0);
      }`,
  })
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), shrink)
  quad.frustumCulled = false
  const flat = new THREE.Scene().add(quad)

  const cam = new THREE.OrthographicCamera(-1, 1, 1, 0, 0.1, 100)
  const scene = new THREE.Scene()
  const size: Impostors['size'] = []
  const prev = { rt: gl.getRenderTarget(), color: gl.getClearColor(new THREE.Color()), alpha: gl.getClearAlpha(), auto: gl.autoClear }
  gl.autoClear = false
  gl.setClearColor(0x000000, 0)

  const junk: { dispose(): void }[] = [cell, shrink, quad.geometry]
  world.trees.forEach((tree, row) => {
    const spec = SPECIES[row]
    const { wood, trunk, leaf } = tree.lods[0]
    const h = tree.height * 1.03
    const w = Math.max(tree.spread * 2.04, 1.5)
    size.push({ w, h })
    cam.left = -w / 2
    cam.right = w / 2
    cam.top = h
    cam.bottom = 0
    cam.updateProjectionMatrix()
    const mats = [mat(spec.bark, 'solid')]
    scene.clear()
    scene.add(new THREE.Mesh(wood, mats[0]))
    if (trunk && spec.trunk) scene.add(new THREE.Mesh(trunk, (mats[mats.length] = mat(spec.trunk, 'solid', spec.bark))))
    if (leaf && spec.twig) scene.add(new THREE.Mesh(leaf, (mats[mats.length] = mat(spec.twig, spec.needles ? 'needles' : 'cutout'))))
    junk.push(...mats)
    for (let view = 0; view < VIEWS; view++) {
      const a = (view / VIEWS) * Math.PI * 2
      cam.position.set(Math.sin(a) * 40, 0, Math.cos(a) * 40)
      cam.lookAt(0, 0, 0)
      cam.updateMatrixWorld()
      gl.setRenderTarget(cell)
      gl.clear()
      gl.render(scene, cam)
      atlas.viewport.set(view * CW, row * CH, CW, CH)
      if (row === rows - 1 && view === VIEWS - 1) for (const t of atlas.textures) t.mipmapsAutoUpdate = true // all in: build the mip levels once
      gl.setRenderTarget(atlas)
      gl.render(flat, cam)
    }
  })
  gl.setRenderTarget(prev.rt)
  gl.setClearColor(prev.color, prev.alpha)
  gl.autoClear = prev.auto
  junk.forEach((j) => j.dispose())
  return { color: atlas.textures[0], normal: atlas.textures[1], size, rows }
}
