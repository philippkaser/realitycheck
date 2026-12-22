import { audio } from '../audio/audio'
import { useGame } from '../state'
import type { CheckId } from './script'

let id = 0
let queue: string[] = []
let timer = 0

const next = () => {
  const text = queue.shift()
  timer = 0
  if (!text) return void useGame.getState().set({ line: null })
  useGame.getState().set({ line: { text, id: ++id } })
  timer = window.setTimeout(next, 2200 + text.length * 48)
}

/** Show a line of narration. Lines queue rather than talk over each other. */
export function say(text: string) {
  if (queue.length > 1) queue = queue.slice(-1)
  queue.push(text)
  if (!timer) next()
}

export function hush() {
  queue = []
  clearTimeout(timer)
  timer = 0
  useGame.getState().set({ line: null })
}

export function complete(check: CheckId) {
  const { checks, set } = useGame.getState()
  if (checks.includes(check)) return
  set({ checks: [...checks, check] })
  showList(6500)
  audio.chime(checks.length)
}

let closing = 0
/** Hold the notebook up for a while, then put it away. */
export function showList(ms: number) {
  clearTimeout(closing)
  useGame.getState().set({ listOpen: true })
  closing = window.setTimeout(() => useGame.getState().set({ listOpen: false }), ms)
}
