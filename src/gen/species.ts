import { lerp } from './random'
import type { Species } from './tree'

const birch = (o: Partial<Species>): Species => ({
  bark: 'birchbark', leaf: 'leaf_aspen', crop: [0.25, 0.75, 0.02, 1, 0.483],
  height: 16, radius: 0.15, lean: 0.05, crook: 0.05, barkTile: [0.95, 1.5],
  crown: [0.34, 0.97], branches: 30,
  length: (t) => 3.1 * Math.sin(Math.PI * lerp(0.22, 0.98, t)) ** 0.8 + 0.25,
  rise: (t) => lerp(0.35, 0.95, t), droop: 0.55, sub: 5, cards: 9, cardSize: 0.58, flat: 0, stubs: 4,
  ...o,
})

const pine = (o: Partial<Species>): Species => ({
  bark: 'pinebark', leaf: 'leaf_pine', crop: [0.16, 0.9, 0.01, 1, 0.53],
  height: 21, radius: 0.25, lean: 0.02, crook: 0.022, barkTile: [0.85, 1.1],
  crown: [0.3, 0.98], branches: 62,
  length: (t) => lerp(3.5, 0.35, t ** 0.85) * (0.55 + 0.45 * Math.min(1, t * 6)),
  rise: (t) => lerp(-0.12, 0.55, t), droop: 0.34, sub: 4, cards: 7, cardSize: 0.74, flat: 0.75, stubs: 26,
  ...o,
})

/** Order matters: `KIND` in world/layout.ts indexes into this list. */
export const SPECIES: { spec: Species; seed: number }[] = [
  { spec: birch({}), seed: 11 },
  { spec: birch({ height: 18.5, radius: 0.17, lean: 0.03, crown: [0.42, 0.97] }), seed: 23 },
  { spec: birch({ height: 12.5, radius: 0.11, lean: 0.13, crook: 0.07, crown: [0.3, 0.96], branches: 24 }), seed: 37 },
  { spec: pine({}), seed: 41 },
  { spec: pine({ height: 24, radius: 0.29, crown: [0.44, 0.98], branches: 54 }), seed: 53 },
  { spec: pine({ height: 15, radius: 0.18, crown: [0.14, 0.98], branches: 64, stubs: 10 }), seed: 67 },
  {
    spec: {
      bark: 'oakbark', leaf: 'leaf_oak', crop: [0.08, 0.94, 0, 1, 0.5],
      height: 15.5, radius: 0.48, lean: 0.05, crook: 0.09, barkTile: [1.1, 1.1],
      crown: [0.2, 0.96], branches: 19,
      length: (t) => 6.4 * Math.sin(Math.PI * lerp(0.3, 0.95, t)) ** 0.7 + 0.5,
      rise: (t) => lerp(0.3, 1.0, t), droop: 0.3, sub: 8, cards: 11, cardSize: 0.72, flat: 0, stubs: 3,
    },
    seed: 79,
  },
  {
    spec: pine({ leaf: null, height: 13, radius: 0.17, lean: 0.07, crown: [0.25, 0.9], branches: 22, length: (t) => lerp(1.9, 0.3, t), rise: () => -0.1, droop: 0.5, sub: 2, stubs: 30 }),
    seed: 83,
  },
]
