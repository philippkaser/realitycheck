import { useEffect, useState } from 'react'
import { touchState } from '../player/input'
import { useGame } from '../state'
import { CHECKS } from '../story/script'

export function Hud() {
  const { phase, prompt, line, listOpen, checks, seated, set } = useGame()
  if (phase !== 'walking') return null
  return (
    <div className="hud">
      <div className={`dot ${prompt ? 'on' : ''}`} />
      {prompt && (
        <p className="prompt">
          <kbd className="for-mouse">E</kbd>
          <kbd className="for-touch">Tap</kbd>
          {prompt}
        </p>
      )}
      <div className="lines" aria-live="polite">
        {line && <p key={line.id}>{line.text}</p>}
      </div>
      <ol className={`list ${listOpen && !seated ? 'open' : ''}`} aria-hidden={!listOpen}>
        {CHECKS.map((c) => (
          <li key={c.id} className={checks.includes(c.id) ? 'done' : ''}>
            <span>{c.task}</span>
            <em>{c.done}</em>
          </li>
        ))}
      </ol>
      {!seated && (
        <nav className="corner for-touch">
          <button onClick={() => set({ listOpen: !listOpen })}>List</button>
          <button onClick={() => set({ phase: 'paused' })}>Pause</button>
        </nav>
      )}
      <Stick />
    </div>
  )
}

/** The floating thumb-stick, drawn only while a thumb is on it. */
function Stick() {
  const [m, set] = useState<null | { x: number; y: number; dx: number; dy: number }>(null)
  useEffect(() => {
    if (!matchMedia('(pointer: coarse)').matches) return
    let id = 0
    const tick = () => {
      set(touchState.move ? { ...touchState.move } : null)
      id = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(id)
  }, [])
  if (!m) return null
  return (
    <div className="stick" style={{ left: m.x, top: m.y }}>
      <i style={{ transform: `translate(${m.dx * 34}px, ${m.dy * 34}px)` }} />
    </div>
  )
}
