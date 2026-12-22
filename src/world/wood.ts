import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { lerp, rng } from '../gen/random'

const r = rng(1717)

/**
 * A sawn board whose faces are cut from single planks of the scanned siding (the scan has ~6.1 planks per tile),
 * grain running along the longest side.
 */
export function board(w: number, h: number, d: number, o: { at?: [number, number, number]; rot?: [number, number, number]; bevel?: number; warp?: number } = {}) {
  const bevel = o.bevel ?? Math.min(w, h, d) * 0.12
  const g = new RoundedBoxGeometry(w, h, d, 2, bevel)
  const p = g.getAttribute('position')
  const n = g.getAttribute('normal')
  const uv = new Float32Array(p.count * 2)
  const dims = [w, h, d]
  const long = dims.indexOf(Math.max(...dims))
  const plank = Math.floor(r() * 6)
  const u0 = r()
  for (let i = 0; i < p.count; i++) {
    const v = [p.getX(i), p.getY(i), p.getZ(i)]
    const a = [Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i))]
    const face = a.indexOf(Math.max(...a))
    const across = [0, 1, 2].filter((k) => k !== long && k !== face)[0]
    const L = face === long ? v[(long + 1) % 3] : v[long]
    const S = v[across] / dims[across]
    uv[i * 2] = u0 + L / 1.25
    uv[i * 2 + 1] = 1 - (0.055 + 0.1635 * (plank + 0.5 + S * 0.78))
    if (o.warp) p.setY(i, v[1] + Math.sin((v[long] / dims[long]) * Math.PI) * o.warp)
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
  const m = new THREE.Matrix4()
  if (o.rot) g.applyMatrix4(m.makeRotationFromEuler(new THREE.Euler(...o.rot)))
  if (o.at) g.translate(...o.at)
  return g.index ? g.toNonIndexed() : g
}

/** Round pole with bark or grain running along it. */
export function pole(r0: number, r1: number, h: number, o: { at?: [number, number, number]; rot?: [number, number, number]; sides?: number } = {}) {
  const g = new THREE.CylinderGeometry(r1, r0, h, o.sides ?? 14, 6)
  const uv = g.getAttribute('uv')
  const u0 = r()
  for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getY(i) * (h / 1.25), 0.065 + 0.12 * uv.getX(i))
  if (o.rot) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(...o.rot)))
  if (o.at) g.translate(...o.at)
  return g.toNonIndexed()
}

export const merge = (parts: THREE.BufferGeometry[]) => {
  for (const p of parts) for (const k of Object.keys(p.attributes)) if (!['position', 'normal', 'uv'].includes(k)) p.deleteAttribute(k)
  return mergeGeometries(parts)!
}
export const jitter = (a: number) => lerp(-a, a, r())

export function textTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const c = canvas.getContext('2d')!
  const t = new THREE.CanvasTexture(canvas)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  const redraw = (fn = draw) => {
    c.clearRect(0, 0, w, h)
    fn(c)
    t.needsUpdate = true
  }
  redraw()
  return { texture: t, redraw }
}
