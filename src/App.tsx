import { Canvas } from '@react-three/fiber'
import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import * as THREE from 'three'
import { audio } from './audio/audio'
import { Player } from './player/Player'
import { Pipeline } from './render/Pipeline'
import { useGame } from './state'
import { Hud } from './ui/Hud'
import { Screens } from './ui/Screens'
import { loadWorld, type World } from './world/assets'
import { Forest } from './world/Forest'
import { Lake, Ridges } from './world/Lake'
import { Props } from './world/Props'
import { Things } from './world/Things'
import { Sky } from './world/Sky'
import { Terrain } from './world/Terrain'
import { Undergrowth } from './world/Undergrowth'

class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="fatal">
        <h1>The picture won’t develop.</h1>
        <p>This walk needs WebGL 2 with a working graphics driver. Try another browser, or turn hardware acceleration on.</p>
        <pre>{this.state.error.message}</pre>
      </div>
    )
  }
}

/** Hands an async failure to the boundary above it. */
function Fail({ error }: { error: Error }): null {
  throw error
}

let once: Promise<World> | null = null

export function App() {
  const [world, setWorld] = useState<World | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const [locked, setLocked] = useState(false)
  const stage = useRef<HTMLDivElement>(null)
  const phase = useGame((s) => s.phase)
  const quality = useGame((s) => s.quality)

  useEffect(() => {
    once ??= loadWorld((progress, label) => useGame.getState().set({ progress, label }))
    once.then(setWorld, setError)
  }, [])

  const canvas = () => stage.current?.querySelector('canvas') ?? null
  const lock = () => {
    if (matchMedia('(pointer: coarse)').matches) return
    // Browsers refuse to re-lock for about a second after Escape; the walk still works, so just let the next click retry.
    void Promise.resolve(canvas()?.requestPointerLock?.()).catch(() => {})
  }
  const walk = () => {
    audio.start()
    audio.resume()
    useGame.getState().set({ phase: 'walking' })
    lock()
  }

  useEffect(() => {
    // Losing the pointer (Esc, alt-tab) pauses, exactly as if the menu had been opened.
    let held = false
    const change = () => {
      const now = !!document.pointerLockElement && document.pointerLockElement === canvas()
      if (held && !now && useGame.getState().phase === 'walking' && !useGame.getState().seated) useGame.getState().set({ phase: 'paused' })
      held = now
      setLocked(now)
    }
    const hidden = () => document.hidden && useGame.getState().phase === 'walking' && useGame.getState().set({ phase: 'paused' })
    document.addEventListener('pointerlockchange', change)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      document.removeEventListener('pointerlockchange', change)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [])
  useEffect(() => (phase === 'paused' ? audio.suspend() : audio.resume()), [phase])
  useEffect(() => useGame.subscribe((s, p) => s.volume !== p.volume && audio.setVolume(s.volume)), [])

  return (
    <Boundary>
      {error && <Fail error={error} />}
      <div ref={stage} className={locked ? 'stage' : 'stage loose'} data-phase={phase} onClick={() => phase === 'walking' && !document.pointerLockElement && lock()}>
        {world && (
          <Canvas
            key={quality}
            dpr={1}
            shadows={{ type: THREE.PCFShadowMap }}
            camera={{ fov: 62, near: 0.06, far: 4000 }}
            gl={{ antialias: false, alpha: false, stencil: false, depth: false, powerPreference: 'high-performance', toneMapping: THREE.NoToneMapping }}
            onCreated={() => useGame.getState().phase === 'loading' && useGame.getState().set({ phase: 'title' })}
          >
            <Player world={world} />
            <Sky world={world} />
            <Terrain world={world} />
            <Forest world={world} />
            <Things world={world} />
            <Undergrowth world={world} />
            <Lake />
            <Ridges />
            <Props world={world} />
            <Pipeline />
          </Canvas>
        )}
      </div>
      <Hud />
      <Screens onWalk={walk} />
    </Boundary>
  )
}
