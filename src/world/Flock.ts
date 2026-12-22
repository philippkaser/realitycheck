import * as THREE from 'three'
import { governor } from '../render/quality'
import { LAYER, SUN_DIR } from '../render/shared'
import { lakeDistance, SPOTS } from './layout'
import type { Part } from './scans'

export type Item = { x: number; y: number; z: number; q: THREE.Quaternion; s: number; tint: number; kind: number }
export type Breed = {
  /** nearest first */
  lods: Part[][]
  /** distance at which each version gives way to the next; past the last one the item is gone, or becomes a card */
  until: number[]
  /** what the sun sees, and out to where */
  shadow?: { parts: Part[]; to: number }
  /** half-size used for culling, before scale */
  radius: number
}
/** Takes over past the last model: draws item `i` faded by `fade`. */
export type Beyond = { begin(): void; put(i: number, fade: number): void; end(): void }

type Batch = { meshes: THREE.InstancedMesh[]; matrix: THREE.InstancedBufferAttribute; fade: THREE.InstancedBufferAttribute; tint: THREE.InstancedBufferAttribute; cap: number; n: number }

/** Which reflections are in play: they show things the camera itself does not. */
export type Seen = { lake: boolean; behind: boolean }
const NOTHING: Seen = { lake: false, behind: false }
export const reflections = (e: THREE.Vector3): Seen => ({ lake: lakeDistance(e.x, e.z) < 60, behind: Math.hypot(e.x - SPOTS.mirror.x, e.z - SPOTS.mirror.z) < 14 })

const CELL = 24
const dynamic = (cap: number, size: number) => {
  const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size)
  a.setUsage(THREE.DynamicDrawUsage)
  return a
}
const flush = (a: THREE.BufferAttribute, n: number) => {
  a.clearUpdateRanges()
  a.addUpdateRange(0, n * a.itemSize)
  a.needsUpdate = true
}

/**
 * A crowd of scanned things standing in fixed places. Every frame each visible one is filed under the right level of
 * detail; a change of level is a short dithered dissolve that the temporal pass turns into a true cross-fade.
 */
export class Flock {
  group = new THREE.Group()
  private matrices: Float32Array
  private level: Int8Array
  private from: Int8Array
  private mix: Float32Array
  private view: Batch[][]
  private sun: (Batch | null)[]
  private cells: { x: number; z: number; ids: number[] }[] = []
  private last = new THREE.Vector3(1e6, 0, 0)
  private frustum = new THREE.Frustum()
  private m = new THREE.Matrix4()
  private ball = new THREE.Sphere()
  private reach: number
  private limits: number[][]

  constructor(readonly items: Item[], readonly breeds: Breed[], lodScale: number, readonly beyond?: Beyond, layer: number = LAYER.MAIN) {
    this.limits = breeds.map((b) => b.until.map((d) => d * lodScale))
    this.reach = beyond ? Infinity : Math.max(...this.limits.map((l) => l[l.length - 1])) + 4
    this.matrices = new Float32Array(items.length * 16)
    this.level = new Int8Array(items.length).fill(-1)
    this.from = new Int8Array(items.length)
    this.mix = new Float32Array(items.length).fill(1)
    const at = new THREE.Vector3()
    const s = new THREE.Vector3()
    const grid = new Map<string, number[]>()
    items.forEach((t, i) => {
      this.m.compose(at.set(t.x, t.y, t.z), t.q, s.setScalar(t.s)).toArray(this.matrices, i * 16)
      const key = `${Math.floor(t.x / CELL)}|${Math.floor(t.z / CELL)}`
      const list = grid.get(key)
      if (list) list.push(i)
      else grid.set(key, [i])
    })
    for (const [key, ids] of grid) {
      const [x, z] = key.split('|').map(Number)
      this.cells.push({ x: (x + 0.5) * CELL, z: (z + 0.5) * CELL, ids })
    }
    const total = breeds.map((_, k) => items.filter((t) => t.kind === k).length)
    // how many could ever stand inside a circle of this size, generously
    const cap = (k: number, r: number) => Math.min(total[k], this.crowd(k, r))
    this.view = breeds.map((b, k) => b.lods.map((parts, l) => this.batch(parts, cap(k, this.limits[k][l] * 1.45 + 4), (m) => {
      m.receiveShadow = true
      m.layers.set(layer)
    })))
    this.sun = breeds.map((b, k) => b.shadow ? this.batch(b.shadow.parts, cap(k, b.shadow.to + 2), (m) => {
      m.castShadow = true
      m.layers.set(LAYER.SHADOW_ONLY)
    }) : null)
  }

  private crowd(kind: number, r: number) {
    const some = this.cells.map((c) => ({ x: c.x, z: c.z, n: c.ids.reduce((n, i) => n + +(this.items[i].kind === kind), 0) })).filter((c) => c.n)
    let most = 0
    for (const c of some) {
      let n = 0
      for (const d of some) if (Math.hypot(c.x - d.x, c.z - d.z) < r + CELL * 1.5) n += d.n
      most = Math.max(most, n)
    }
    return most
  }

  private batch(parts: Part[], cap: number, setup: (m: THREE.InstancedMesh) => void): Batch {
    const b: Batch = { meshes: [], matrix: dynamic(cap, 16), fade: dynamic(cap, 1), tint: dynamic(cap, 1), cap, n: 0 }
    if (!cap) return b
    for (const p of parts) {
      const g = new THREE.BufferGeometry()
      g.index = p.geo.index
      for (const [k, a] of Object.entries(p.geo.attributes)) g.setAttribute(k, a)
      g.setAttribute('aFade', b.fade)
      g.setAttribute('aTint', b.tint)
      const m = new THREE.InstancedMesh(g, p.mat, 0)
      m.instanceMatrix = b.matrix
      m.frustumCulled = false
      m.customDepthMaterial = p.depth
      setup(m)
      b.meshes.push(m)
      this.group.add(m)
    }
    return b
  }

  private put(b: Batch, i: number, fade: number) {
    if (b.n >= b.cap) return
    const o = b.n * 16
    const a = b.matrix.array
    for (let k = 0; k < 16; k++) a[o + k] = this.matrices[i * 16 + k]
    b.fade.array[b.n] = fade
    b.tint.array[b.n] = this.items[i].tint
    b.n++
  }

  update(camera: THREE.Camera, dt: number, seen = NOTHING) {
    const { items, breeds, level, from, mix, ball } = this
    this.frustum.setFromProjectionMatrix(this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const e = camera.position
    const jumped = this.last.distanceToSquared(e) > 25
    this.last.copy(e)
    for (const k of this.view) for (const b of k) b.n = 0
    for (const b of this.sun) if (b) b.n = 0
    this.beyond?.begin()
    for (const c of this.cells) {
      if (Math.hypot(c.x - e.x, c.z - e.z) > this.reach + CELL * 0.71) continue
      for (const i of c.ids) {
        const t = items[i]
        const breed = breeds[t.kind]
        const limits = this.limits[t.kind]
        const d = Math.hypot(t.x - e.x, t.z - e.z)
        // Big ones hold their detail longer. Hysteresis keeps a level from flickering at its edge.
        const eff = d / (Math.sqrt(t.s) * governor.detail)
        let want = 0
        while (want < limits.length && eff > limits[want] * (level[i] >= 0 && level[i] <= want ? 1.06 : 1)) want++
        if (want !== level[i] && (level[i] < 0 || mix[i] >= 1)) {
          from[i] = level[i]
          mix[i] = level[i] < 0 || jumped ? 1 : 0
          level[i] = want
        }
        if (mix[i] < 1) mix[i] = Math.min(1, mix[i] + dt / 0.4)
        const sun = this.sun[t.kind]
        const h = breed.radius * t.s
        if (sun && d < breed.shadow!.to) {
          // a shadow only matters if it can fall in front of the walker
          this.put(sun, i, 1)
        }
        ball.center.set(t.x, t.y + h, t.z)
        ball.radius = h * 1.45
        if (!this.frustum.intersectsSphere(ball) && !(seen.behind && d < 45)) {
          if (!seen.lake) continue
          ball.center.y *= -1
          if (!this.frustum.intersectsSphere(ball)) continue
        }
        const draw = (l: number, fade: number) => (l < breed.lods.length ? this.put(this.view[t.kind][l], i, fade) : this.beyond?.put(i, fade))
        if (mix[i] < 1) {
          draw(level[i], mix[i])
          draw(from[i], -mix[i])
        } else draw(level[i], 1)
      }
    }
    const close = (b: Batch) => {
      if (!b.cap) return
      for (const m of b.meshes) {
        m.count = b.n
        m.visible = b.n > 0
      }
      if (!b.n) return
      flush(b.matrix, b.n)
      flush(b.fade, b.n)
      flush(b.tint, b.n)
    }
    for (const k of this.view) k.forEach(close)
    for (const b of this.sun) if (b) close(b)
    this.beyond?.end()
  }
}
export const towardsSun = (dx: number, dz: number) => dx * SUN_DIR.x + dz * SUN_DIR.z
