import * as THREE from 'three'
import { SPECIES } from './species'
import { COMMON, U } from '../render/shared'
import type { TexName, World } from './assets'

export const VIEWS = 8
const CW = 256
const CH = 512

export type Impostors = { color: THREE.Texture; normal: THREE.Texture; size: { w: number; h: number }[]; rows: number }

/** Photographs every tree species from eight sides into an albedo atlas and a normal/occlusion atlas. */
export function bakeImpostors(gl: THREE.WebGLRenderer, world: World): Impostors {
  const rows = world.trees.length
  const make = () => {
    const rt = new THREE.WebGLRenderTarget(CW * VIEWS, CH * rows, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, samples: 4 })
    rt.texture.anisotropy = 4
    return rt
  }
  const targets = [make(), make()]
  const mat = (map: TexName, leaf: boolean, bark?: TexName) =>
    new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: { ...U, map: { value: world.tex[map] }, bark: { value: world.tex[bark ?? map] }, uMode: mode },
      vertexShader: /* glsl */ `
        attribute vec4 aTree; varying vec2 vUv; varying vec3 vN, vL; varying vec2 vA;
        void main() { vUv = uv; vL = position; vN = normalMatrix * normal; vA = aTree.zw; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        ${COMMON}
        uniform sampler2D map, bark; uniform float uMode; varying vec2 vUv; varying vec3 vN, vL; varying vec2 vA;
        void main() {
          vec4 c = texture2D(map, vUv);
          ${bark ? 'c.rgb = mix(c.rgb, texture2D(bark, vL.xy * vec2(1.4, 0.7)).rgb, vA.y);' : ''}
          if (${leaf ? 'c.a < 0.35' : 'false'}) discard;
          vec3 n = normalize(vN) ${leaf ? '' : '* (gl_FrontFacing ? 1.0 : -1.0)'};
          if (n.z < 0.0) n.z = 0.05;
          n = normalize(n);
          // colour is stored in sqrt space to keep the dark greens out of 8-bit trouble
          gl_FragColor = uMode < 0.5 ? vec4(sqrt(c.rgb), 1.0) : vec4(n.xy * 0.5 + 0.5, vA.x, ${leaf ? '1.0' : '0.0'});
        }`,
    })
  const mode = { value: 0 }
  const cam = new THREE.OrthographicCamera(-1, 1, 1, 0, 0.1, 100)
  const scene = new THREE.Scene()
  const size: Impostors['size'] = []
  const prev = { rt: gl.getRenderTarget(), color: gl.getClearColor(new THREE.Color()), alpha: gl.getClearAlpha(), auto: gl.autoClear }
  gl.autoClear = false

  // Fill with typical foliage colours first so mip levels never bleed towards black.
  for (const [i, rt] of targets.entries()) {
    gl.setRenderTarget(rt)
    gl.setClearColor(i ? new THREE.Color(0.5, 0.5, 0.6) : new THREE.Color(0.24, 0.27, 0.15), 0)
    gl.clear()
  }
  const junk: { dispose(): void }[] = []
  world.trees.forEach((tree, row) => {
    const spec = SPECIES[row]
    const { wood, trunk, leaf } = tree.lods[1]
    const h = tree.height * 1.03
    const w = Math.max(tree.spread * 2.04, 1.5)
    size.push({ w, h })
    cam.left = -w / 2
    cam.right = w / 2
    cam.top = h
    cam.bottom = 0
    cam.updateProjectionMatrix()
    const mats = [mat(spec.bark, false)]
    scene.clear()
    scene.add(new THREE.Mesh(wood, mats[0]))
    if (trunk && spec.trunk) scene.add(new THREE.Mesh(trunk, (mats[mats.length] = mat(spec.trunk, false, spec.bark))))
    if (leaf && spec.twig) scene.add(new THREE.Mesh(leaf, (mats[mats.length] = mat(spec.twig, true))))
    junk.push(...mats)
    for (let view = 0; view < VIEWS; view++) {
      const a = (view / VIEWS) * Math.PI * 2
      cam.position.set(Math.sin(a) * 40, 0, Math.cos(a) * 40)
      cam.lookAt(0, 0, 0)
      cam.updateMatrixWorld()
      for (const [i, rt] of targets.entries()) {
        mode.value = i
        rt.viewport.set(view * CW, row * CH, CW, CH)
        rt.scissor.set(view * CW, row * CH, CW, CH)
        rt.scissorTest = true
        gl.setRenderTarget(rt)
        gl.clearDepth()
        gl.render(scene, cam)
      }
    }
  })
  gl.setRenderTarget(prev.rt)
  gl.setClearColor(prev.color, prev.alpha)
  gl.autoClear = prev.auto
  junk.forEach((j) => j.dispose())
  return { color: targets[0].texture, normal: targets[1].texture, size, rows }
}
