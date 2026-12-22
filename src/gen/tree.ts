import * as THREE from 'three'
import { clamp, lerp, rng, type Rng } from './random'

/**
 * Procedural trees. Each species is a trunk, one or two orders of branches, and photographic twig cards.
 *
 * Per-vertex `aTree` = (flex, phase, occlusion, flutter):
 *   flex      how far the wind can carry this vertex
 *   phase     de-syncs branches from each other
 *   occlusion baked darkening towards the middle of the crown
 *   flutter   1 at the free end of a twig card
 */
export type Species = {
  bark: 'birchbark' | 'pinebark' | 'oakbark'
  leaf: 'leaf_aspen' | 'leaf_pine' | 'leaf_oak' | null
  /** crop of the twig photo that actually contains the twig: u0, u1, v0, v1, stem u */
  crop: [number, number, number, number, number]
  height: number
  radius: number
  lean: number
  crook: number
  barkTile: [number, number]
  /** first and last branch, as a fraction of trunk height */
  crown: [number, number]
  branches: number
  /** branch length along the crown, 0 bottom .. 1 top */
  length: (t: number) => number
  /** angle above horizontal, radians */
  rise: (t: number) => number
  droop: number
  sub: number
  cards: number
  cardSize: number
  /** 0 = cards face anywhere, 1 = cards lie flat like conifer sprays */
  flat: number
  stubs: number
}

export type TreeMesh = { bark: THREE.BufferGeometry; leaves: THREE.BufferGeometry | null; height: number; spread: number }

class Builder {
  p: number[] = []
  n: number[] = []
  uv: number[] = []
  t: number[] = []
  i: number[] = []
  get count() {
    return this.p.length / 3
  }
  vert(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, flex: number, phase: number, ao: number, flutter: number) {
    this.p.push(p.x, p.y, p.z)
    this.n.push(n.x, n.y, n.z)
    this.uv.push(u, v)
    this.t.push(flex, phase, ao, flutter)
  }
  build() {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('aTree', new THREE.Float32BufferAttribute(this.t, 4))
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1))
    return g
  }
}

const UP = new THREE.Vector3(0, 1, 0)
const v = () => new THREE.Vector3()

type Spine = { pts: THREE.Vector3[]; rad: number[]; flex: number[]; phase: number }

function tube(b: Builder, s: Spine, sides: number, tile: [number, number], ao: (p: THREE.Vector3) => number, flare = 0, vOff = 0) {
  const { pts, rad } = s
  const start = b.count
  const tan = v()
  const nor = v()
  const bin = v()
  const p = v()
  const n = v()
  let along = vOff
  tan.subVectors(pts[1], pts[0]).normalize()
  nor.crossVectors(tan, Math.abs(tan.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize()
  const around = Math.max(1, Math.round((rad[0] * 6.283) / tile[0]))
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) along += pts[i].distanceTo(pts[i - 1])
    tan.subVectors(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]).normalize()
    nor.addScaledVector(tan, -nor.dot(tan)).normalize()
    bin.crossVectors(tan, nor)
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2
      n.copy(nor).multiplyScalar(Math.cos(a)).addScaledVector(bin, Math.sin(a))
      let r = rad[i]
      if (flare) {
        // Root flare: the trunk swells and grows lobes just above the soil.
        const h = Math.max(pts[i].y, 0)
        const lobes = 0.55 + 0.45 * Math.cos(a * 5 + s.phase) * Math.cos(a * 2 + s.phase * 1.7)
        r *= 1 + flare * Math.exp(-h / 0.42) * (0.35 + lobes) + 0.05 * Math.cos(a * 3 + pts[i].y * 0.8 + s.phase)
      }
      p.copy(pts[i]).addScaledVector(n, r)
      b.vert(p, n, (k / sides) * around, along / tile[1], s.flex[i], s.phase, ao(p), 0)
    }
  }
  const w = sides + 1
  for (let i = 0; i < pts.length - 1; i++)
    for (let k = 0; k < sides; k++) {
      const a = start + i * w + k
      b.i.push(a, a + 1, a + w, a + 1, a + w + 1, a + w)
    }
}

function grow(from: THREE.Vector3, dir: THREE.Vector3, len: number, r0: number, r1: number, segs: number, droop: number, crook: number, f0: number, f1: number, r: Rng): Spine {
  const pts = [from.clone()]
  const rad = [r0]
  const flex = [f0]
  const d = dir.clone()
  for (let i = 1; i <= segs; i++) {
    const t = i / segs
    d.y -= (droop / segs) * (1.6 - t)
    d.x += (r() - 0.5) * crook
    d.z += (r() - 0.5) * crook
    d.y += (r() - 0.5) * crook * 0.7
    d.normalize()
    pts.push(pts[i - 1].clone().addScaledVector(d, len / segs))
    rad.push(lerp(r0, r1, t ** 0.85))
    flex.push(lerp(f0, f1, t * t))
  }
  return { pts, rad, flex, phase: r() * 6.283 }
}

function along(s: Spine, t: number, p: THREE.Vector3, d: THREE.Vector3) {
  const k = clamp(t, 0, 0.9999) * (s.pts.length - 1)
  const i = k | 0
  p.lerpVectors(s.pts[i], s.pts[i + 1], k - i)
  d.subVectors(s.pts[i + 1], s.pts[i]).normalize()
  return { r: lerp(s.rad[i], s.rad[i + 1], k - i), flex: lerp(s.flex[i], s.flex[i + 1], k - i) }
}

/**
 * @param lod 0 = close up, 1 = mid distance (fewer, larger cards; thinner branch geometry)
 */
export function buildTree(sp: Species, seed: number, lod: 0 | 1): TreeMesh {
  const r = rng(seed)
  const wood = new Builder()
  const leaf = new Builder()
  const crownMid = v().set(0, sp.height * lerp(sp.crown[0], 1, 0.5), 0)
  const crownR = Math.max(sp.length(0.35), 0.5) * 1.1
  const crownH = (sp.height * (1 - sp.crown[0])) / 2

  // 0 in the heart of the crown, 1 at its surface
  const depth = (p: THREE.Vector3) => clamp(Math.sqrt((p.x ** 2 + p.z ** 2) / crownR ** 2 + ((p.y - crownMid.y) / crownH) ** 2 * 0.7))
  const woodAO = (p: THREE.Vector3) => (p.y < sp.height * sp.crown[0] ? 1 : lerp(0.42, 1, depth(p))) * lerp(0.45, 1, clamp(p.y / 0.5 + 0.1))
  const leafAO = (p: THREE.Vector3) => lerp(0.3, 1, depth(p) ** 1.4) * lerp(0.72, 1, clamp((p.y - crownMid.y) / crownH + 0.6))

  const lean = r() * 6.283
  const dir = v().set(Math.cos(lean) * sp.lean, 1, Math.sin(lean) * sp.lean).normalize()
  const segs = lod ? 9 : 26
  const trunk = grow(v().set(0, -0.35, 0), dir, sp.height + 0.35, sp.radius, sp.radius * 0.07, 26, 0, sp.crook, 0, 1, r)
  trunk.flex = trunk.flex.map((_, i) => (i / 26) ** 1.8)
  if (lod) {
    const keep = (_: unknown, i: number) => i % 3 === 0 || i === 26
    trunk.pts = trunk.pts.filter(keep)
    trunk.rad = trunk.rad.filter(keep)
    trunk.flex = trunk.flex.filter(keep)
  } else {
    // Extra rings near the ground so the root flare is smooth.
    const p0 = trunk.pts[0]
    const p1 = trunk.pts[1]
    for (const t of [0.75, 0.6, 0.48, 0.36, 0.22]) {
      trunk.pts.splice(1, 0, p0.clone().lerp(p1, t))
      trunk.rad.splice(1, 0, lerp(trunk.rad[0], trunk.rad[trunk.rad.length - segs], t))
      trunk.flex.splice(1, 0, 0)
    }
  }
  tube(wood, trunk, lod ? 7 : 18, sp.barkTile, woodAO, 0.55)

  const q = new THREE.Quaternion()
  const roll = new THREE.Quaternion()
  const side = v()
  const face = v()
  const out = v()
  const p = v()
  const c = v()
  let spread = 0

  const card = (at: THREE.Vector3, d: THREE.Vector3, size: number, flex: number, phase: number, spin: number, bend: number) => {
    const [u0, u1, v0, v1, stem] = sp.crop
    side.crossVectors(d, UP)
    if (side.lengthSq() < 1e-3) side.set(1, 0, 0)
    side.normalize()
    roll.setFromAxisAngle(d, spin)
    side.applyQuaternion(roll)
    face.crossVectors(side, d).normalize()
    const w = size * (u1 - u0)
    const h = size * (v1 - v0)
    const off = ((stem - u0) / (u1 - u0)) * w
    const start = leaf.count
    const rows = lod ? 1 : 2
    for (let j = 0; j <= rows; j++)
      for (let i = 0; i <= 1; i++) {
        const t = j / rows
        p.copy(at).addScaledVector(d, h * t).addScaledVector(side, i * w - off).addScaledVector(face, bend * h * t * t)
        p.y -= Math.abs(bend) * h * t * t * 0.6
        // Shade the crown as one soft volume rather than as thousands of flat cards.
        out.subVectors(p, crownMid)
        out.y *= crownR / crownH
        out.normalize()
        c.copy(face)
        if (c.dot(out) < 0) c.negate()
        c.lerp(out, 0.62).normalize()
        spread = Math.max(spread, Math.hypot(p.x, p.z))
        leaf.vert(p, c, lerp(u0, u1, i), lerp(v0, v1, t), flex, phase, leafAO(p), t)
      }
    for (let j = 0; j < rows; j++) {
      const a = start + j * 2
      leaf.i.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    }
  }

  const foliate = (s: Spine, count: number, from: number) => {
    const at = v()
    const d = v()
    const dd = v()
    for (let i = 0; i < count; i++) {
      const t = lerp(from, 1, (i + r() * 0.8) / count)
      const { flex } = along(s, t, at, d)
      const splay = i === count - 1 ? 0.1 : lerp(0.45, 1.15, r())
      const ang = sp.flat ? (i % 2 ? 1 : -1) * splay : splay
      const axis = sp.flat ? UP : q.setFromAxisAngle(d, r() * 6.283) && side.crossVectors(d, UP).normalize().applyQuaternion(q)
      dd.copy(d).applyAxisAngle(axis as THREE.Vector3, ang)
      dd.y -= sp.flat ? 0.06 : 0.12
      dd.normalize()
      const spin = sp.flat ? (r() - 0.5) * lerp(3.1, 1.1, sp.flat) : r() * 3.14
      const size = sp.cardSize * lerp(0.72, 1.18, r()) * lerp(1, 0.8, t)
      const bend = (r() - 0.5) * 0.35
      const skip = r()
      if (lod && skip > 0.36) continue
      card(at, dd, lod ? size * 1.62 : size, flex + 0.12, s.phase + i, spin, bend)
      // A second blade at right angles keeps the twig from vanishing edge-on.
      if (!lod) card(at, dd, size * 0.92, flex + 0.12, s.phase + i, spin + 1.35, -bend)
    }
  }

  const at = v()
  const d = v()
  const bd = v()
  let angle = r() * 6.283
  for (let i = 0; i < sp.branches; i++) {
    const t = (i + r() * 0.7) / sp.branches
    angle += 2.39996 + (r() - 0.5) * 0.5
    const h = lerp(sp.crown[0], sp.crown[1], t)
    const { r: tr, flex } = along(trunk, h, at, d)
    const rise = sp.rise(t) + (r() - 0.5) * 0.3
    const len = sp.length(t) * lerp(0.72, 1.15, r())
    bd.set(Math.cos(angle) * Math.cos(rise), Math.sin(rise), Math.sin(angle) * Math.cos(rise)).normalize()
    const br = Math.min(tr * 0.62, 0.02 + len * 0.021)
    const b = grow(at, bd, len, br, br * 0.18, lod ? 4 : 7, sp.droop, 0.16, flex, flex + 0.1 + len * 0.045, r)
    if (!lod || len > 1.2) tube(wood, b, lod ? 3 : 6, [sp.barkTile[0], sp.barkTile[1]], woodAO, 0, i * 0.37)
    const subs = Math.round(sp.sub * clamp(len / sp.length(0.4), 0.3, 1.2))
    for (let k = 0; k < subs; k++) {
      const st = lerp(0.28, 0.95, (k + r() * 0.7) / subs)
      const f = along(b, st, at, d)
      const sa = (k % 2 ? 1 : -1) * lerp(0.5, 0.95, r())
      bd.copy(d).applyAxisAngle(UP, sa)
      bd.y += (r() - 0.35) * 0.45
      bd.normalize()
      const sl = len * lerp(0.26, 0.5, r()) * (1.15 - st * 0.5)
      const s = grow(at, bd, sl, Math.max(f.r * 0.6, 0.006), 0.004, lod ? 2 : 4, sp.droop * 0.7, 0.2, f.flex, f.flex + 0.1 + sl * 0.05, r)
      if (!lod) tube(wood, s, 4, sp.barkTile, woodAO, 0, k)
      if (sp.leaf) foliate(s, Math.max(2, Math.round(sp.cards * 0.6)), 0.3)
    }
    if (sp.leaf) foliate(b, sp.cards, 0.35)
  }
  if (sp.leaf) {
    const top = along(trunk, 0.985, at, d)
    for (let i = 0; i < 5; i++) card(at, bd.copy(d).applyAxisAngle(side.set(Math.cos(i * 1.3), 0, Math.sin(i * 1.3)), 0.3), sp.cardSize * 0.9, top.flex, i, i * 1.2, 0.1)
  }

  // Broken-off lower limbs: small, but they are what makes a conifer trunk read as real.
  for (let i = 0; i < sp.stubs; i++) {
    const h = lerp(0.07, sp.crown[0] + 0.12, r())
    const a = r() * 6.283
    const len = lerp(0.12, 1.5, r() ** 2.6)
    along(trunk, h, at, d)
    bd.set(Math.cos(a), (r() - 0.55) * 0.5, Math.sin(a)).normalize()
    const s = grow(at, bd, len + sp.radius * 0.8, lerp(0.012, 0.03, r()), 0.004, 3, 0.25, 0.3, 0, 0.02, r)
    if (!lod) tube(wood, s, 5, sp.barkTile, woodAO)
  }

  return { bark: wood.build(), leaves: leaf.count ? leaf.build() : null, height: sp.height, spread: Math.max(spread, 1.2) }
}
