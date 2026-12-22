import * as THREE from 'three'
import { clamp, lerp, makeNoise, rng, smoothstep } from '../gen/random'

/** World is a 640 m square height field. +Z is behind the player at the start; the lake and the sun are towards -Z. */
export const SIZE = 640
export const RES = 1024
export const CELL = SIZE / RES
export const X0 = -320
export const Z0 = -400
export const WATER_Y = 0

export const LAKE = { x: 0, z: -186, rx: 128, rz: 74 }

/** The trail, trailhead to shore. */
const TRAIL: [number, number][] = [
  [4, 190], [2, 176], [-7, 150], [9, 122], [27, 97], [18, 67], [-9, 46],
  [-29, 19], [-23, -12], [3, -34], [21, -58], [11, -83], [1, -100], [0, -107],
]
export const trail = new THREE.CatmullRomCurve3(TRAIL.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal')

export const PIER = { x: 0, z0: -104.5, z1: -127, width: 1.9, y: 0.62 }
export const CABIN = { x: -23, z: -89, yaw: 0.42, w: 6.4, d: 4.8 }

export const SPOTS = {
  sign: { x: 0.6, z: 163.6, yaw: 0.32 },
  clock: { x: 24.6, z: 104.6 },
  mirror: { x: -12.7, z: 36.8, yaw: 0.42 },
  switch: { x: -19.05, z: -14.45 },
  chair: { x: 0.1, z: -124.6 },
}
export const START = { x: 3.2, z: 180, yaw: 0.05 }

/** Fallen trunks: x, z, yaw, length, radius. */
const LOGS = [
  [-9.5, 163, 0.5, 7.5, 0.3], [14.2, 108.6, 1.02, 8.4, 0.36], [30.5, 71, 0.3, 6.5, 0.28],
  [-24, 41, 2.5, 8.5, 0.34], [-33, -4, 1.2, 7, 0.3], [14.5, -31, 0.2, 8, 0.33], [27, -72, 1.1, 6, 0.27],
] as const

const { noise, fbm } = makeNoise(1187)

/** > 0 on land, < 0 in the lake, roughly in metres. */
export function lakeDistance(x: number, z: number) {
  const dx = (x - LAKE.x) / LAKE.rx
  const dz = (z - LAKE.z) / LAKE.rz
  const r = Math.hypot(dx, dz)
  const wobble = fbm(x / 34 + 40, z / 34, 3) * 13 * smoothstep(4, 34, Math.abs(x)) + noise(x / 5.5 + 3, z / 5.5) * 1.1 * smoothstep(1.5, 5, Math.abs(x))
  return (r - 1) * lerp(LAKE.rx, LAKE.rz, Math.abs(dz) / (Math.abs(dx) + Math.abs(dz) + 1e-5)) + wobble
}

function landHeight(x: number, z: number, d: number) {
  const climb = smoothstep(-110, 190, z) * 13
  const sides = smoothstep(90, 300, Math.abs(x)) * 34 * (0.75 + 0.5 * noise(x / 140, z / 140))
  const far = smoothstep(-262, -398, z) * 52 * (0.8 + 0.5 * noise(x / 110 + 7, 3.3))
  const back = smoothstep(196, 240, z) * 9
  const roll = fbm(x / 72, z / 72, 3) * 9 + fbm(x / 21, z / 21, 3) * 2.6 + noise(x / 5.2, z / 5.2) * 0.13
  const land = 0.7 + climb + sides + far + back + roll * smoothstep(3, 42, d)
  return Math.max(land, 0.35) * smoothstep(0, 40, d) + (d > 0 ? 0.46 * (1 - Math.exp(-d * 0.42)) : Math.max(d * 0.17, -4))
}

export type Tree = { x: number; y: number; z: number; yaw: number; scale: number; kind: number; tint: number }
export type Boulder = { x: number; y: number; z: number; s: THREE.Vector3; q: THREE.Quaternion; kind: number }
export type Log = { x: number; y: number; z: number; yaw: number; pitch: number; len: number; r: number }
export type Collider = { x: number; z: number; r: number }

/** Index ranges into the list produced by `gen/species.ts`. */
export const KIND = { birch: [0, 1, 2], pine: [3, 4, 5], oak: [6], snag: [7] } as const

export class Layout {
  height = new Float32Array(RES * RES)
  /** R path, G moss, B shore/wet, A canopy density */
  splat = new Uint8Array(RES * RES * 4)
  /** world normal xz packed to 0..255 */
  normal = new Uint8Array(RES * RES * 4)
  pathDist = new Float32Array(RES * RES).fill(99)
  trees: Tree[] = []
  boulders: Boulder[] = []
  logs: Log[] = []
  private hash = new Map<number, Collider[]>()

  heightAt(x: number, z: number) {
    return this.sample(this.height, x, z)
  }

  sample(f: Float32Array, x: number, z: number) {
    const u = clamp((x - X0) / CELL - 0.5, 0, RES - 1.001)
    const v = clamp((z - Z0) / CELL - 0.5, 0, RES - 1.001)
    const i = u | 0
    const j = v | 0
    const fu = u - i
    const fv = v - j
    const k = j * RES + i
    return lerp(lerp(f[k], f[k + 1], fu), lerp(f[k + RES], f[k + RES + 1], fu), fv)
  }

  canopyAt(x: number, z: number) {
    const i = clamp(((x - X0) / CELL) | 0, 0, RES - 1)
    const j = clamp(((z - Z0) / CELL) | 0, 0, RES - 1)
    return this.splat[(j * RES + i) * 4 + 3] / 255
  }

  *build(): Generator<void> {
    for (let j = 0; j < RES; j++) {
      const z = Z0 + (j + 0.5) * CELL
      for (let i = 0; i < RES; i++) {
        const x = X0 + (i + 0.5) * CELL
        this.height[j * RES + i] = landHeight(x, z, lakeDistance(x, z))
      }
      if (j % 128 === 127) yield
    }
    this.carveTrail()
    yield
    this.level(CABIN.x, CABIN.z, 4.2, 8)
    this.place()
    yield
    this.surface()
    yield
  }

  private each(x: number, z: number, r: number, fn: (k: number, d: number) => void) {
    const i0 = clamp(Math.floor((x - r - X0) / CELL), 0, RES - 1)
    const i1 = clamp(Math.ceil((x + r - X0) / CELL), 0, RES - 1)
    const j0 = clamp(Math.floor((z - r - Z0) / CELL), 0, RES - 1)
    const j1 = clamp(Math.ceil((z + r - Z0) / CELL), 0, RES - 1)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(X0 + (i + 0.5) * CELL - x, Z0 + (j + 0.5) * CELL - z)
        if (d <= r) fn(j * RES + i, d)
      }
  }

  private carveTrail() {
    const n = 900
    const pts = trail.getSpacedPoints(n)
    const raw = pts.map((p) => this.heightAt(p.x, p.z))
    const step = trail.getLength() / n
    const w = Math.round(7 / step)
    const target = new Float32Array(RES * RES)
    pts.forEach((p, i) => {
      let h = 0
      let c = 0
      for (let k = Math.max(0, i - w); k <= Math.min(n, i + w); k++) {
        h += raw[k]
        c++
      }
      h /= c
      // Land the trail flush with the pier deck.
      h = lerp(h, PIER.y + 0.03, smoothstep(-96, -103, p.z))
      this.each(p.x, p.z, 5, (k, d) => {
        if (d < this.pathDist[k]) {
          this.pathDist[k] = d
          target[k] = h
        }
      })
    })
    for (let k = 0; k < target.length; k++) {
      const d = this.pathDist[k]
      if (d > 5) continue
      const hollow = 0.07 * smoothstep(1.1, 0, d)
      // the end of the trail runs under the first boards, then lets the bank fall to the water
      const bank = smoothstep(-107.4, -104.2, Z0 + (Math.floor(k / RES) + 0.5) * CELL)
      this.height[k] = lerp(this.height[k], target[k] - hollow, smoothstep(4.6, 0.8, d) * bank)
    }
  }

  private level(x: number, z: number, inner: number, outer: number) {
    const h = this.heightAt(x, z)
    this.each(x, z, outer, (k, d) => {
      this.height[k] = lerp(this.height[k], h, smoothstep(outer, inner, d))
    })
  }

  private addCollider(x: number, z: number, r: number) {
    const key = this.cellKey(x, z)
    const list = this.hash.get(key)
    if (list) list.push({ x, z, r })
    else this.hash.set(key, [{ x, z, r }])
  }
  private cellKey = (x: number, z: number) => (Math.floor(x / 4) + 512) * 4096 + Math.floor(z / 4) + 512

  /** Push a circle out of trunks and boulders. */
  collide(p: { x: number; z: number }, radius: number) {
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++) {
        const list = this.hash.get(this.cellKey(p.x + a * 4, p.z + b * 4))
        if (!list) continue
        for (const c of list) {
          const dx = p.x - c.x
          const dz = p.z - c.z
          const m = c.r + radius
          const d2 = dx * dx + dz * dz
          if (d2 >= m * m || d2 < 1e-8) continue
          const d = Math.sqrt(d2)
          p.x = c.x + (dx / d) * m
          p.z = c.z + (dz / d) * m
        }
      }
  }

  private place() {
    const r = rng(90210)
    // the switch keeps its clearing centred on the trail beside it
    const spots = [SPOTS.sign, SPOTS.clock, SPOTS.mirror, { x: -20.2, z: -15.4 }, SPOTS.chair]
    const clear = (x: number, z: number) =>
      spots.every((s) => Math.hypot(x - s.x, z - s.z) > 3.1) &&
      Math.hypot(x - CABIN.x, z - CABIN.z) > 7.5 &&
      // sight-lines: from the cabin to the water, from the shore up the pier, and the first look down the trail
      !(Math.abs(x) < 7 && z < -92 && z > -130) &&
      !(Math.hypot(x - START.x, z - START.z) < 25 && Math.abs(Math.atan2(x - START.x, START.z - z) - 0.02) < 0.4)

    const pick = (a: readonly number[]) => a[(r() * a.length) | 0]
    const add = (x: number, z: number, kind: number, scale: number, trunk: number) => {
      const t: Tree = { x, z, y: this.heightAt(x, z) - 0.06, yaw: r() * 6.283, scale, kind, tint: r() }
      const under = LOGS.some(([lx, lz, yaw, len, rad]) => {
        const along = clamp((x - lx) * Math.cos(yaw) - (z - lz) * Math.sin(yaw), -len / 2, len / 2)
        return Math.hypot(x - lx - Math.cos(yaw) * along, z - lz + Math.sin(yaw) * along) < rad + trunk * scale + 0.15
      })
      if (under) return
      this.trees.push(t)
      this.addCollider(x, z, trunk * scale)
    }

    // Trees the story leans on.
    add(24.6, 105.3, KIND.pine[1], 1.02, 0.34) // carries the clock
    add(-12.98, 36.08, KIND.birch[0], 1.08, 0.24) // the mirror rests against it
    for (const [x, z, s] of [[-13.5, 134, 1.06], [36, 80, 1], [-41, 30, 1.1], [13, -47, 0.94], [-13, -78, 1]] as const) add(x, z, KIND.oak[0], s, 0.62)

    // Posts and the mirror frame are solid too.
    const { sign, mirror } = SPOTS
    for (const k of [-0.42, 0.42]) this.addCollider(sign.x + Math.cos(sign.yaw) * k, sign.z - Math.sin(sign.yaw) * k, 0.1)
    for (const k of [-0.36, -0.12, 0.12, 0.36]) this.addCollider(mirror.x + Math.cos(mirror.yaw) * k, mirror.z - Math.sin(mirror.yaw) * k, 0.12)
    this.addCollider(SPOTS.switch.x, SPOTS.switch.z, 0.1)

    const cell = 4.7
    for (let gz = Z0 + 6; gz < Z0 + SIZE - 6; gz += cell)
      for (let gx = X0 + 6; gx < X0 + SIZE - 6; gx += cell) {
        const x = gx + (r() - 0.5) * cell * 0.92
        const z = gz + (r() - 0.5) * cell * 0.92
        const roll = r()
        const d = lakeDistance(x, z)
        if (d < 5 || this.heightAt(x, z) < 0.45) continue
        const path = this.sample(this.pathDist, x, z)
        if (path < 2.3 + noise(x / 7, z / 7) * 0.7) continue
        const density = 0.62 + 0.5 * fbm(x / 26 + 91, z / 26, 2) - 0.22 * smoothstep(14, 4, d)
        if (roll > density || !clear(x, z)) continue
        if (this.trees.slice(0, 7).some((t) => Math.hypot(t.x - x, t.z - z) < (t.kind === 6 ? 6.5 : 3))) continue
        // Species drift: pines on the high ground, a birch grove in the middle, a mix along the shore.
        const grove = smoothstep(58, 24, Math.hypot(x + 14, z - 32)) + smoothstep(38, 8, d) * 0.45
        const birchy = 0.36 + grove * 0.6 + 0.55 * fbm(x / 48, z / 48 + 20, 2)
        const s = r()
        if (r() < 0.028) add(x, z, KIND.snag[0], lerp(0.7, 1.1, s), 0.2)
        else if (r() < birchy) add(x, z, pick(KIND.birch), lerp(0.72, 1.14, s), 0.2)
        else add(x, z, pick(KIND.pine), lerp(0.68, 1.16, s), 0.3)
      }

    const q = new THREE.Quaternion()
    const e = new THREE.Euler()
    const addRock = (x: number, z: number, size: number) => {
      const s = new THREE.Vector3(size * lerp(0.8, 1.3, r()), size * lerp(0.65, 1.1, r()), size * lerp(0.8, 1.3, r()))
      e.set((r() - 0.5) * 0.5, r() * 6.283, (r() - 0.5) * 0.5)
      this.boulders.push({ x, z, y: this.heightAt(x, z) + s.y * 0.12, s, q: q.setFromEuler(e).clone(), kind: (r() * 3) | 0 })
      if (size > 0.45) this.addCollider(x, z, size * 0.82)
    }
    // Clusters that shoulder the trail, then a sprinkle everywhere.
    for (let i = 0; i < 46; i++) {
      const p = trail.getPointAt(clamp(0.03 + (i / 46) * 0.9 + (r() - 0.5) * 0.02))
      const t = trail.getTangentAt(clamp(i / 46))
      const side = r() < 0.5 ? -1 : 1
      const off = lerp(2.4, 6.5, r())
      const x = p.x - t.z * side * off
      const z = p.z + t.x * side * off
      if (!clear(x, z) || this.trees.some((k) => Math.hypot(k.x - x, k.z - z) < 1.1)) continue
      const size = lerp(0.45, 1.75, r() ** 1.8)
      if (off < size + 1.6) continue
      addRock(x, z, size)
      const kids = (r() * 4) | 0
      for (let k = 0; k < kids; k++) {
        const a = r() * 6.283
        addRock(x + Math.cos(a) * size * 1.25, z + Math.sin(a) * size * 1.25, size * lerp(0.18, 0.45, r()))
      }
    }
    for (let i = 0; i < 520; i++) {
      const x = lerp(-150, 150, r())
      const z = lerp(-108, 200, r())
      const size = lerp(0.25, 1.5, r() ** 2.4)
      if (lakeDistance(x, z) < -4 || this.sample(this.pathDist, x, z) < size + 1.4 || !clear(x, z)) continue
      addRock(x, z, size)
    }
    // Shoreline stones.
    for (let i = 0; i < 260; i++) {
      const a = lerp(-0.95, 0.95, r()) + Math.PI / 2
      const k = 1 + lerp(-0.03, 0.05, r())
      const x = LAKE.x + Math.cos(a) * LAKE.rx * k
      const z = LAKE.z + Math.sin(a) * LAKE.rz * k
      if (Math.abs(x) < 2.6) continue
      addRock(x, z, lerp(0.16, 0.8, r() ** 2.2))
    }

    for (const [x, z, yaw, len, rad] of LOGS) {
      const h0 = this.heightAt(x - (Math.cos(yaw) * len) / 2, z + (Math.sin(yaw) * len) / 2)
      const h1 = this.heightAt(x + (Math.cos(yaw) * len) / 2, z - (Math.sin(yaw) * len) / 2)
      this.logs.push({ x, z, y: (h0 + h1) / 2 + rad * 0.72, yaw, pitch: Math.atan2(h1 - h0, len), len, r: rad })
      for (let k = -0.5; k <= 0.5; k += 0.1) this.addCollider(x + Math.cos(yaw) * len * k, z - Math.sin(yaw) * len * k, rad)
    }
  }

  private surface() {
    const H = this.height
    const canopy = new Float32Array(RES * RES)
    for (const t of this.trees) {
      const rad = (t.kind === 6 ? 6.5 : t.kind === 7 ? 1.2 : 3.9) * t.scale
      this.each(t.x, t.z, rad, (k, d) => {
        canopy[k] += (1 - canopy[k]) * 0.62 * smoothstep(rad, rad * 0.15, d)
      })
    }
    for (let j = 0; j < RES; j++) {
      const z = Z0 + (j + 0.5) * CELL
      for (let i = 0; i < RES; i++) {
        const x = X0 + (i + 0.5) * CELL
        const k = j * RES + i
        const l = H[i > 0 ? k - 1 : k]
        const r = H[i < RES - 1 ? k + 1 : k]
        const u = H[j > 0 ? k - RES : k]
        const d = H[j < RES - 1 ? k + RES : k]
        const nx = (l - r) / (2 * CELL)
        const nz = (u - d) / (2 * CELL)
        const inv = 1 / Math.hypot(nx, 1, nz)
        this.normal[k * 4] = (nx * inv * 0.5 + 0.5) * 255 + 0.5
        this.normal[k * 4 + 1] = (nz * inv * 0.5 + 0.5) * 255 + 0.5
        const h = H[k]
        const path = smoothstep(2.1, 0.5, this.pathDist[k])
        const moss = clamp(0.4 + 0.95 * fbm(x / 15 + 7, z / 15 + 3, 3) + smoothstep(3.2, 1.3, this.pathDist[k]) * 0.22 - path * 0.8) * smoothstep(0.35, 1.1, h)
        const wet = smoothstep(1.3, 0.05, h)
        this.splat[k * 4] = path * 255
        this.splat[k * 4 + 1] = moss * 255
        this.splat[k * 4 + 2] = wet * 255
        this.splat[k * 4 + 3] = canopy[k] * 255
      }
    }
  }
}
