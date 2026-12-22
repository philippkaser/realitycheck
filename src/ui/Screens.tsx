import { useEffect, useRef } from 'react'
import { QUALITY, type QualityName } from '../render/quality'
import { useGame } from '../state'
import { CHECKS } from '../story/script'

const KEYS: [string, string][] = [
  ['W A S D', 'walk'], ['Shift', 'hurry'], ['Mouse', 'look'], ['Right button', 'look closer'], ['E', 'touch'], ['Tab', 'your list'], ['Esc', 'pause'],
]
const TOUCH: [string, string][] = [['Left thumb', 'walk'], ['Right thumb', 'look'], ['Tap', 'touch']]

export function Screens({ onWalk }: { onWalk: () => void }) {
  const { phase, progress, label, checks } = useGame()
  const go = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // Enter should just work, but without drawing a focus ring nobody asked for.
    if (!matchMedia('(pointer: coarse)').matches) go.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
  }, [phase])

  if (phase === 'walking') return null
  if (phase === 'ending')
    return (
      <main className="screen ending">
        <h1>{checks.length === CHECKS.length ? 'You were right to check.' : 'You sat down too soon.'}</h1>
        <ol>
          {CHECKS.map((c) => (
            <li key={c.id} className={checks.includes(c.id) ? 'done' : ''}>
              <span>{c.task}</span>
              <em>{checks.includes(c.id) ? c.done : 'You never tried.'}</em>
            </li>
          ))}
        </ol>
        <button ref={go} className="go" onClick={() => location.reload()}>
          Fall asleep again
        </button>
      </main>
    )

  return (
    <main className={`screen ${phase}`}>
      <div className="panel">
        <h1>Reality Check</h1>
        {phase === 'loading' && (
          <div className="loading" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100}>
            <i style={{ transform: `scaleX(${progress})` }} />
            <p>{label || 'Opening your eyes'}</p>
          </div>
        )}
        {phase === 'title' && (
          <>
            <p className="lede">A walk to the lake, and five ways to tell if you are dreaming.</p>
            <button ref={go} className="go" onClick={onWalk}>
              Start walking
            </button>
            <Keys />
          </>
        )}
        {phase === 'paused' && (
          <>
            <button ref={go} className="go" onClick={onWalk}>
              Keep walking
            </button>
            <Settings />
            <Keys />
          </>
        )}
      </div>
    </main>
  )
}

function Keys() {
  return (
    <>
      {[KEYS, TOUCH].map((set, i) => (
        <dl key={i} className={`keys ${i ? 'for-touch' : 'for-mouse'}`}>
          {set.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ))}
    </>
  )
}

function Settings() {
  const s = useGame()
  const slider = (name: string, key: 'sensitivity' | 'volume' | 'fov', min: number, max: number, step: number, show: (v: number) => string) => (
    <label>
      <span>{name}</span>
      <input type="range" min={min} max={max} step={step} value={s[key]} onChange={(e) => s.set({ [key]: Number(e.target.value) })} />
      <output>{show(s[key])}</output>
    </label>
  )
  return (
    <section className="settings">
      <fieldset>
        <legend>Picture</legend>
        <div className="seg">
          {(Object.keys(QUALITY) as QualityName[]).map((q) => (
            <label key={q}>
              <input type="radio" name="quality" checked={s.quality === q} onChange={() => s.set({ quality: q })} />
              <span>{q[0].toUpperCase() + q.slice(1)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {slider('Field of view', 'fov', 50, 85, 1, (v) => `${v}°`)}
      {slider('Look speed', 'sensitivity', 0.3, 2.5, 0.05, (v) => `${v.toFixed(2)}×`)}
      {slider('Volume', 'volume', 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`)}
      <label>
        <span>Footstep sway</span>
        <input type="checkbox" checked={s.bob} onChange={(e) => s.set({ bob: e.target.checked })} />
      </label>
    </section>
  )
}
