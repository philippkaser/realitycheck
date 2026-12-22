import { create } from 'zustand'
import { QUALITY, type QualityName } from './render/quality'
import type { CheckId } from './story/script'

export type Phase = 'loading' | 'title' | 'walking' | 'paused' | 'ending'

type Settings = { quality: QualityName; sensitivity: number; volume: number; bob: boolean; fov: number }

type State = Settings & {
  phase: Phase
  progress: number
  label: string
  /** the reality checks completed so far, in order */
  checks: CheckId[]
  prompt: string | null
  line: { text: string; id: number } | null
  listOpen: boolean
  sunOn: boolean
  seated: boolean
  set: (p: Partial<State>) => void
}

const KEY = 'reality-check/settings'
const guess = (): QualityName => {
  const touch = matchMedia('(pointer: coarse)').matches
  return touch ? 'low' : (navigator.hardwareConcurrency ?? 4) >= 8 ? 'high' : 'medium'
}
const saved = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>
  } catch {
    return {}
  }
})()
const asked = new URLSearchParams(location.search).get('quality') as QualityName | null

export const useGame = create<State>((set) => ({
  sensitivity: 1, volume: 0.8, bob: true, fov: 62, ...saved,
  quality: asked && asked in QUALITY ? asked : saved.quality && saved.quality in QUALITY ? saved.quality : guess(),
  phase: 'loading', progress: 0, label: '', checks: [], prompt: null, line: null, listOpen: false, sunOn: true, seated: false,
  set,
}))

useGame.subscribe((s, p) => {
  if (s.quality !== p.quality || s.sensitivity !== p.sensitivity || s.volume !== p.volume || s.bob !== p.bob || s.fov !== p.fov) {
    try {
      localStorage.setItem(KEY, JSON.stringify({ quality: s.quality, sensitivity: s.sensitivity, volume: s.volume, bob: s.bob, fov: s.fov }))
    } catch {
      /* private mode: settings just won't persist */
    }
  }
})

export const quality = () => QUALITY[useGame.getState().quality]
