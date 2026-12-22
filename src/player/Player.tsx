import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { audio, type Surface } from '../audio/audio'
import { clamp, damp, lerp, smoothstep } from '../gen/random'
import { U } from '../render/shared'
import { useGame } from '../state'
import { say, showList } from '../story/director'
import { LINES, TRAIL_LINES } from '../story/script'
import type { World } from '../world/assets'
import { pick } from '../world/interact'
import { CABIN, lakeDistance, PIER, SPOTS, START, trail } from '../world/layout'
import { bindInput, intent, poll } from './input'

const EYE = 1.66
const WALK = 1.75
const RUN = 3.7

/** Everything other systems (post, tests) want to know about the walker. */
export const walker = { x: START.x, z: START.z, yaw: START.yaw, pitch: 0.02, exposure: 1, trail: 0 }
/** Lines already spoken. Lives outside React: changing picture quality rebuilds the canvas, not the story. */
const said = new Set<string>()

export function Player({ world }: { world: World }) {
  const { camera, gl, scene } = useThree()
  const L = world.layout
  const s = useMemo(
    () => ({
      vx: 0, vz: 0, y: -99, yawT: walker.yaw, pitchT: walker.pitch, stride: 0, foot: 1, bob: 0, sway: 0, fov: 62, gust: 0.4, sit: 0,
      clock: 0, line: trail.getSpacedPoints(240), lean: 0,
    }),
    [L],
  )

  useEffect(
    () =>
      bindInput(gl.domElement, () => useGame.getState().phase === 'walking', (a) => {
        const { phase, listOpen, set } = useGame.getState()
        if (a === 'list') set({ listOpen: !listOpen })
        else if (phase === 'walking') {
          document.exitPointerLock?.()
          set({ phase: 'paused' })
        }
      }),
    [gl],
  )

  /** Can the walker stand here? Handles the pier, the lake, the cabin and the edge of the world. */
  const constrain = (p: { x: number; z: number }) => {
    L.collide(p, 0.3)
    // cabin: push out of an oriented box
    const c = Math.cos(CABIN.yaw)
    const n = Math.sin(CABIN.yaw)
    const dx = p.x - CABIN.x
    const dz = p.z - CABIN.z
    const lx = dx * c - dz * n
    const lz = dx * n + dz * c
    const hw = CABIN.w / 2 + 0.42
    const hd = CABIN.d / 2 + 0.42
    if (Math.abs(lx) < hw && Math.abs(lz) < hd) {
      let nx = lx
      let nz = lz
      if (hw - Math.abs(lx) < hd - Math.abs(lz)) nx = Math.sign(lx) * hw
      else nz = Math.sign(lz) * hd
      p.x = CABIN.x + nx * c + nz * n
      p.z = CABIN.z - nx * n + nz * c
    }
    const half = PIER.width / 2 - 0.18
    const side = PIER.width / 2 + 0.35
    if (p.z < PIER.z0 + 0.2 && Math.abs(p.x - PIER.x) < side) {
      const wasOn = walker.z < PIER.z0 + 0.3 && Math.abs(walker.x - PIER.x) <= half + 0.01
      const nearShore = p.z > PIER.z0 - 1.6 // low enough to step on or off sideways
      if (!wasOn && !nearShore) {
        p.x = PIER.x + (walker.x < PIER.x ? -side : side)
      } else if (!nearShore || Math.abs(p.x - PIER.x) < half) {
        // On the pier: rails you can't see, and a chair you can't walk through.
        p.x = clamp(p.x, PIER.x - half, PIER.x + half)
        p.z = Math.max(p.z, PIER.z1 + 0.25)
        const ex = p.x - SPOTS.chair.x
        const ez = p.z - SPOTS.chair.z
        const d = Math.hypot(ex, ez)
        if (d < 0.52 && d > 1e-4) {
          p.x = clamp(SPOTS.chair.x + (ex / d) * 0.52, PIER.x - half, PIER.x + half)
          p.z = SPOTS.chair.z + (ez / d) * 0.52
        }
        return
      }
    }
    // Wade no deeper than the ankles: slide along the bank instead.
    for (let i = 0; i < 4 && L.heightAt(p.x, p.z) < -0.12; i++) {
      const e = 0.4
      const gx = L.heightAt(p.x + e, p.z) - L.heightAt(p.x - e, p.z)
      const gz = L.heightAt(p.x, p.z + e) - L.heightAt(p.x, p.z - e)
      const g = Math.hypot(gx, gz) || 1
      p.x += (gx / g) * 0.05
      p.z += (gz / g) * 0.05
    }
    p.x = clamp(p.x, -150, 150)
    p.z = clamp(p.z, -270, 212)
  }

  const surfaceAt = (x: number, z: number): Surface =>
    z < PIER.z0 + 0.1 && Math.abs(x - PIER.x) < PIER.width / 2 ? 'wood' : L.heightAt(x, z) < 0.16 ? 'shore' : L.sample(L.pathDist, x, z) < 1.1 ? 'trail' : 'leaves'
  const floorAt = (x: number, z: number) => {
    const g = L.heightAt(x, z)
    return Math.abs(x - PIER.x) < PIER.width / 2 + 0.1 && z < PIER.z0 + 0.1 && z > PIER.z1 - 0.2 ? Math.max(g, PIER.y) : g
  }

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05)
    const g = useGame.getState()
    const walking = g.phase === 'walking'
    const cam = camera as THREE.PerspectiveCamera
    s.clock += dt
    U.uTime.value += dt
    poll(dt)

    // Weather: long slow gusts, never quite periodic.
    const gustT = clamp(0.35 + 0.35 * Math.sin(s.clock * 0.11) + 0.3 * Math.sin(s.clock * 0.27 + 1) + 0.18 * Math.sin(s.clock * 0.61 + 4), 0, 1)
    s.gust = lerp(s.gust, gustT, damp(0.6, dt))
    U.uGust.value = s.gust
    U.uDay.value = lerp(U.uDay.value, g.sunOn ? 1 : 0, damp(g.sunOn ? 1.6 : 7, dt))

    if (walking && !g.seated) {
      const k = 0.0021 * g.sensitivity * (cam.fov / 62)
      s.yawT -= intent.lookX * k
      s.pitchT = clamp(s.pitchT - intent.lookY * k, -1.35, 1.3)
    }
    intent.lookX = intent.lookY = 0
    walker.yaw = lerp(walker.yaw, s.yawT, damp(26, dt))
    walker.pitch = lerp(walker.pitch, s.pitchT, damp(26, dt))

    // --- moving
    const sp = walking && !g.seated ? (intent.run && intent.y > 0.1 ? RUN : WALK) * (intent.y < 0 ? 0.75 : 1) : 0
    const sin = Math.sin(walker.yaw)
    const cos = Math.cos(walker.yaw)
    const tx = (intent.x * cos - intent.y * sin) * sp
    const tz = (-intent.x * sin - intent.y * cos) * sp
    const a = damp(sp > 0 && (intent.x || intent.y) ? 6.5 : 9, dt)
    s.vx = lerp(s.vx, tx, a)
    s.vz = lerp(s.vz, tz, a)
    const p = { x: walker.x + s.vx * dt, z: walker.z + s.vz * dt }
    if (Math.hypot(s.vx, s.vz) > 0.01) constrain(p)
    const moved = Math.hypot(p.x - walker.x, p.z - walker.z)
    const speed = moved / Math.max(dt, 1e-4)
    walker.x = p.x
    walker.z = p.z
    s.y = s.y < -9 ? floorAt(p.x, p.z) : lerp(s.y, floorAt(p.x, p.z), damp(13, dt))

    // --- footfall: the camera dips as weight lands, and that is exactly when the step sounds
    const gait = clamp(speed / WALK)
    const strideLen = lerp(0.72, 1.12, smoothstep(WALK, RUN, speed))
    s.bob = lerp(s.bob, gait, damp(7, dt))
    s.stride += moved / strideLen
    if (s.stride >= 1) {
      s.stride -= 1
      s.foot *= -1
      if (gait > 0.15) audio.step(surfaceAt(p.x, p.z), s.foot, lerp(0.55, 1.15, smoothstep(0.5, RUN, speed)))
    }
    const amp = g.bob ? s.bob * lerp(1, 1.7, smoothstep(WALK, RUN, speed)) : 0
    const ph = s.stride * Math.PI
    const dip = -Math.cos(ph * 2) * 0.5 - 0.5
    const side = Math.sin(ph) * s.foot

    // --- sitting down is the last thing you do
    if (g.seated) s.sit = Math.min(1, s.sit + dt / 3.2)
    const sit = smoothstep(0, 1, s.sit)
    const breathe = Math.sin(s.clock * 1.15) * 0.0045
    const eye = EYE + breathe + dip * 0.03 * amp
    camera.position.set(p.x + cos * side * 0.016 * amp, s.y + eye, p.z - sin * side * 0.016 * amp)
    if (sit > 0) {
      const seat = tmp.set(SPOTS.chair.x, PIER.y + 1.17, SPOTS.chair.z + 0.05)
      camera.position.lerp(seat, sit)
      const home = Math.round((walker.yaw + 0.2) / (Math.PI * 2)) * Math.PI * 2 - 0.2
      s.yawT = lerp(s.yawT, home, damp(1.6, dt))
      s.pitchT = lerp(s.pitchT, 0.07, damp(1.6, dt))
    }
    const drift = 0.0016
    const strafe = clamp((s.vx * cos - s.vz * sin) / WALK, -1, 1)
    s.lean = lerp(s.lean, strafe, damp(4, dt))
    camera.rotation.set(
      walker.pitch + Math.sin(s.clock * 0.53) * drift + dip * 0.0035 * amp,
      walker.yaw + Math.sin(s.clock * 0.37 + 1) * drift,
      -side * 0.0032 * amp - s.lean * 0.006 + Math.sin(s.clock * 0.29) * 0.0012,
      'YXZ',
    )
    const fov = intent.zoom && walking ? 26 : g.fov + (intent.run && gait > 0.9 ? 3 : 0)
    s.fov = lerp(s.fov, fov, damp(intent.zoom ? 5 : 6, dt))
    // Portrait screens keep a sensible horizontal field of view.
    const v = cam.aspect < 1 ? THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(s.fov / 2)) / Math.max(cam.aspect, 0.55) ** 0.55)) : s.fov
    if (Math.abs(cam.fov - v) > 0.01) {
      cam.fov = v
      cam.updateProjectionMatrix()
    }
    camera.updateMatrixWorld()
    U.uEye.value.copy(camera.position)

    // --- the eye adapts: open up under trees and after dark, stop down facing the sun
    const canopy = L.canopyAt(p.x, p.z)
    camera.getWorldDirection(tmp)
    const glare = smoothstep(0.55, 1, tmp.dot(U.uSunDir.value)) * (1 - canopy * 0.6)
    const want = (1 + canopy * 0.45 - glare * 0.36) * lerp(2.7, 1, U.uDay.value)
    walker.exposure = Number.isNaN(walker.exposure) ? want : lerp(walker.exposure, want, damp(0.9, dt))

    // --- story and sound
    const lake = smoothstep(34, 0, lakeDistance(p.x, p.z))
    audio.update(dt, { gust: s.gust, canopy, lake, day: U.uDay.value, unease: clamp(g.checks.length * 0.16 + (g.sunOn ? 0 : 0.5) + (g.seated ? 0.4 : 0)) })
    if (walking) {
      let best = 0
      let bd = Infinity
      for (let i = 0; i < s.line.length; i += 2) {
        const d = (s.line[i].x - p.x) ** 2 + (s.line[i].z - p.z) ** 2
        if (d < bd) {
          bd = d
          best = i
        }
      }
      walker.trail = best / (s.line.length - 1)
      if (bd < 260) for (const t of TRAIL_LINES) {
        if (walker.trail >= t.at && walker.trail < t.at + 0.05 && !said.has(t.line)) {
          said.add(t.line)
          say(LINES[t.line])
          if (t.line === 'start') showList(9000)
        }
      }
      if (!said.has('chair') && p.z < PIER.z0 - 4 && Math.abs(p.x - PIER.x) < PIER.width / 2) {
        said.add('chair')
        say(LINES.chair)
      }
      const hit = g.seated ? null : pick(camera)
      const label = hit?.label() ?? null
      if (label !== g.prompt) g.set({ prompt: label })
      if (intent.use && hit) hit.use()
      if (g.seated && s.sit >= 1) {
        document.exitPointerLock?.()
        g.set({ phase: 'ending' })
      }
    }
    intent.use = false
  }, -10)

  // Test and photo hook: ?at=x,z,yaw,pitch drops the walker anywhere.
  useEffect(() => {
    const at = new URLSearchParams(location.search).get('at')?.split(',').map(Number)
    const go = (x: number, z: number, yaw = walker.yaw, pitch = 0) => {
      walker.x = x
      walker.z = z
      walker.yaw = s.yawT = yaw
      walker.pitch = s.pitchT = pitch
      s.y = floorAt(x, z)
      s.vx = s.vz = 0
      walker.exposure = NaN // adapt instantly
    }
    if (at && at.length >= 2 && at.every(Number.isFinite) && !said.has('at')) go(at[0], at[1], at[2], at[3])
    said.add('at')
    if (import.meta.env.DEV || at) (window as unknown as Record<string, unknown>).__walk = { go, walker, state: useGame, U, trail: s.line, scene, camera }
  }, [])

  return null
}
const tmp = new THREE.Vector3()
