export type QualityName = 'low' | 'medium' | 'high' | 'ultra'

export type Quality = {
  /** cap on device pixel ratio */
  dpr: number
  /** samples per pixel in the lake and the mirror; the main view is antialiased over time */
  msaa: number
  shadow: number
  /** redraw the shadow map every n-th frame */
  shadowEvery: number
  fogSteps: number
  ao: boolean
  /** multiplier on grass, leaves, ferns */
  scatter: number
  /** multiplier on tree LOD distances */
  lod: number
  reflection: number
  /** rings of real relief around the walker; each one doubles in size */
  relief: number
  /** load the large textures at half size */
  halve: boolean
  anisotropy: number
}

/** What the frame rate governor may take away at run time: 1 is the preset as written, less pulls every model's detail closer. */
export const governor = { detail: 1 }

export const QUALITY: Record<QualityName, Quality> = {
  low: { dpr: 0.75, msaa: 0, shadow: 2048, shadowEvery: 4, fogSteps: 12, ao: false, scatter: 0.35, lod: 0.6, reflection: 0.3, relief: 2, halve: true, anisotropy: 2 },
  medium: { dpr: 1, msaa: 2, shadow: 3072, shadowEvery: 3, fogSteps: 20, ao: true, scatter: 0.65, lod: 0.8, reflection: 0.45, relief: 3, halve: false, anisotropy: 4 },
  high: { dpr: 1.25, msaa: 4, shadow: 4096, shadowEvery: 2, fogSteps: 30, ao: true, scatter: 1, lod: 1, reflection: 0.6, relief: 4, halve: false, anisotropy: 8 },
  ultra: { dpr: 2, msaa: 4, shadow: 4096, shadowEvery: 1, fogSteps: 48, ao: true, scatter: 1.5, lod: 1.4, reflection: 0.85, relief: 4, halve: false, anisotropy: 16 },
}
