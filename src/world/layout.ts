import * as THREE from 'three'
import { clamp, lerp, makeNoise, rng, smoothstep } from '../gen/random'
import { KIND } from './species'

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

const WAY = trail.getSpacedPoints(90)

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

/** Fallen trunks: x, z, yaw, which scan, scale. */
const LOGS = [
  [-9.5, 163, 0.5, 'log2', 1.25], [14.2, 108.6, 1.02, 'log1', 1.7], [30.5, 71, 0.3, 'log2', 1.1],
  [-24, 41, 2.5, 'log1', 1.8], [-33, -4, 1.2, 'log2', 1.3], [14.5, -31, 0.2, 'log1', 1.6], [27, -72, 1.1, 'log2', 1.15], [-7.2, 137, 2.2, 'log1', 1.5],
] as const
const LOG = { log1: { len: 3.05, r: 0.17 }, log2: { len: 4.05, r: 0.42 } } as const

const UP = new THREE.Vector3(0, 1, 0)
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
/** Anything that lies or grows on the ground in one fixed place. `kind` names a scan. */
export type Thing = { kind: string; x: number; y: number; z: number; q: THREE.Quaternion; s: number; tint: number }
export type Collider = { x: number; z: number; r: number }

export class Layout {
  height = new Float32Array(RES * RES)
  /** R path, G moss, B shore/wet, A canopy density */
  splat = new Uint8Array(RES * RES * 4)
  /** world normal xz packed to 0..255 */
  normal = new Uint8Array(RES * RES * 4)
  pathDist = new Float32Array(RES * RES).fill(99)
  trees: Tree[] = []
  things: Thing[] = []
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
    // The bank falls away under the pier, so its first boards lie clear of the soil.
    this.each(PIER.x, PIER.z0 - 3, 4.4, (k) => {
      const x = X0 + ((k % RES) + 0.5) * CELL - PIER.x
      const z = Z0 + (Math.floor(k / RES) + 0.5) * CELL
      const under = smoothstep(2.6, 1.5, Math.abs(x)) * smoothstep(PIER.z0 + 0.7, PIER.z0 - 0.2, z)
      this.height[k] = lerp(this.height[k], Math.min(this.height[k], PIER.y - 0.17), under)
    })
    this.place()
    yield
    this.surface()
    yield
    this.scatter()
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
      const t: Tree = { x, z, y: this.heightAt(x, z) + 0.015, yaw: r() * 6.283, scale, kind, tint: r() }
      const under = LOGS.some(([lx, lz, yaw, id, k]) => {
        const len = LOG[id].len * k
        const rad = LOG[id].r * k
        const along = clamp((x - lx) * Math.cos(yaw) - (z - lz) * Math.sin(yaw), -len / 2, len / 2)
        return Math.hypot(x - lx - Math.cos(yaw) * along, z - lz + Math.sin(yaw) * along) < rad + trunk * scale + 0.15
      })
      if (under) return
      this.trees.push(t)
      this.addCollider(x, z, trunk * scale)
    }

    // Trees the story leans on.
    add(24.6, 105.3, KIND.pine[2], 1.45, 0.15) // carries the clock
    add(-12.88, 36.39, KIND.fir[1], 1.4, 0.15) // the mirror rests against it

    // Posts and the mirror frame are solid too.
    const { sign, mirror } = SPOTS
    for (const k of [-0.42, 0.42]) this.addCollider(sign.x + Math.cos(sign.yaw) * k, sign.z - Math.sin(sign.yaw) * k, 0.1)
    for (const k of [-0.36, -0.12, 0.12, 0.36]) this.addCollider(mirror.x + Math.cos(mirror.yaw) * k, mirror.z - Math.sin(mirror.yaw) * k, 0.12)
    this.addCollider(SPOTS.switch.x, SPOTS.switch.z, 0.1)

    const cell = 4.5
    for (let gz = Z0 + 6; gz < Z0 + SIZE - 6; gz += cell)
      for (let gx = X0 + 6; gx < X0 + SIZE - 6; gx += cell) {
        const x = gx + (r() - 0.5) * cell * 0.92
        const z = gz + (r() - 0.5) * cell * 0.92
        const roll = r()
        const d = lakeDistance(x, z)
        if (d < 5 || this.heightAt(x, z) < 0.45) continue
        const path = this.sample(this.pathDist, x, z)
        if (path < 1.9 + noise(x / 7, z / 7) * 0.6) continue
        const density = 0.64 + 0.55 * fbm(x / 26 + 91, z / 26, 2) - 0.2 * smoothstep(14, 4, d)
        if (roll > density || !clear(x, z)) continue
        if (this.trees.slice(0, 2).some((t) => Math.hypot(t.x - x, t.z - z) < 2.6)) continue
        // Species drift: pines on dry ground and along the shore, firs in the damp middle. Young firs crowd into the gaps.
        const piny = 0.42 + 0.9 * fbm(x / 48, z / 48 + 20, 2) + smoothstep(40, 8, d) * 0.35 - smoothstep(60, 20, Math.hypot(x + 14, z - 32)) * 0.35 - smoothstep(-150, -210, z) * 0.45
        const gap = 0.10 + 0.55 * smoothstep(0.62, 0.3, density) + 0.25 * smoothstep(0.1, 0.5, noise(x / 17 + 8, z / 17))
        const s = r()
        const what = r()
        if (what < 0.045) add(x, z, pick(KIND.snag), lerp(0.75, 1.25, s), 0.15)
        else if (what < 0.045 + gap && path > 3) add(x, z, pick(KIND.young), lerp(0.22, 0.56, s ** 1.4), 0.55) // the scan's needles are true to size at about a third
        else if (r() < piny) add(x, z, pick(KIND.pine), lerp(1.05, 1.5, s), 0.15)
        else add(x, z, pick(KIND.fir), lerp(0.42, 1.55, s ** 0.6), 0.15)
      }

    for (const [x, z, yaw, id, k] of LOGS) {
      this.lay(id, x, z, k, yaw, r(), 1, -0.03)
      const { len, r: rad } = LOG[id]
      for (let a = -0.5; a <= 0.51; a += 0.1) this.addCollider(x + Math.cos(yaw) * len * k * a, z - Math.sin(yaw) * len * k * a, rad * k)
    }

    // --- stone. Every rock is one of thirteen scans, a metre to three across, set as deep as it was found.
    const ROCKS = [['s1_1', 1.5], ['s1_2', 1.45], ['s1_3', 1.0], ['s1_4', 1.0], ['s1_5', 1.2], ['s1_6', 1.25], ['s2_7', 1.1], ['s2_8', 0.55], ['s2_9', 0.7], ['s2_10', 1.0], ['s2_11', 0.95], ['s2_12', 0.75], ['s2_13', 1.0]] as const
    /** size: rough radius in metres */
    const addRock = (x: number, z: number, size: number) => {
      const fit = ROCKS.filter(([, rad]) => size / rad > 0.55 && size / rad < 1.7)
      const [kind, rad] = pick2(fit.length ? fit : ROCKS.slice(7, 10))
      const k = size / rad
      const e = size * 0.7
      const lean = Math.hypot(this.heightAt(x + e, z) - this.heightAt(x - e, z), this.heightAt(x, z + e) - this.heightAt(x, z - e)) / 2
      this.lay(kind, x, z, k, r() * 6.283, r(), 0.8, -0.05 * k - lean * 0.45)
      if (size > 0.45) this.addCollider(x, z, size * 0.72)
    }
    const pick2 = <T,>(a: readonly T[]) => a[(r() * a.length) | 0]
    const off = (x: number, z: number, m: number) => this.sample(this.pathDist, x, z) > m
    const free = (x: number, z: number, m: number) => !this.trees.some((k) => Math.abs(k.x - x) < m && Math.hypot(k.x - x, k.z - z) < m)
    // Clusters that shoulder the trail, then a sprinkle everywhere.
    const beside = (t: number, lo: number, hi: number) => {
      const p = trail.getPointAt(clamp(t))
      const d = trail.getTangentAt(clamp(t))
      const side = r() < 0.5 ? -1 : 1
      const o = lerp(lo, hi, r())
      return { x: p.x - d.z * side * o, z: p.z + d.x * side * o }
    }
    for (let i = 0; i < 44; i++) {
      const { x, z } = beside(0.03 + (i / 44) * 0.9 + (r() - 0.5) * 0.02, 2.2, 7)
      const size = lerp(0.5, 1.7, r() ** 1.6)
      if (!clear(x, z) || !free(x, z, 0.9) || !off(x, z, size + 1.1)) continue
      addRock(x, z, size)
      const kids = (r() * 5) | 0
      for (let k = 0; k < kids; k++) {
        const a = r() * 6.283
        addRock(x + Math.cos(a) * size * 1.3, z + Math.sin(a) * size * 1.3, size * lerp(0.15, 0.45, r()))
      }
    }
    for (let i = 0; i < 520; i++) {
      const x = lerp(-150, 150, r())
      const z = lerp(-108, 200, r())
      const size = lerp(0.25, 1.6, r() ** 2.2)
      if (lakeDistance(x, z) < -4 || !off(x, z, size + 1.2) || !clear(x, z)) continue
      addRock(x, z, size)
    }
    // Shoreline stones.
    for (let i = 0; i < 280; i++) {
      const a = lerp(-0.95, 0.95, r()) + Math.PI / 2
      const k = 1 + lerp(-0.03, 0.05, r())
      const x = LAKE.x + Math.cos(a) * LAKE.rx * k
      const z = LAKE.z + Math.sin(a) * LAKE.rz * k
      if (Math.abs(x) < 2.6) continue
      addRock(x, z, lerp(0.12, 0.85, r() ** 2.2))
    }

    // --- stumps, bared roots, fallen branches
    for (let i = 0; i < 34; i++) {
      const { x, z } = beside(0.04 + (i / 34) * 0.88, 2.4, 15)
      if (!clear(x, z) || !free(x, z, 1.4) || !off(x, z, 2.1)) continue
      const k = lerp(0.7, 1.15, r())
      this.lay(r() < 0.5 ? 'stump1' : 'stump2', x, z, k, r() * 6.283, r(), 0.7, -0.03)
      this.addCollider(x, z, 0.4 * k)
    }
    for (const t of this.trees) {
      if (t.kind > 5 || r() > 0.16 || Math.abs(t.x) > 110 || t.z < -110) continue
      const a = r() * 6.283
      this.lay(r() < 0.5 ? 'roots_a' : 'roots_b', t.x + Math.cos(a) * 0.95, t.z + Math.sin(a) * 0.95, lerp(0.8, 1.3, r()), -a, r(), 1, -0.015)
    }
  }

  /** 0..1: how much of the ground between the trees and the lake is grass here */
  private meadow(x: number, z: number) {
    return smoothstep(24, 13, lakeDistance(x, z)) * smoothstep(-0.55, 0.05, fbm(x / 6 + 40, z / 6 + 2, 2)) * (1 - this.canopyAt(x, z) * 0.7)
  }

  /** Metres from the trail, near enough. */
  private fromTrail(x: number, z: number) {
    let best = 1e9
    for (const p of WAY) best = Math.min(best, (p.x - x) ** 2 + (p.z - z) ** 2)
    return Math.sqrt(best)
  }

  private lay(kind: string, x: number, z: number, s: number, yaw: number, tint: number, hug: number, lift: number) {
    const e = 0.45
    const n = new THREE.Vector3((this.heightAt(x - e, z) - this.heightAt(x + e, z)) * hug, 2 * e, (this.heightAt(x, z - e) - this.heightAt(x, z + e)) * hug).normalize()
    const q = new THREE.Quaternion().setFromUnitVectors(UP, n).multiply(new THREE.Quaternion().setFromAxisAngle(UP, yaw))
    this.things.push({ kind, x, y: this.heightAt(x, z) + lift, z, q, s, tint })
  }

  /** Ferns, seedlings and windfall. A separate random stream, so none of it disturbs where the trees stand. */
  private scatter() {
    const r = rng(5150)
    const solid = this.things.slice()
    const blocked = (x: number, z: number) => solid.some((t) => Math.abs(t.x - x) < 0.8 && Math.abs(t.z - z) < 0.8)
    const onPier = (x: number, z: number) => Math.abs(x - PIER.x) < PIER.width / 2 + 0.25 && z < PIER.z0 + 0.4
    const of = (a: readonly string[]) => a[(r() * a.length) | 0]
    const FERN = ['fern_a', 'fern_b', 'fern_b', 'fern_c', 'fern_c', 'fern_d']
    const SEEDLING = ['small_fir_a', 'small_fir_b', 'small_fir_c']
    for (let i = 0; i < 90000; i++) {
      const x = lerp(-86, 86, r())
      const z = lerp(-112, 206, r())
      const a = r()
      const k = r()
      const yaw = r() * 6.283
      const tint = r()
      const path = this.sample(this.pathDist, x, z)
      const rare = smoothstep(16, 48, this.fromTrail(x, z)) * 0.75
      if (path < 1.05 || (tint * 31.7) % 1 < rare || onPier(x, z) || this.heightAt(x, z) < 0.3) continue
      if (Math.hypot(x - CABIN.x, z - CABIN.z) < 4.6 || Object.values(SPOTS).some((s) => Math.hypot(s.x - x, s.z - z) < 1.1)) continue
      const shade = this.canopyAt(x, z)
      const damp = fbm(x / 13 + 31, z / 13 + 5, 2)
      const young = fbm(x / 9 + 71, z / 9, 2)
      const fern = smoothstep(-0.12, 0.36, damp) * 0.5 + 0.02
      const seed = (smoothstep(0.05, 0.45, young) * 0.16 + 0.012) * (1.2 - shade * 0.7)
      if (a < fern) {
        if (!blocked(x, z)) this.lay(of(FERN), x, z, lerp(0.85, 1.75, k), yaw, tint, 0.5, -0.02)
      } else if (a < fern + seed) {
        if (path > 1.3 && !blocked(x, z)) this.lay(of(SEEDLING), x, z, lerp(0.55, 1.45, k * k), yaw, tint, 0.1, -0.02)
      } else if (a < fern + seed + 0.05 * (0.3 + shade)) this.lay(of(['branch_a', 'branch_b', 'branch_c']), x, z, lerp(0.6, 1.3, k), yaw, tint, 1, 0.02)
    }

    // Grass follows light and moss, mostly along the trail; bilberry makes patches under the trees; sedge rings the lake.
    const GRASS = ['grass_mid_a', 'grass_mid_b', 'grass_mid_b', 'grass_mid_c', 'grass_mid_c', 'grass_tall_b', 'grass_tall_c']
    const HERB = ['herb_a', 'herb_b', 'herb_b', 'herb_d']
    const near = (x: number, z: number) => Math.hypot(x - CABIN.x, z - CABIN.z) < 4 || Object.values(SPOTS).some((s) => Math.hypot(s.x - x, s.z - z) < 0.45)
    for (let i = 0; i < 230000; i++) {
      const x = lerp(-82, 82, r())
      const z = lerp(-112, 206, r())
      const a = r()
      const k = r()
      const yaw = r() * 6.283
      const tint = r()
      const h = this.heightAt(x, z)
      const path = this.sample(this.pathDist, x, z)
      if (h < 0.22 || path < 0.7 || (tint * 31.7) % 1 < smoothstep(14, 44, this.fromTrail(x, z)) * 0.8 || near(x, z) || onPier(x, z)) continue
      const shade = this.canopyAt(x, z)
      const edge = smoothstep(0.75, 1.3, path) * smoothstep(4.2, 1.6, path)
      const patch = smoothstep(-0.05, 0.42, fbm(x / 11 + 3, z / 11 + 60, 2) + 0.1)
      const bank = this.meadow(x, z)
      const sward = clamp((patch * 0.75 + edge * 0.4) * (1.15 - shade * 0.8) + 0.02)
      const berry = smoothstep(-0.12, 0.28, fbm(x / 15 + 50, z / 15 + 9, 3)) * smoothstep(1.2, 2.4, path) * (1 - bank)
      if (a < sward * 0.5) this.lay(of(GRASS), x, z, lerp(1.0, 2.3, k * k), yaw, tint, 0.6, -0.015)
      else if (a < sward * 0.5 + berry * 0.6) this.lay(of(HERB), x, z, lerp(1.1, 2.3, k), yaw, tint, 0.7, -0.015)
    }
    // The open bank above the lake is long grass in drifts, parted where people have walked.
    const LONG = ['grass_tall_b', 'grass_tall_c', 'grass_tall_b', 'grass_mid_a', 'grass_large_b', 'grass_large_c', 'grass_large_b']
    for (let i = 0; i < 36000; i++) {
      const x = lerp(-52, 52, r())
      const z = lerp(-112, -82, r())
      const a = r()
      const k = r()
      const kind = of(LONG)
      if (this.heightAt(x, z) < 0.2 || near(x, z) || onPier(x, z)) continue
      const path = this.sample(this.pathDist, x, z)
      if (a < this.meadow(x, z) * 0.9 * smoothstep(0.75, 2.2, path)) this.lay(kind, x, z, lerp(1.5, 3.4, k) * lerp(0.45, 1, smoothstep(0.9, 3.4, path)), r() * 6.283, r(), 0.5, -0.02)
    }
    for (let i = 0; i < 26000; i++) {
      const a = lerp(-1.15, 1.15, r()) + Math.PI / 2
      const k = 1 + lerp(-0.06, 0.09, r())
      const x = LAKE.x + Math.cos(a) * LAKE.rx * k
      const z = LAKE.z + Math.sin(a) * LAKE.rz * k
      const h = this.heightAt(x, z)
      const c = r()
      const s = r()
      if (h < -0.5 || h > 0.3 || Math.abs(x) < 3.4) continue
      if (c < smoothstep(0.02, 0.34, fbm(x / 9 + 12, z / 9, 2)) * smoothstep(-0.5, -0.1, h)) this.lay(r() < 0.5 ? 'grass_large_b' : 'grass_large_c', x, z, lerp(2.4, 5.2, s), r() * 6.283, r(), 0, -0.05)
    }
  }

  private surface() {
    const H = this.height
    const canopy = new Float32Array(RES * RES)
    for (const t of this.trees) {
      const rad = (t.kind > 8 ? 1 : t.kind > 5 ? 2 : 3.3) * t.scale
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
        const moss = clamp(0.4 + 0.95 * fbm(x / 15 + 7, z / 15 + 3, 3) + smoothstep(3.2, 1.3, this.pathDist[k]) * 0.22 - path * 0.8 + smoothstep(24, 13, lakeDistance(x, z)) * 0.3) * smoothstep(0.15, 0.6, h)
        const wet = smoothstep(0.75, 0.05, h)
        this.splat[k * 4] = path * 255
        this.splat[k * 4 + 1] = moss * 255
        this.splat[k * 4 + 2] = wet * 255
        this.splat[k * 4 + 3] = canopy[k] * 255
      }
    }
  }
}
