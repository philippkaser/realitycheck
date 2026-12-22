import { MeshoptDecoder } from 'meshoptimizer/decoder'
import * as THREE from 'three'

type Entry = { v: number; i: number; vo: number; vl: number; io: number; il: number; lo: number[]; k: number; ul: number[]; uk: number }
type Decoder = Pick<typeof MeshoptDecoder, 'decodeVertexBuffer' | 'decodeIndexBuffer'>
export type Pack = Record<string, THREE.BufferGeometry>

let decoder: Promise<Decoder> | null = null
/** WebAssembly where the page is allowed to run it, plain JavaScript where it is not. */
const getDecoder = () =>
  (decoder ??= MeshoptDecoder.ready.then(
    () => MeshoptDecoder as Decoder,
    async () => (await import('../vendor/meshopt_decoder_reference.js')).MeshoptDecoder,
  ))

/** Unpacks one file written by scripts/build-models.py into plain geometries, keyed by name. */
export async function loadPack(url: string): Promise<Pack> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  const buf = await res.arrayBuffer()
  const dec = await getDecoder()
  const n = new DataView(buf).getUint32(0, true)
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))) as Record<string, Entry>
  const at = 4 + n
  const out: Pack = {}
  for (const [name, e] of Object.entries(head)) {
    const raw = new Uint8Array(e.v * 20)
    dec.decodeVertexBuffer(raw, e.v, 20, new Uint8Array(buf, at + e.vo, e.vl))
    const wide = e.v > 65535
    const idx = new Uint8Array(e.i * (wide ? 4 : 2))
    dec.decodeIndexBuffer(idx, e.i, wide ? 4 : 2, new Uint8Array(buf, at + e.io, e.il))
    const u16 = new Uint16Array(raw.buffer)
    const i8 = new Int8Array(raw.buffer)
    const pos = new Float32Array(e.v * 3)
    const uv = new Float32Array(e.v * 2)
    const nor = new Int8Array(e.v * 4)
    const tree = new Uint8Array(e.v * 4)
    for (let i = 0; i < e.v; i++) {
      for (let c = 0; c < 3; c++) pos[i * 3 + c] = u16[i * 10 + c] * e.k + e.lo[c]
      uv[i * 2] = u16[i * 10 + 4] * e.uk + e.ul[0]
      uv[i * 2 + 1] = u16[i * 10 + 5] * e.uk + e.ul[1]
      for (let c = 0; c < 4; c++) {
        nor[i * 4 + c] = i8[i * 20 + 12 + c]
        tree[i * 4 + c] = raw[i * 20 + 16 + c]
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 4, true))
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    // flex, phase, light reaching this point, flutter (or, on trunks, how far the scan has given way to tiling bark)
    g.setAttribute('aTree', new THREE.BufferAttribute(tree, 4, true))
    g.setIndex(new THREE.BufferAttribute(wide ? new Uint32Array(idx.buffer) : new Uint16Array(idx.buffer), 1))
    g.computeBoundingBox()
    g.computeBoundingSphere()
    out[name] = g
  }
  return out
}
