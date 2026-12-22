import * as THREE from 'three'

export type Interactable = { at: THREE.Vector3; radius: number; reach: number; label: () => string; use: () => void }

const all = new Set<Interactable>()
export const registerInteractable = (i: Interactable) => {
  all.add(i)
  return () => void all.delete(i)
}

const to = new THREE.Vector3()
const dir = new THREE.Vector3()

/** Best interactable under the centre of the screen, with a generous cone so nobody has to pixel-hunt. */
export function pick(camera: THREE.Camera): Interactable | null {
  camera.getWorldDirection(dir)
  let best: Interactable | null = null
  let score = Infinity
  for (const i of all) {
    to.subVectors(i.at, camera.position)
    const d = to.length()
    if (d > i.reach) continue
    const off = Math.acos(THREE.MathUtils.clamp(to.dot(dir) / d, -1, 1))
    const allow = Math.atan2(i.radius, d) + 0.16
    if (off < allow && off < score) {
      best = i
      score = off
    }
  }
  return best
}
