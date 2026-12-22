import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { quality } from '../state'
import { LAYER, SUN_AZIMUTH, SUN_COLOR, SUN_DIR, U } from '../render/shared'
import type { World } from './assets'

const fragment = /* glsl */ `
uniform sampler2D uSky, uGain;
uniform vec3 uSunDir;
uniform float uDay;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float e = max(asin(clamp(d.y, -1.0, 1.0)) * 57.29578, 0.0);
  // The photographed sun sits at 11.6 degrees and there is a city on the horizon. Stretch the lower sky
  // so the sun rises to our light's elevation and the skyline drops out of frame.
  float es = 2.9 + 87.1 * pow(e / 90.0, 1.583);
  vec2 uv = vec2(fract(0.6025 + (atan(d.x, -d.z) - ${SUN_AZIMUTH.toFixed(4)}) / 6.2831853), es / 90.0);
  vec3 gain = texture2D(uGain, uv).rgb;
  vec3 c = texture2D(uSky, uv).rgb * gain * gain * 32.0;
  float s = max(dot(d, uSunDir), 0.0);
  #ifdef ENV
    c = d.y < 0.0 ? mix(vec3(0.115, 0.082, 0.045), c, smoothstep(-0.12, 0.0, d.y)) : c;
  #else
    c += vec3(1.0, 0.72, 0.42) * (smoothstep(0.99988, 0.99996, s) * 160.0 + pow(s, 1400.0) * 9.0 + pow(s, 90.0) * 0.9);
  #endif
  c = mix(c * vec3(0.030, 0.046, 0.085), c, uDay);
  gl_FragColor = vec4(min(c, vec3(200.0)), 1.0);
}`
const vertex = /* glsl */ `
varying vec3 vDir;
void main() { vDir = position; vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0); gl_Position = p.xyww; }`

const snapM = new THREE.Matrix4()
const v = new THREE.Vector3()

export function Sky({ world }: { world: World }) {
  const { gl, scene } = useThree()
  const q = quality()
  const light = useRef<THREE.DirectionalLight>(null!)

  const sky = useMemo(() => {
    const make = (env: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: { uSky: { value: world.tex.sky }, uGain: { value: world.tex.sky_gain }, uSunDir: U.uSunDir, uDay: env ? { value: 1 } : U.uDay },
        defines: env ? { ENV: 1 } : {}, vertexShader: vertex, fragmentShader: fragment,
        side: THREE.BackSide, depthWrite: false, depthTest: !env, toneMapped: false,
      })
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), make(false))
    mesh.frustumCulled = false
    mesh.renderOrder = -1000
    return { mesh, make }
  }, [world])

  // Image-based light from the same photographed sky, minus the sun disc (the directional light is the sun).
  useEffect(() => {
    const s = new THREE.Scene()
    const m = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), sky.make(true))
    m.frustumCulled = false
    s.add(m)
    const pm = new THREE.PMREMGenerator(gl)
    const rt = pm.fromScene(s, 0, 0.1, 100)
    scene.environment = rt.texture
    pm.dispose()
    return () => {
      scene.environment = null
      rt.dispose()
    }
  }, [gl, scene, sky])

  useEffect(() => {
    const l = light.current
    const R = 56
    const c = l.shadow.camera
    c.left = c.bottom = -R
    c.right = c.top = R
    c.near = 1
    c.far = 320
    c.layers.enable(LAYER.DETAIL)
    c.layers.enable(LAYER.SHADOW_ONLY)
    c.updateProjectionMatrix()
    l.shadow.mapSize.set(q.shadow, q.shadow)
    l.shadow.bias = -0.0004
    l.shadow.normalBias = 0.035
    l.shadow.radius = 2.4
    l.shadow.autoUpdate = true
    gl.shadowMap.autoUpdate = false
    scene.add(l.target)
    // World -> shadow-texel basis, used to snap the frustum so shadows never crawl.
    snapM.lookAt(SUN_DIR, new THREE.Vector3(), new THREE.Vector3(0, 1, 0))
    return () => void scene.remove(l.target)
  }, [gl, scene, q.shadow])

  useFrame(({ camera }) => {
    const l = light.current
    const day = U.uDay.value
    l.color.copy(SUN_COLOR)
    l.intensity = 12.5 * day
    U.uSunCol.value.copy(SUN_COLOR).multiplyScalar(3.4 * day)
    U.uSkyCol.value.setRGB(0.37, 0.48, 0.56).multiplyScalar(0.94 * day + 0.045).lerp(v0.setRGB(0.012, 0.02, 0.04), 1 - day)
    scene.environmentIntensity = 0.9 * day + 0.045 * (1 - day)
    if (gl.shadowMap.needsUpdate) {
      // Look ahead of the player, then snap to whole texels in light space.
      camera.getWorldDirection(v)
      v.y = 0
      v.normalize().multiplyScalar(24).add(camera.position)
      const texel = (56 * 2) / q.shadow
      const inv = inverse.copy(snapM).invert()
      v.applyMatrix4(inv)
      v.x = Math.round(v.x / texel) * texel
      v.y = Math.round(v.y / texel) * texel
      v.applyMatrix4(snapM)
      l.target.position.copy(v)
      l.position.copy(v).addScaledVector(SUN_DIR, 190)
      l.target.updateMatrixWorld()
      l.updateMatrixWorld()
      l.shadow.updateMatrices(l)
      U.uShadowMat.value.copy(l.shadow.matrix)
    }
  }, -2)

  return (
    <>
      <primitive object={sky.mesh} />
      <directionalLight ref={light} castShadow />
    </>
  )
}
const v0 = new THREE.Color()
const inverse = new THREE.Matrix4()
