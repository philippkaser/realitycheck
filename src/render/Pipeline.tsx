import { useFrame, useThree } from '@react-three/fiber'
import { BlendFunction, BloomEffect, EffectComposer, EffectPass, RenderPass } from 'postprocessing'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { walker } from '../player/Player'
import { quality, useGame } from '../state'
import { damp, lerp } from '../gen/random'
import { AirPass } from './AirPass'
import { FilmEffect } from './FilmEffect'
import { governor } from './quality'
import { LAYER, U } from './shared'
import { TaaPass } from './TaaPass'

const FIXED = new URLSearchParams(location.search).has('fixed')

export function Pipeline() {
  const { gl, scene, camera, size } = useThree()
  const q = quality()

  const { composer, film, taa } = useMemo(() => {
    camera.layers.enable(LAYER.DETAIL)
    gl.autoClear = false
    const composer = new EffectComposer(gl, { frameBufferType: THREE.HalfFloatType, multisampling: 0 })
    composer.addPass(new RenderPass(scene, camera))
    let sun: THREE.DirectionalLight | null = null
    const light = () => (sun ??= (scene.getObjectByProperty('isDirectionalLight', true) as THREE.DirectionalLight) ?? null)
    composer.addPass(new AirPass(camera as THREE.PerspectiveCamera, light, q.fogSteps, q.ao))
    const taa = new TaaPass(camera as THREE.PerspectiveCamera)
    composer.addPass(taa)
    const bloom = new BloomEffect({ blendFunction: BlendFunction.ADD, mipmapBlur: true, luminanceThreshold: 1.1, luminanceSmoothing: 0.6, intensity: 0.42, radius: 0.78 })
    const film = new FilmEffect()
    composer.addPass(new EffectPass(camera, bloom, film))
    return { composer, film, taa }
  }, [gl, scene, camera, q])
  useEffect(() => () => {
    composer.dispose()
    governor.detail = 1
  }, [composer])

  const s = useMemo(() => ({ frame: 0, scale: 1, acc: 0, n: 0, calm: 0, w: 0, h: 0, r: 0, fade: 0, at: new THREE.Vector3() }), [])
  s.w = 0 // force a resize after any re-render

  useFrame(() => {
    // Shadows are redrawn on a cadence; after dark there is nothing to redraw.
    s.frame++
    gl.shadowMap.needsUpdate = s.frame < 4 || (s.frame % q.shadowEvery === 0 && U.uDay.value > 0.01)
  }, -20)

  useFrame((_, dt) => {
    // Trade detail for smoothness, slowly and with hysteresis.
    if (!FIXED && document.visibilityState === 'visible' && dt < 0.25) {
      s.acc += dt
      if (++s.n >= 45) {
        const ms = (s.acc / s.n) * 1000
        s.acc = s.n = 0
        if (ms > 20.5) {
          // Fewer pixels first. If that is not enough the triangles are the trouble, so pull the detail in too.
          if (s.scale > 0.72 || governor.detail <= 0.5) s.scale = Math.max(0.55, s.scale * (ms > 30 ? 0.82 : 0.92))
          else governor.detail = Math.max(0.5, governor.detail * 0.85)
          s.calm = 0
        } else if (ms < 17.2 && (s.scale < 1 || governor.detail < 1) && ++s.calm > 5) {
          if (governor.detail < 1) governor.detail = Math.min(1, governor.detail * 1.08)
          else s.scale = Math.min(1, s.scale * 1.06)
          s.calm = 2
        }
      }
    }
    const ratio = Math.min(window.devicePixelRatio, q.dpr) * s.scale
    if (size.width !== s.w || size.height !== s.h || ratio !== s.r) {
      s.w = size.width
      s.h = size.height
      s.r = ratio
      gl.setPixelRatio(ratio)
      composer.setSize(size.width, size.height)
    }
    const { phase } = useGame.getState()
    s.fade = lerp(s.fade, phase === 'ending' ? 1 : 0, damp(phase === 'ending' ? 0.55 : 5, dt))
    film.set('uExposure', 1.15 * walker.exposure)
    film.set('uT', FIXED ? 0.5 : U.uTime.value % 61)
    film.set('uFade', s.fade < 0.002 ? 0 : s.fade)
    film.set('uDusk', 1 - U.uDay.value)
    U.uFrame.value = (U.uFrame.value + 1) % 64
    if (s.at.distanceToSquared(camera.position) > 4) taa.cut()
    s.at.copy(camera.position)
    taa.begin()
    composer.render(dt)
    taa.end()
  }, 1)
  return null
}
