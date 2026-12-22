/** Keyboard, mouse, gamepad and touch, merged into one intent the player reads each frame. */
export const intent = { x: 0, y: 0, run: false, zoom: false, lookX: 0, lookY: 0, use: false }

const keys = new Set<string>()
const touch = { move: null as null | { id: number; x: number; y: number; dx: number; dy: number }, look: null as null | { id: number; x: number; y: number; moved: number; t: number } }
let zoomHeld = false
/** Without pointer lock (refused, or an embedded page) the walker looks around by dragging. */
let drag = false
let padUse = false
export const touchState = touch

const MOVE: Record<string, [number, number]> = {
  KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0],
}

export function bindInput(el: HTMLElement, active: () => boolean, onUi: (a: 'pause' | 'list') => void) {
  const down = (e: KeyboardEvent) => {
    if (e.code === 'Escape' || e.code === 'KeyP') return onUi('pause')
    if (!active()) return
    if (e.code === 'Tab') {
      e.preventDefault()
      return onUi('list')
    }
    if (e.code in MOVE || e.code === 'Space') e.preventDefault()
    if (e.code === 'KeyE' && !e.repeat) intent.use = true
    keys.add(e.code)
  }
  const up = (e: KeyboardEvent) => void keys.delete(e.code)
  const blur = () => {
    keys.clear()
    zoomHeld = false
    drag = false
  }
  const mouse = (e: MouseEvent) => {
    if (!active() || (document.pointerLockElement !== el && !drag)) return
    // Some browsers report a wild jump on the first event after locking.
    if (Math.abs(e.movementX) > 350 || Math.abs(e.movementY) > 350) return
    intent.lookX += e.movementX * (drag ? 1.8 : 1)
    intent.lookY += e.movementY * (drag ? 1.8 : 1)
  }
  const press = (e: MouseEvent) => {
    if (!active()) return
    if (e.button === 2) zoomHeld = true
    if (e.button !== 0) return
    if (document.pointerLockElement === el) intent.use = true
    else drag = true
  }
  const release = (e: MouseEvent) => {
    if (e.button === 2) zoomHeld = false
    if (e.button === 0) drag = false
  }
  const menu = (e: Event) => e.preventDefault()

  const ts = (e: TouchEvent) => {
    if (!active()) return
    e.preventDefault()
    for (const t of e.changedTouches) {
      if (t.clientX < innerWidth * 0.45 && !touch.move) touch.move = { id: t.identifier, x: t.clientX, y: t.clientY, dx: 0, dy: 0 }
      else if (!touch.look) touch.look = { id: t.identifier, x: t.clientX, y: t.clientY, moved: 0, t: e.timeStamp }
    }
  }
  const tm = (e: TouchEvent) => {
    if (!active()) return
    e.preventDefault()
    for (const t of e.changedTouches) {
      if (touch.move?.id === t.identifier) {
        const dx = t.clientX - touch.move.x
        const dy = t.clientY - touch.move.y
        const l = Math.max(Math.hypot(dx, dy) / 56, 1)
        touch.move.dx = dx / 56 / l
        touch.move.dy = dy / 56 / l
      } else if (touch.look?.id === t.identifier) {
        const dx = t.clientX - touch.look.x
        const dy = t.clientY - touch.look.y
        intent.lookX += dx * 2.4
        intent.lookY += dy * 2.4
        touch.look.moved += Math.abs(dx) + Math.abs(dy)
        touch.look.x = t.clientX
        touch.look.y = t.clientY
      }
    }
  }
  const te = (e: TouchEvent) => {
    for (const t of e.changedTouches) {
      if (touch.move?.id === t.identifier) touch.move = null
      if (touch.look?.id === t.identifier) {
        if (touch.look.moved < 9 && e.timeStamp - touch.look.t < 320) intent.use = true
        touch.look = null
      }
    }
  }

  const list: [EventTarget, string, (e: never) => void, AddEventListenerOptions?][] = [
    [window, 'keydown', down], [window, 'keyup', up], [window, 'blur', blur], [document, 'mousemove', mouse], [el, 'mousedown', press], [window, 'mouseup', release],
    [el, 'contextmenu', menu], [el, 'touchstart', ts, { passive: false }], [el, 'touchmove', tm, { passive: false }], [el, 'touchend', te], [el, 'touchcancel', te],
  ]
  for (const [t, n, f, o] of list) t.addEventListener(n, f as EventListener, o)
  return () => {
    for (const [t, n, f, o] of list) t.removeEventListener(n, f as EventListener, o)
    keys.clear()
  }
}

const dead = (v: number) => (Math.abs(v) < 0.14 ? 0 : (v - Math.sign(v) * 0.14) / 0.86)

/** Called once per frame before the player moves. */
export function poll(dt: number) {
  let x = 0
  let y = 0
  for (const k of keys) {
    const m = MOVE[k]
    if (m) {
      x += m[0]
      y += m[1]
    }
  }
  let run = keys.has('ShiftLeft') || keys.has('ShiftRight')
  let zoom = zoomHeld || keys.has('KeyF')
  if (touch.move) {
    x += touch.move.dx
    y -= touch.move.dy
    run ||= Math.hypot(touch.move.dx, touch.move.dy) > 0.98
  }
  const pad = navigator.getGamepads?.().find((p) => p?.connected && p.mapping === 'standard')
  if (pad) {
    x += dead(pad.axes[0])
    y -= dead(pad.axes[1])
    intent.lookX += dead(pad.axes[2]) * Math.abs(dead(pad.axes[2])) * dt * 1500
    intent.lookY += dead(pad.axes[3]) * Math.abs(dead(pad.axes[3])) * dt * 1100
    run ||= pad.buttons[10]?.pressed || pad.buttons[7]?.pressed
    zoom ||= pad.buttons[6]?.pressed
    const a = !!pad.buttons[0]?.pressed
    if (a && !padUse) intent.use = true
    padUse = a
  }
  const l = Math.hypot(x, y)
  intent.x = l > 1 ? x / l : x
  intent.y = l > 1 ? y / l : y
  intent.run = run
  intent.zoom = zoom
}
