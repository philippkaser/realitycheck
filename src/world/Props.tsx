import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { audio } from '../audio/audio'
import { damp, lerp } from '../gen/random'
import { MIRROR, PlanarReflector } from '../render/PlanarReflector'
import { COMMON, FOG, patch, U, type PatchOptions } from '../render/shared'
import { quality, useGame } from '../state'
import { complete, say } from '../story/director'
import { LINES, SIGN_FACES } from '../story/script'
import type { World } from './assets'
import { registerInteractable } from './interact'
import { CABIN, PIER, SPOTS } from './layout'
import { board, jitter, merge, pole, textTexture } from './wood'

const plainAO: PatchOptions = { key: 'prop', ao: '1.0' }
const woodPatch = (key: string, tint: string, moss = 0): PatchOptions => ({
  key: `wood-${key}`, packed: true,
  fReplace: [['#include <map_fragment>', /* glsl */ `
    diffuseColor.rgb *= texture2D(map, vMapUv).rgb * ${tint};
    { float n_ = texture2D(uNoise, vW.xz * 0.9 + vW.y * 0.7).r;
      diffuseColor.rgb *= 0.72 + 0.5 * n_;
      float g_ = smoothstep(0.5, 0.0, vW.y - groundAt(vW.xz));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.075, 0.085, 0.03), clamp(g_ * 0.6 + ${moss.toFixed(2)} * smoothstep(0.45, 0.8, n_), 0.0, 0.85)); }`]],
  ao: 'mix(0.5, 1.0, smoothstep(0.0, 0.5, vW.y - groundAt(vW.xz) + step(groundAt(vW.xz), 0.0)))',
})

function useMaterials(world: World) {
  return useMemo(() => {
    const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(o)
    const wood = (key: string, tint: string, moss = 0) =>
      patch(std({ map: world.tex.planks_c, normalMap: world.tex.planks_n, normalScale: new THREE.Vector2(1.2, 1.2) }), woodPatch(key, tint, moss))
    return {
      grey: wood('grey', 'vec3(0.62, 0.60, 0.58)', 0.25),
      warm: wood('warm', 'vec3(0.62, 0.50, 0.40)'),
      siding: patch(std({ map: world.tex.siding_c, normalMap: world.tex.siding_n }), { ...woodPatch('siding', 'vec3(0.62, 0.58, 0.54)', 0.25), packed: true }),
      gilt: patch(std({ map: world.tex.gilt_c, normalMap: world.tex.gilt_n, metalness: 0.75 }), { ...plainAO, key: 'gilt', packed: true }),
      paint: patch(std({ map: world.tex.chair_c, normalMap: world.tex.chair_n }), { ...plainAO, key: 'paint', packed: true }),
      dark: wood('dark', 'vec3(0.20, 0.17, 0.15)', 0.55),
      metal: patch(std({ color: 0x2a2723, metalness: 0.85, roughness: 0.48 }), plainAO),
      brass: patch(std({ color: 0x8a6a34, metalness: 1, roughness: 0.34 }), plainAO),
      enamel: patch(std({ color: 0xcfc6ae, roughness: 0.32 }), plainAO),
      black: patch(std({ color: 0x0b0a09, roughness: 0.5 }), plainAO),
      stone: patch(std({ map: world.tex.stonewall_c }), {
        key: 'chimney', vPars: 'varying vec3 vN3, vP3;', vBody: 'vN3 = normal; vP3 = position;', fPars: 'varying vec3 vN3, vP3;', ao: '0.9',
        fReplace: [['#include <map_fragment>', '{ vec3 k = pow(abs(normalize(vN3)), vec3(5.0)); k /= k.x + k.y + k.z; vec3 p = vP3 / 1.6; diffuseColor.rgb = texture2D(map, p.zy).rgb * k.x + texture2D(map, p.xz).rgb * k.y + texture2D(map, p.xy).rgb * k.z; }']],
      }),
    }
  }, [world])
}
type Mats = ReturnType<typeof useMaterials>

const shadowed = <T extends THREE.Object3D>(o: T) => {
  o.traverse((m) => {
    if (m instanceof THREE.Mesh) m.castShadow = m.receiveShadow = true
  })
  return o
}
const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => shadowed(new THREE.Mesh(g, m))

const frustum = new THREE.Frustum()
const m4 = new THREE.Matrix4()
const sph = new THREE.Sphere()
const tmp = new THREE.Vector3()

/** Is this spot on screen, and near enough that the player is really looking at it? */
function watched(camera: THREE.Camera, at: THREE.Vector3, radius: number, within: number) {
  if (camera.position.distanceTo(at) > within) return false
  frustum.setFromProjectionMatrix(m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
  return frustum.intersectsSphere(sph.set(at, radius))
}

const glances: Record<string, { dwell: number; gone: number; seen: number; looking: boolean }> = {}

/** Tracks look / look away / look back. */
function useGlance(key: string, at: THREE.Vector3, radius: number, within: number, on: { look: (nth: number) => void; away: () => void }) {
  const s = (glances[key] ??= { dwell: 0, gone: 1, seen: 0, looking: false })
  useFrame(({ camera }, dt) => {
    if (useGame.getState().phase !== 'walking') return
    const w = watched(camera, at, radius, within)
    s.dwell = w ? s.dwell + dt : 0
    s.gone = w ? 0 : s.gone + dt
    if (!s.looking && s.dwell > 0.7) {
      s.looking = true
      on.look(++s.seen)
    }
    if (s.looking && s.gone > 0.25) {
      s.looking = false
      on.away()
    }
  })
}

function Sign({ world, mats }: { world: World; mats: Mats }) {
  const { group, at, text } = useMemo(() => {
    const { x, z, yaw } = SPOTS.sign
    const group = new THREE.Group()
    group.position.set(x, world.layout.heightAt(x, z), z)
    group.rotation.y = yaw
    group.add(
      mesh(merge([
        board(0.095, 2.2, 0.095, { at: [-0.42, 0.75, 0], rot: [0.02, 0, 0.018] }), board(0.095, 2.12, 0.095, { at: [0.42, 0.72, 0], rot: [-0.015, 0, -0.012] }),
        board(1.18, 0.215, 0.034, { at: [0, 1.62, 0.066], rot: [0, 0, 0.012], warp: 0.006 }),
        board(1.2, 0.215, 0.034, { at: [0.012, 1.395, 0.068], rot: [0, 0, -0.006], warp: -0.005 }),
        board(1.17, 0.215, 0.034, { at: [-0.01, 1.17, 0.066], rot: [0, 0, 0.005] }),
      ]), mats.warm),
    )
    const nails: THREE.BufferGeometry[] = []
    for (const sx of [-0.42, 0.42]) for (const y of [1.17, 1.395, 1.62]) nails.push(new THREE.SphereGeometry(0.008, 8, 6).scale(1, 1, 0.5).translate(sx, y + 0.05, 0.088).toNonIndexed())
    group.add(mesh(merge(nails), mats.metal))
    const draw = (lines: string[]) => (c: CanvasRenderingContext2D) => {
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      const three = lines.length > 2
      lines.forEach((l, i) => {
        c.font = `700 ${three ? 118 : i ? 118 : 190}px "Libre Caslon Text", Georgia, serif`
        const y = three ? 118 + i * 138 : i ? 372 : 172
        // routed and burnt: a dark cut with a lighter lower lip
        c.fillStyle = 'rgba(214,178,132,0.35)'
        c.fillText(l, 512 + 2, y + 4)
        c.fillStyle = 'rgba(20,12,7,0.93)'
        c.fillText(l, 512, y)
      })
      c.globalCompositeOperation = 'destination-out'
      for (let i = 0; i < 900; i++) {
        c.fillStyle = `rgba(0,0,0,${Math.random() * 0.5})`
        c.fillRect(Math.random() * 1024, Math.random() * 512, Math.random() * 46, 1.4)
      }
      c.globalCompositeOperation = 'source-over'
    }
    const text = textTexture(1024, 512, draw(SIGN_FACES[0]))
    const decal = new THREE.Mesh(new THREE.PlaneGeometry(1.12, 0.56), patch(new THREE.MeshStandardMaterial({ map: text.texture, transparent: true, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2, depthWrite: false }), { key: 'decal' }))
    decal.position.set(0, 1.4, 0.0885)
    decal.receiveShadow = true
    group.add(decal)
    void document.fonts?.load('700 100px "Libre Caslon Text"').then(() => text.redraw(draw(SIGN_FACES[0])))
    return { group, at: new THREE.Vector3(x, world.layout.heightAt(x, z) + 1.4, z), text: { set: (i: number) => text.redraw(draw(SIGN_FACES[i % SIGN_FACES.length])) } }
  }, [world, mats])
  const face = useMemo(() => ({ i: 0 }), [])
  useGlance('sign', at, 0.5, 6.5, {
    look: (n) => {
      if (n === 1) say(LINES.signFirst)
      else if (n === 2) {
        say(LINES.signAgain)
        complete('read')
      }
    },
    away: () => text.set(++face.i),
  })
  return <primitive object={group} />
}

function Clock({ world, mats }: { world: World; mats: Mats }) {
  const { group, at, hands } = useMemo(() => {
    const { x, z } = SPOTS.clock
    const y = world.layout.heightAt(x, z)
    const group = new THREE.Group()
    // Hung on the trail side of the pine, facing the walker coming from the trailhead.
    group.position.set(x + 0.02, y + 1.78, z + 0.965)
    group.rotation.set(-0.03, -0.12, 0.05)
    const R = 0.2
    const rim = new THREE.LatheGeometry([[0, -0.07], [R + 0.012, -0.07], [R + 0.03, -0.05], [R + 0.032, 0.0], [R + 0.022, 0.022], [R + 0.004, 0.026], [R - 0.006, 0.012], [R - 0.008, -0.01]].map(([a, b]) => new THREE.Vector2(a, b)), 64)
    rim.rotateX(Math.PI / 2)
    group.add(mesh(rim, mats.brass))
    const dial = textTexture(1024, 1024, (c) => {
      const g = c.createRadialGradient(512, 470, 60, 512, 512, 520)
      g.addColorStop(0, '#e9e0c8')
      g.addColorStop(0.75, '#d9cba8')
      g.addColorStop(1, '#a58f63')
      c.fillStyle = g
      c.fillRect(0, 0, 1024, 1024)
      for (let i = 0; i < 260; i++) {
        c.fillStyle = `rgba(96,64,28,${Math.random() * 0.09})`
        c.beginPath()
        c.arc(Math.random() * 1024, Math.random() * 1024, Math.random() ** 3 * 34 + 1, 0, 7)
        c.fill()
      }
      c.translate(512, 512)
      c.fillStyle = c.strokeStyle = '#1d1710'
      for (let i = 0; i < 60; i++) {
        c.save()
        c.rotate((i / 60) * Math.PI * 2)
        c.fillRect(i % 5 ? -2.5 : -6, -486, i % 5 ? 5 : 12, i % 5 ? 20 : 38)
        c.restore()
      }
      c.textAlign = 'center'
      c.textBaseline = 'middle'
      c.font = '92px "Libre Caslon Text", Georgia, serif'
      ;['XII', 'I', 'II', 'III', 'IIII', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'].forEach((t, i) => {
        const a = (i / 12) * Math.PI * 2
        c.save()
        c.translate(Math.sin(a) * 375, -Math.cos(a) * 375)
        c.rotate(a)
        c.fillText(t, 0, 0)
        c.restore()
      })
      c.setTransform(1, 0, 0, 1, 0, 0)
    })
    const face = new THREE.Mesh(new THREE.CircleGeometry(R, 64), patch(new THREE.MeshStandardMaterial({ map: dial.texture, roughness: 0.7 }), { key: 'dial' }))
    face.position.z = -0.008
    face.receiveShadow = true
    group.add(face)
    const hand = (len: number, w: number, zz: number) => {
      const s = new THREE.Shape()
      s.moveTo(-w * 0.6, -len * 0.16)
      s.lineTo(w * 0.6, -len * 0.16)
      s.lineTo(w, len * 0.55)
      s.lineTo(0, len)
      s.lineTo(-w, len * 0.55)
      const h = mesh(new THREE.ExtrudeGeometry(s, { depth: 0.0015, bevelEnabled: false }), mats.black)
      h.position.z = zz
      group.add(h)
      return h
    }
    const hands = { h: hand(0.105, 0.0065, -0.002), m: hand(0.16, 0.0045, 0.002), s: hand(0.17, 0.0014, 0.006), t: 10 * 3600 + 9 * 60 }
    group.add(mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.02, 20).rotateX(Math.PI / 2), mats.brass))
    const glass = new THREE.Mesh(new THREE.SphereGeometry(0.62, 40, 12, 0, 6.283, 0, 0.322).rotateX(Math.PI / 2).translate(0, 0, -0.575), new THREE.MeshPhysicalMaterial({ transparent: true, opacity: 0.09, roughness: 0.05, color: 0xffffff, envMapIntensity: 2.2 }))
    group.add(glass)
    // hanger nailed into the bark
    group.add(mesh(board(0.05, 0.05, 0.2, { at: [0, 0.02, -0.16] }), mats.grey))
    return { group, hands, at: group.position.clone() }
  }, [world, mats])

  useFrame((_, dt) => {
    hands.t += dt
    const s = Math.floor(hands.t)
    const f = Math.min((hands.t - s) * 9, 1)
    hands.s.rotation.z = -((s - 1 + f + Math.sin(f * 9) * 0.12 * (1 - f)) / 60) * Math.PI * 2
    hands.m.rotation.z = -((hands.t / 3600) % 1) * Math.PI * 2
    hands.h.rotation.z = -((hands.t / 43200) % 1) * Math.PI * 2
  })
  useGlance('clock', at, 0.25, 6.5, {
    look: (n) => {
      if (n === 1) say(LINES.clockFirst)
      else if (n === 2) {
        say(LINES.clockAgain)
        complete('clock')
      }
    },
    away: () => {
      hands.t = (hands.t + 3600 * lerp(2.2, 9.4, Math.random())) % 43200
    },
  })
  return <primitive object={group} />
}

function Mirror({ world, mats }: { world: World; mats: Mats }) {
  const q = quality()
  const { group, glass, reflector, at } = useMemo(() => {
    const { x, z } = SPOTS.mirror
    const group = new THREE.Group()
    group.position.set(x, world.layout.heightAt(x, z) - 0.02, z)
    group.rotation.set(-0.13, SPOTS.mirror.yaw, 0.02, 'YXZ')
    // A hall mirror, scanned, gilt gone dull; enlarged until you could step into it.
    const K = 2.3
    const W = 0.438 * K
    const H = 0.714 * K
    const frame = mesh(world.packs.props.mirror_frame, mats.gilt)
    frame.scale.setScalar(K)
    group.add(frame)
    const reflector = new PlanarReflector(q.msaa ? 4 : 0)
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...U, ...reflector.uniforms },
      vertexShader: 'varying vec3 vW; varying vec2 vUv; void main() { vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: /* glsl */ `
        ${COMMON} ${FOG} ${MIRROR} varying vec3 vW; varying vec2 vUv;
        void main() {
          vec4 m = uMirrorMat * vec4(vW, 1.0);
          float n = texture2D(uNoise, vUv * vec2(1.0, 2.4) * 1.3).r, f = texture2D(uNoise, vUv * vec2(3.0, 7.0)).g;
          vec3 c = mirrored(m.xy / m.w + (vec2(n, f) - 0.5) * 0.0035, vW) * vec3(0.86, 0.89, 0.86);
          // foxing: old silvering failing from the edges in
          vec2 e = min(vUv, 1.0 - vUv) * vec2(1.0, 1.64);
          float edge = smoothstep(0.13, 0.0, min(e.x, e.y) + (n - 0.5) * 0.16);
          float spots = smoothstep(0.80, 0.9, f + edge * 0.35) * smoothstep(0.4, 0.8, n + edge);
          c = mix(c, uSkyCol * vec3(0.10, 0.085, 0.06), clamp(edge * 0.65 + spots * 0.7, 0.0, 0.92));
          gl_FragColor = vec4(c, 1.0);
        }`,
    })
    const pane = world.packs.props.mirror_glass.clone()
    const at_ = pane.getAttribute('position')
    const flat = new Float32Array(at_.count * 2)
    for (let i = 0; i < at_.count; i++) {
      flat[i * 2] = (at_.getX(i) * K) / W + 0.5
      flat[i * 2 + 1] = ((at_.getY(i) - 0.025) * K) / H
      at_.setXYZ(i, at_.getX(i), at_.getY(i) - 0.382, 0) // hinge it on its own centre: that point defines the plane
    }
    pane.setAttribute('uv', new THREE.BufferAttribute(flat, 2))
    const glass = new THREE.Mesh(pane, mat)
    glass.scale.setScalar(K)
    glass.position.set(0, 0.382 * K, 0.0235 * K)
    group.add(glass)
    group.updateMatrixWorld(true)
    glass.getWorldPosition(reflector.origin)
    reflector.normal.set(0, 0, 1).transformDirection(glass.matrixWorld)
    return { group, glass, reflector, at: reflector.origin.clone() }
  }, [world, mats, q])
  useEffect(() => () => reflector.dispose(), [reflector])

  useFrame(({ gl, scene, camera }) => {
    if (watched(camera, at, 1, 26)) glass.visible = true
    else return
    reflector.render(gl, scene, camera as THREE.PerspectiveCamera, Math.min(1, q.reflection * 1.4), group)
  }, -1)

  const s = useMemo(() => ({ t: 0, step: 0 }), [])
  useFrame(({ camera }, dt) => {
    if (useGame.getState().phase !== 'walking') return
    // "In front of it, close, looking in" - the only place you'd expect to see yourself.
    tmp.subVectors(camera.position, at)
    const front = tmp.dot(reflector.normal)
    const lateral = Math.sqrt(Math.max(tmp.lengthSq() - front * front, 0))
    const facing = -camera.getWorldDirection(tmp).dot(reflector.normal)
    const there = front > 0.3 && front < 3.6 && lateral < 0.75 + front * 0.2 && facing > 0.8
    s.t = there ? s.t + dt : 0
    if (s.step === 0 && s.t > 0.6) {
      s.step = 1
      say(LINES.mirrorFirst)
    } else if (s.step === 1 && s.t > 3.8) {
      s.step = 2
      say(LINES.mirrorAgain)
      complete('mirror')
    }
  })
  return <primitive object={group} />
}

function Switch({ world, mats }: { world: World; mats: Mats }) {
  const { group, lever, at } = useMemo(() => {
    const { x, z } = SPOTS.switch
    const y = world.layout.heightAt(x, z)
    const group = new THREE.Group()
    group.position.set(x, y, z)
    group.rotation.y = -0.75
    group.add(mesh(merge([board(0.13, 1.75, 0.13, { at: [0, 0.62, 0], rot: [0.02, 0, -0.03] })]), mats.grey))
    const plate = new THREE.Group()
    plate.position.set(0.017, 1.24, 0.072)
    plate.rotation.set(-0.02, 0, 0.03)
    plate.add(mesh(new THREE.ExtrudeGeometry(roundRect(0.088, 0.136, 0.007), { depth: 0.004, bevelSize: 0.0028, bevelThickness: 0.0035, bevelSegments: 4 }), mats.enamel))
    plate.add(mesh(new THREE.ExtrudeGeometry(roundRect(0.013, 0.027, 0.002), { depth: 0.001, bevelEnabled: false }).translate(0, 0, 0.0072), mats.black))
    for (const sy of [-0.042, 0.042]) plate.add(mesh(new THREE.SphereGeometry(0.0052, 14, 8).scale(1, 1, 0.42).translate(0, sy, 0.0075), mats.brass))
    const lever = mesh(new THREE.BoxGeometry(0.0095, 0.011, 0.026, 1, 1, 1).translate(0, 0, 0.012), mats.enamel)
    lever.position.z = 0.006
    plate.add(lever)
    group.add(plate)
    return { group, lever, at: new THREE.Vector3(x, y + 1.24, z) }
  }, [world, mats])
  useEffect(
    () =>
      registerInteractable({
        at, radius: 0.16, reach: 2.7,
        label: () => (useGame.getState().sunOn ? 'Flip the switch' : 'Flip it back'),
        use: () => {
          const on = !useGame.getState().sunOn
          useGame.getState().set({ sunOn: on })
          audio.click()
          setTimeout(() => say(on ? LINES.switchOn : LINES.switchOff), 1100)
          complete('switch')
        },
      }),
    [at],
  )
  const s = useMemo(() => ({ a: 0.42 }), [])
  useGlance('switch', at, 0.3, 4.5, { look: (n) => n === 1 && useGame.getState().sunOn && say(LINES.switchFirst), away: () => {} })
  useFrame((_, dt) => {
    s.a += ((useGame.getState().sunOn ? 0.42 : -0.42) - s.a) * damp(38, dt)
    lever.rotation.x = -s.a
  })
  return <primitive object={group} />
}

function roundRect(w: number, h: number, r: number) {
  const s = new THREE.Shape()
  const x = -w / 2
  const y = -h / 2
  s.moveTo(x + r, y)
  s.lineTo(x + w - r, y)
  s.quadraticCurveTo(x + w, y, x + w, y + r)
  s.lineTo(x + w, y + h - r)
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  s.lineTo(x + r, y + h)
  s.quadraticCurveTo(x, y + h, x, y + h - r)
  s.lineTo(x, y + r)
  s.quadraticCurveTo(x, y, x + r, y)
  return s
}

function lantern(mats: Mats, glow: THREE.Material) {
  const g = new THREE.Group()
  g.add(mesh(merge([
    new THREE.CylinderGeometry(0.075, 0.085, 0.022, 20).toNonIndexed(), new THREE.CylinderGeometry(0.03, 0.085, 0.06, 20).translate(0, 0.235, 0).toNonIndexed(),
    new THREE.CylinderGeometry(0.03, 0.03, 0.03, 16).translate(0, 0.28, 0).toNonIndexed(), new THREE.TorusGeometry(0.05, 0.004, 8, 24, Math.PI).translate(0, 0.29, 0).toNonIndexed(),
    ...[0, 1, 2, 3].map((i) => new THREE.CylinderGeometry(0.004, 0.004, 0.2, 6).translate(Math.cos(i * 1.571) * 0.07, 0.11, Math.sin(i * 1.571) * 0.07).toNonIndexed()),
  ]), mats.metal))
  const flame = new THREE.Mesh(new THREE.SphereGeometry(0.019, 14, 14).scale(1, 2.1, 1).translate(0, 0.085, 0), glow)
  g.add(flame)
  g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.062, 0.19, 24, 1, true).translate(0, 0.108, 0), new THREE.MeshPhysicalMaterial({ transparent: true, opacity: 0.12, roughness: 0.08, side: THREE.DoubleSide, depthWrite: false })))
  return g
}

function PierAndCabin({ world, mats }: { world: World; mats: Mats }) {
  const { group, glow, windowMat, lights } = useMemo(() => {
    const group = new THREE.Group()
    const L = world.layout
    // --- pier
    const deck: THREE.BufferGeometry[] = []
    const posts: THREE.BufferGeometry[] = []
    const len = PIER.z0 - PIER.z1
    const n = Math.floor(len / 0.152)
    for (let i = 0; i < n; i++) deck.push(board(PIER.width + jitter(0.035), 0.036, 0.138, { at: [PIER.x + jitter(0.018), PIER.y - 0.018 + jitter(0.0035), PIER.z0 - 0.07 - i * 0.152], rot: [jitter(0.012), jitter(0.007), jitter(0.004)] }))
    for (const sx of [-0.78, 0.78]) deck.push(board(0.09, 0.16, len, { at: [PIER.x + sx, PIER.y - 0.125, (PIER.z0 + PIER.z1) / 2] }))
    for (let z = PIER.z0 - 0.5; z > PIER.z1; z -= 2.7)
      for (const sx of [-0.9, 0.9]) {
        const top = PIER.y + (Math.abs(z - (PIER.z1 + 0.6)) < 1.5 ? 0.62 : jitter(0.05) - 0.02)
        const bottom = Math.min(L.heightAt(PIER.x + sx, z), 0) - 0.5
        posts.push(pole(0.075, 0.068, top - bottom, { at: [PIER.x + sx + jitter(0.02), (top + bottom) / 2, z], rot: [jitter(0.02), 0, jitter(0.02)] }))
      }
    group.add(mesh(merge(deck), mats.grey), mesh(merge(posts), mats.dark))

    // --- the chair, facing the sun
    const c = mesh(world.packs.props.chair, mats.paint)
    c.position.set(SPOTS.chair.x, PIER.y, SPOTS.chair.z)
    c.rotation.y = Math.PI - 0.2
    group.add(c)

    // --- cabin
    const cabin = new THREE.Group()
    const { w, d } = CABIN
    const H = 2.55
    const ridge = 1.75
    cabin.position.set(CABIN.x, L.heightAt(CABIN.x, CABIN.z) + 0.02, CABIN.z)
    cabin.rotation.y = CABIN.yaw
    const wall = (ww: number, hh: number, gable: boolean) => {
      const s = new THREE.Shape()
      s.moveTo(-ww / 2, 0)
      s.lineTo(ww / 2, 0)
      s.lineTo(ww / 2, hh)
      if (gable) s.lineTo(0, hh + ridge)
      s.lineTo(-ww / 2, hh)
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: false }).translate(0, 0, -0.12)
      const uv = g.getAttribute('uv')
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) / 1.15 + ww, uv.getY(i) / 1.15)
      return g
    }
    // front and back carry the gables
    cabin.add(mesh(merge([
      wall(w, H, true).translate(0, 0, d / 2), wall(w, H, true).rotateY(Math.PI).translate(0, 0, -d / 2),
      wall(d, H, false).rotateY(Math.PI / 2).translate(w / 2, 0, 0), wall(d, H, false).rotateY(-Math.PI / 2).translate(-w / 2, 0, 0),
    ]), mats.siding))
    const pitch = Math.atan2(ridge, w / 2)
    const slope = Math.hypot(ridge, w / 2) + 0.55
    const roof: THREE.BufferGeometry[] = []
    const courses = 13
    for (const s of [-1, 1])
      for (let i = 0; i < courses; i++) {
        const t = ((i + 0.5) / courses) * slope
        for (let k = 0; k < 6; k++) {
          const seg = (d + 0.9) / 6
          roof.push(board(slope / courses + 0.07, 0.03, seg - 0.006, { at: [s * Math.cos(pitch) * t, H + ridge + 0.06 - Math.sin(pitch) * t + jitter(0.006), -(d + 0.9) / 2 + (k + 0.5) * seg], rot: [0, 0, -s * (pitch - 0.05)], bevel: 0.006 }))
        }
      }
    cabin.add(mesh(merge(roof), mats.dark))
    const trim: THREE.BufferGeometry[] = [board(0.16, 0.05, d + 0.92, { at: [0, H + ridge + 0.1, 0] })]
    for (const s of [-1, 1]) {
      for (const zz of [-1, 1]) trim.push(board(slope, 0.16, 0.035, { at: [s * Math.cos(pitch) * slope * 0.5, H + ridge - Math.sin(pitch) * slope * 0.5, zz * (d / 2 + 0.44)], rot: [0, 0, -s * pitch] }), board(0.13, H, 0.13, { at: [s * w * 0.5, H / 2, zz * d * 0.5] }))
    }
    const windowMat = new THREE.MeshBasicMaterial({ color: 0xffffff, map: roomTexture() })
    const windows = (x: number, y: number, z: number, ry: number, ww: number, hh: number) => {
      const g = new THREE.Group()
      g.position.set(x, y, z)
      g.rotation.y = ry
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(ww, hh), windowMat)
      pane.position.z = 0.012
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(ww, hh), new THREE.MeshPhysicalMaterial({ transparent: true, opacity: 0.22, color: 0x11130f, roughness: 0.04, envMapIntensity: 1.6 }))
      glass.position.z = 0.03
      const f = 0.075
      g.add(pane, glass, mesh(merge([
        board(ww + f * 2, f, 0.07, { at: [0, hh / 2 + f / 2, 0.03] }), board(ww + f * 2.8, f, 0.1, { at: [0, -hh / 2 - f / 2, 0.045] }),
        board(f, hh, 0.07, { at: [-ww / 2 - f / 2, 0, 0.03] }), board(f, hh, 0.07, { at: [ww / 2 + f / 2, 0, 0.03] }), board(0.026, hh, 0.03, { at: [0, 0, 0.035] }), board(ww, 0.026, 0.03, { at: [0, hh * 0.08, 0.035] }),
      ]), mats.grey))
      cabin.add(g)
    }
    windows(1.55, 1.45, d / 2, 0, 1.05, 1.0)
    windows(w / 2, 1.45, 0.1, Math.PI / 2, 1.25, 1.0)
    windows(-w / 2, 1.45, 0, -Math.PI / 2, 1.0, 1.0)
    windows(-0.2, 1.5, -d / 2, Math.PI, 1.6, 1.1)
    const door: THREE.BufferGeometry[] = []
    for (let i = 0; i < 6; i++) door.push(board(0.152, 2.02, 0.045, { at: [-1.9 + i * 0.155, 1.03, d / 2 + 0.02 + jitter(0.003)] }))
    for (const y of [0.35, 1.7]) door.push(board(0.92, 0.12, 0.03, { at: [-1.51, y, d / 2 + 0.055] }))
    trim.push(board(0.11, 2.15, 0.09, { at: [-2.05, 1.07, d / 2 + 0.03] }), board(0.11, 2.15, 0.09, { at: [-0.98, 1.07, d / 2 + 0.03] }), board(1.18, 0.12, 0.1, { at: [-1.51, 2.2, d / 2 + 0.03] }))
    for (let i = 0; i < 8; i++) trim.push(board(2.0, 0.045, 0.135, { at: [-1.5, 0.1, d / 2 + 0.12 + i * 0.143] }))
    cabin.add(mesh(merge(trim), mats.grey), mesh(merge(door), mats.warm))
    const chimney = mesh(new THREE.BoxGeometry(0.75, 3.3, 0.65, 4, 14, 4).toNonIndexed(), mats.stone)
    chimney.position.set(1.7, H + 1.25, -0.9)
    cabin.add(chimney)
    group.add(cabin)

    // --- lights
    const glow = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.55, 0.2) })
    const lights: THREE.PointLight[] = []
    const light = (x: number, y: number, z: number, i: number, dist: number) => {
      const l = new THREE.PointLight(new THREE.Color(1, 0.56, 0.24), i, dist, 2)
      l.position.set(x, y, z)
      l.userData.base = i
      lights.push(l)
      group.add(l)
    }
    const pl = lantern(mats, glow)
    pl.position.set(PIER.x - 0.62, PIER.y, PIER.z1 + 1.5)
    group.add(pl)
    light(PIER.x - 0.62, PIER.y + 0.34, PIER.z1 + 1.5, 2.4, 14)
    const cl = lantern(mats, glow)
    cl.position.set(-0.62, 1.72, d / 2 + 0.2)
    cabin.add(cl)
    cabin.add(mesh(board(0.03, 0.03, 0.26, { at: [-0.62, 2.06, d / 2 + 0.12] }), mats.metal))
    cabin.updateMatrixWorld(true)
    const p = cabin.localToWorld(new THREE.Vector3(0.4, 1.7, d / 2 + 0.75))
    light(p.x, p.y, p.z, 9, 20)
    const sw = lantern(mats, glow)
    const { x, z } = SPOTS.switch
    sw.position.set(x + 0.42, L.heightAt(x + 0.42, z + 0.35) + 0.01, z + 0.35)
    group.add(sw)
    light(x + 0.42, sw.position.y + 0.3, z + 0.35, 2.2, 12)
    shadowed(group)
    group.traverse((o) => {
      if (o instanceof THREE.Mesh && (o.material as THREE.Material).transparent) o.castShadow = false
    })
    group.traverse((o) => {
      if (o instanceof THREE.Mesh && o.material === glow) o.castShadow = false
    })
    return { group, glow, windowMat, lights }
  }, [world, mats])

  useFrame(({ clock }) => {
    const night = 1 - U.uDay.value
    const t = clock.elapsedTime
    lights.forEach((l, i) => {
      const flick = 0.9 + 0.07 * Math.sin(t * 9.1 + i * 4) + 0.05 * Math.sin(t * 23.7 + i * 9) + 0.04 * Math.sin(t * 3.3 + i)
      l.intensity = l.userData.base * flick * (0.45 + 0.55 * night)
    })
    glow.color.setRGB(1, 0.5, 0.16).multiplyScalar(9 + 5 * night)
    windowMat.color.setRGB(1, 0.62, 0.3).multiplyScalar(1.5 + 1.1 * night)
  })
  return <primitive object={group} />
}

/** The lit room behind the glass: soft shapes only, seen through old panes. */
function roomTexture() {
  return textTexture(256, 256, (c) => {
    const g = c.createRadialGradient(150, 90, 8, 130, 120, 200)
    g.addColorStop(0, '#fff3d8')
    g.addColorStop(0.25, '#f0b569')
    g.addColorStop(1, '#5c2f12')
    c.fillStyle = g
    c.fillRect(0, 0, 256, 256)
    c.filter = 'blur(5px)'
    c.fillStyle = 'rgba(38,18,8,0.75)'
    c.fillRect(20, 170, 120, 90)
    c.fillRect(60, 130, 12, 60)
    c.fillStyle = 'rgba(120,60,24,0.7)'
    c.fillRect(0, 0, 34, 256)
    c.fillRect(222, 0, 34, 256)
    c.filter = 'none'
  }).texture
}

export function Props({ world }: { world: World }) {
  const mats = useMaterials(world)
  useEffect(
    () =>
      registerInteractable({
        at: new THREE.Vector3(SPOTS.chair.x, PIER.y + 0.5, SPOTS.chair.z), radius: 0.42, reach: 2.4, label: () => 'Sit down',
        use: () => {
          useGame.getState().set({ seated: true, prompt: null })
          complete('sit')
        },
      }),
    [],
  )
  return (
    <>
      <Sign world={world} mats={mats} />
      <Clock world={world} mats={mats} />
      <Mirror world={world} mats={mats} />
      <Switch world={world} mats={mats} />
      <PierAndCabin world={world} mats={mats} />
    </>
  )
}
