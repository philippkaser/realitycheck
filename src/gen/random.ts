/** Small, fast, seedable PRNG (mulberry32). The world must be identical on every visit. */
export type Rng = () => number

export function rng(seed: number): Rng {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x)
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
/** Frame-rate independent approach factor. */
export const damp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt)

/** 2D gradient noise in roughly [-1, 1]. */
export function makeNoise(seed: number) {
  const r = rng(seed)
  const perm = new Uint8Array(512)
  const gx = new Float32Array(256)
  const gy = new Float32Array(256)
  for (let i = 0; i < 256; i++) {
    perm[i] = i
    const a = r() * Math.PI * 2
    gx[i] = Math.cos(a)
    gy[i] = Math.sin(a)
  }
  for (let i = 255; i > 0; i--) {
    const j = (r() * (i + 1)) | 0
    const t = perm[i]
    perm[i] = perm[j]
    perm[j] = t
  }
  for (let i = 0; i < 256; i++) perm[256 + i] = perm[i]

  const noise = (x: number, y: number) => {
    const xf = Math.floor(x)
    const yf = Math.floor(y)
    const X = xf & 255
    const Y = yf & 255
    const dx = x - xf
    const dy = y - yf
    const u = dx * dx * dx * (dx * (dx * 6 - 15) + 10)
    const v = dy * dy * dy * (dy * (dy * 6 - 15) + 10)
    const a = perm[perm[X] + Y]
    const b = perm[perm[X + 1] + Y]
    const c = perm[perm[X] + Y + 1]
    const d = perm[perm[X + 1] + Y + 1]
    const n00 = gx[a] * dx + gy[a] * dy
    const n10 = gx[b] * (dx - 1) + gy[b] * dy
    const n01 = gx[c] * dx + gy[c] * (dy - 1)
    const n11 = gx[d] * (dx - 1) + gy[d] * (dy - 1)
    return (n00 + u * (n10 - n00) + v * (n01 - n00 + u * (n00 - n10 - n01 + n11))) * 1.5
  }

  const fbm = (x: number, y: number, octaves: number) => {
    let s = 0
    let a = 0.5
    for (let i = 0; i < octaves; i++) {
      s += a * noise(x, y)
      x = x * 2.03 + 17.1
      y = y * 2.03 - 9.7
      a *= 0.5
    }
    return s
  }
  return { noise, fbm }
}
