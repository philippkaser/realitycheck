import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo } from 'react'
import * as THREE from 'three'
import { makeNoise } from '../gen/random'
import { MIRROR, PlanarReflector } from '../render/PlanarReflector'
import { COMMON, FOG, U } from '../render/shared'
import { quality } from '../state'
import { LAKE, WATER_Y } from './layout'

const box = new THREE.Box3(new THREE.Vector3(LAKE.x - LAKE.rx - 16, -0.2, LAKE.z - LAKE.rz - 16), new THREE.Vector3(LAKE.x + LAKE.rx + 16, 0.2, LAKE.z + LAKE.rz + 16))
const frustum = new THREE.Frustum()
const m4 = new THREE.Matrix4()
const near = new THREE.Vector3()

export function Lake() {
  const q = quality()
  const { mesh, mirror } = useMemo(() => {
    const mirror = new PlanarReflector(q.msaa ? 2 : 0)
    mirror.origin.set(LAKE.x, WATER_Y, LAKE.z)
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...U, ...mirror.uniforms },
      transparent: true,
      depthWrite: true,
      vertexShader: 'varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: /* glsl */ `
        ${COMMON} ${FOG} ${MIRROR}
        varying vec3 vW;
        vec2 ripple(vec2 p, float s) {
          float e = 0.004;
          float a = texture2D(uNoise, p * s).r, b = texture2D(uNoise, p * s + vec2(e, 0.0)).r, c = texture2D(uNoise, p * s + vec2(0.0, e)).r;
          return vec2(a - b, a - c) / e * s;
        }
        void main() {
          vec3 V = uEye - vW; float dist = length(V); V /= dist;
          float depth = max(-groundAt(vW.xz), 0.0);
          vec2 p = vW.xz; float t = uTime;
          // Breathing patches of wind on otherwise still water.
          float patchy = smoothstep(0.42, 0.75, texture2D(uNoise, p / 95.0 + t * 0.0016).r + uGust * 0.12);
          float fade = 1.0 / (1.0 + dist * 0.018);
          vec2 n = ripple(p + vec2(t * 0.22, t * 0.13), 0.11) * 0.040 + ripple(p * 1.3 - vec2(t * 0.17, -t * 0.21), 0.29) * 0.016 * patchy
                 + ripple(p.yx + vec2(-t * 0.31, t * 0.12), 0.83) * 0.0065 * patchy * fade;
          n *= mix(0.35, 1.0, smoothstep(0.0, 0.7, depth));
          vec3 N = normalize(vec3(n.x, 1.0, n.y));
          vec4 m = uMirrorMat * vec4(vW, 1.0);
          vec2 uv = clamp(m.xy / m.w + vec2(N.x, N.z) * vec2(0.55, 0.9) * (0.35 + 0.65 * smoothstep(0.0, 14.0, dist)), vec2(0.002), vec2(0.998));
          float c = clamp(dot(N, V), 0.0, 1.0);
          float F = 0.02 + 0.98 * pow(1.0 - c, 5.0);
          vec3 refl = mirrored(uv, vW);
          // The real sun disc is far brighter than the mirror target resolves: add its glitter analytically.
          vec3 H = normalize(V + uSunDir);
          float spec = pow(max(dot(N, H), 0.0), 1400.0) * 90.0 + pow(max(dot(N, H), 0.0), 160.0) * 1.4;
          refl += uSunCol * spec * 0.35;
          vec3 body = vec3(0.020, 0.026, 0.017) * (uSkyCol * 1.4 + uSunCol * 0.22);
          float T = exp(-depth * 1.35 / max(c, 0.25));
          float film = smoothstep(0.0, 0.05, depth);
          float alpha = clamp(F + (1.0 - F) * (1.0 - T), 0.0, 1.0) * film;
          vec3 col = (refl * F + body * (1.0 - F) * (1.0 - T)) / max(F + (1.0 - F) * (1.0 - T), 1e-3);
          gl_FragColor = vec4(col, alpha);
        }`,
    })
    const g = new THREE.CircleGeometry(1, 96)
    g.rotateX(-Math.PI / 2)
    const mesh = new THREE.Mesh(g, mat)
    mesh.scale.set(LAKE.rx + 20, 1, LAKE.rz + 20)
    mesh.position.set(LAKE.x, WATER_Y, LAKE.z)
    mesh.renderOrder = 5
    return { mesh, mirror }
  }, [q])
  useEffect(() => () => mirror.dispose(), [mirror])

  useFrame(({ gl, scene, camera }) => {
    // Only pay for the mirror image when open water is on screen and close enough to matter.
    const d = box.clampPoint(camera.position, near).distanceTo(camera.position)
    frustum.setFromProjectionMatrix(m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    mesh.visible = frustum.intersectsBox(box)
    if (mesh.visible && d < 95) mirror.render(gl, scene, camera as THREE.PerspectiveCamera, q.reflection, mesh)
  }, -1)

  return <primitive object={mesh} />
}

/** Forested ridgelines beyond the height field, there to be swallowed by haze. */
export function Ridges() {
  const mesh = useMemo(() => {
    const { fbm, noise } = makeNoise(31)
    const pos: number[] = []
    const idx: number[] = []
    const shade: number[] = []
    for (const [layer, r, base, amp] of [[0, 520, 34, 60], [1, 900, 70, 130], [2, 1500, 120, 260]] as const) {
      const n = 720
      const start = pos.length / 3
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * Math.PI * 2
        const cx = Math.cos(a)
        const cz = Math.sin(a)
        // Keep the notch the sun sits in open.
        const gap = Math.exp(-(((Math.atan2(cx, -cz) - 0.2) / 0.42) ** 2))
        const h = (base + amp * Math.max(0, 0.5 + 0.95 * fbm(cx * 2.4 + layer * 9, cz * 2.4, 5))) * (1 - 0.62 * gap)
        const teeth = (Math.abs(noise(i * 1.9, layer * 5.5)) * 6 + Math.abs(noise(i * 0.7, layer + 0.5)) * 4) * (1 - layer * 0.25)
        pos.push(cx * r, h + teeth, LAKE.z * 0.4 + cz * r, cx * r * 0.82, -25, LAKE.z * 0.4 + cz * r * 0.82)
        const s = 0.8 + 0.4 * noise(i * 0.05, layer * 3)
        shade.push(s, s * 0.8)
        if (i < n) idx.push(start + i * 2, start + i * 2 + 1, start + i * 2 + 2, start + i * 2 + 2, start + i * 2 + 1, start + i * 2 + 3)
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('aShade', new THREE.Float32BufferAttribute(shade, 1))
    g.setIndex(idx)
    const m = new THREE.ShaderMaterial({
      uniforms: { uSkyCol: U.uSkyCol, uNoise: U.uNoise }, side: THREE.DoubleSide,
      vertexShader: 'attribute float aShade; varying float vS; varying vec3 vW; void main() { vS = aShade; vW = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform vec3 uSkyCol; uniform sampler2D uNoise; varying float vS; varying vec3 vW;
        void main() { float n = texture2D(uNoise, vec2(atan(vW.x, vW.z) * 9.0, vW.y * 0.021)).g; gl_FragColor = vec4(uSkyCol * mix(vec3(0.05, 0.065, 0.045), vec3(0.16, 0.11, 0.05), n) * vS, 1.0); }`,
    })
    const mesh = new THREE.Mesh(g, m)
    mesh.frustumCulled = false
    return mesh
  }, [])
  return <primitive object={mesh} />
}
