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
  set({ checks: [...checks, check], listOpen: true })
  audio.chime(checks.length)
  window.setTimeout(() => useGame.getState().phase !== 'ending' && useGame.getState().set({ listOpen: false }), 6500)
}
