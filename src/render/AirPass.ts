import { Pass } from 'postprocessing'
import * as THREE from 'three'
import { LAKE } from '../world/layout'
import { COMMON, FOG, U } from './shared'

const vertexShader = /* glsl */ `out vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }`

/**
 * The air between things. One half-resolution pass marches the view ray through height fog, asking the sun's shadow
 * map at every step whether light reaches that point (this is what draws the shafts between trunks), and gathers
 * ambient occlusion from the same depth buffer. Two cheap filters then blend the result back at full resolution.
 */
export class AirPass extends Pass {
  private gather: THREE.WebGLRenderTarget
  private soft: THREE.WebGLRenderTarget
  private march: THREE.ShaderMaterial
  private blur: THREE.ShaderMaterial
  private blend: THREE.ShaderMaterial
  private light: () => THREE.DirectionalLight | null
  private view: THREE.PerspectiveCamera

  constructor(camera: THREE.PerspectiveCamera, light: () => THREE.DirectionalLight | null, steps: number, ao: boolean) {
    super('AirPass')
    this.view = camera
    this.light = light
    this.needsDepthTexture = true
    const rt = () => {
      const t = new THREE.WebGLRenderTarget(1, 1, { count: 2, type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })
      t.textures[1].format = THREE.RGFormat
      return t
    }
    this.gather = rt()
    this.soft = rt()
    const base = { vertexShader, glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, toneMapped: false } as const

    this.march = new THREE.ShaderMaterial({
      ...base,
      uniforms: {
        ...U, uDepth: { value: null }, uShadow: { value: null }, uInv: { value: new THREE.Matrix4() }, uProj: { value: new THREE.Matrix4() }, uProjInv: { value: new THREE.Matrix4() },
        uPx: { value: new THREE.Vector2() }, uReady: { value: 0 },
      },
      defines: { STEPS: steps, AO: ao ? 1 : 0 },
      fragmentShader: /* glsl */ `
        precision highp sampler2DShadow;
        ${COMMON} ${FOG}
        uniform highp sampler2D uDepth; uniform sampler2DShadow uShadow; uniform mat4 uInv, uProj, uProjInv; uniform vec2 uPx; uniform float uReady;
        in vec2 vUv;
        layout(location = 0) out vec4 oAir; layout(location = 1) out vec2 oAux;
        float sunAt(vec3 p) {
          vec3 s = (uShadowMat * vec4(p, 1.0)).xyz;
          vec2 e = abs(s.xy - 0.5) * 2.0; float k = smoothstep(0.85, 0.98, max(e.x, e.y));
          float v = k < 1.0 && uReady > 0.5 ? texture(uShadow, vec3(s.xy, s.z - 0.0006)) : 1.0;
          return mix(v, 0.62, k);
        }
        // Drifting banks, from two scrolling slices of the shared noise.
        float banks(vec3 p) {
          vec2 w = uWind.xz * uTime * 0.12;
          float a = textureLod(uNoise, (p.xz + p.y * vec2(0.7, -0.4) - w) / 31.0, 0.0).r;
          float b = textureLod(uNoise, (p.zx * 1.1 + p.y * 1.3 - w * 1.7) / 13.0, 0.0).g;
          return 0.35 + 1.3 * a * (0.55 + 0.9 * b);
        }
        // Mist that sits on the lake in the cold.
        float steam(vec3 p) {
          vec2 q = (p.xz - vec2(${LAKE.x.toFixed(1)}, ${LAKE.z.toFixed(1)})) / vec2(${LAKE.rx.toFixed(1)}, ${LAKE.rz.toFixed(1)});
          float over = smoothstep(1.12, 0.9, length(q));
          if (over <= 0.0) return 0.0;
          float n = textureLod(uNoise, (p.xz - uWind.xz * uTime * 0.35) / 24.0 + p.y * 0.04, 0.0).r;
          return over * 0.042 * exp(-max(p.y, 0.0) * mix(1.7, 0.45, n)) * smoothstep(0.32, 0.8, n);
        }
        vec3 viewPos(vec2 uv, float z) { vec4 v = uProjInv * vec4(vec3(uv, z) * 2.0 - 1.0, 1.0); return v.xyz / v.w; }
        #if AO
        float occlusion(vec3 P, float z, float noise) {
          vec2 e = uPx;
          vec3 l = P - viewPos(vUv - vec2(e.x, 0.0), textureLod(uDepth, vUv - vec2(e.x, 0.0), 0.0).r), r = viewPos(vUv + vec2(e.x, 0.0), textureLod(uDepth, vUv + vec2(e.x, 0.0), 0.0).r) - P;
          vec3 d = P - viewPos(vUv - vec2(0.0, e.y), textureLod(uDepth, vUv - vec2(0.0, e.y), 0.0).r), u = viewPos(vUv + vec2(0.0, e.y), textureLod(uDepth, vUv + vec2(0.0, e.y), 0.0).r) - P;
          vec3 N = normalize(cross(abs(l.z) < abs(r.z) ? l : r, abs(d.z) < abs(u.z) ? d : u));
          float total = 0.0;
          for (int s = 0; s < 2; s++) {
            // one tight radius for contact, one wide for the hollows under ferns and roots
            float R = s == 0 ? 0.32 : 1.5;
            float rs = min(R * uProj[1][1] * 0.5 / -P.z, 0.28), sum = 0.0;
            for (int i = 0; i < 6; i++) {
              float a = (float(i + s * 6) + noise) * 2.39996, k = (float(i) + 0.35 + noise * 0.6) / 6.0;
              vec2 q = vUv + vec2(cos(a) * uProj[0][0] / uProj[1][1], sin(a)) * rs * k;
              vec3 v = viewPos(q, textureLod(uDepth, q, 0.0).r) - P;
              float vv = dot(v, v), f = max(R * R - vv, 0.0) / (R * R);
              sum += f * f * max((dot(v, N) - 0.015 * -P.z * 0.3) / sqrt(vv + 1e-4), 0.0);
            }
            total += sum / 6.0 * (s == 0 ? 1.5 : 2.1);
          }
          return clamp(1.0 - total, 0.0, 1.0);
        }
        #endif
        void main() {
          float z = textureLod(uDepth, vUv, 0.0).r;
          bool sky = z >= 0.99999;
          vec4 w = uInv * vec4(vec3(vUv, z) * 2.0 - 1.0, 1.0);
          vec3 rd = w.xyz / w.w - uEye; float t = length(rd); rd /= t;
          if (sky) t = 1100.0;
          float noise = tign(gl_FragCoord.xy);
          vec3 amb = fogAmbient(rd), sun = uSunCol * sunPhase(rd);

          float reach = min(t, 78.0), T = 1.0, prev = 0.0; vec3 L = vec3(0.0), p = uEye;
          for (int i = 0; i < STEPS; i++) {
            float s = reach * pow((float(i) + noise) / float(STEPS), 1.6);
            float ds = s - prev; prev = s;
            p = uEye + rd * s;
            float a = exp(-(fogDensity(p.y) * banks(p) + steam(p)) * ds);
            L += T * (1.0 - a) * (amb + sun * sunAt(p));
            T *= a;
          }
          float far = t - prev;
          if (far > 0.0) {
            float a = exp(-fogDepth(p, rd, far));
            L += T * (1.0 - a) * (amb + sun * mix(0.55, 1.0, smoothstep(0.0, 0.2, rd.y)));
            T *= a;
          }
          float ao = 1.0;
          #if AO
            if (!sky && t < 60.0) { vec3 P = viewPos(vUv, z); ao = mix(occlusion(P, z, noise), 1.0, smoothstep(30.0, 60.0, t)); }
          #endif
          oAir = vec4(L, T); oAux = vec2(ao, min(t, 3200.0));
        }`,
    })

    this.blur = new THREE.ShaderMaterial({
      ...base,
      uniforms: { tAir: { value: null }, tAux: { value: null } },
      fragmentShader: /* glsl */ `
        uniform sampler2D tAir; uniform highp sampler2D tAux; in vec2 vUv;
        layout(location = 0) out vec4 oAir; layout(location = 1) out vec2 oAux;
        void main() {
          ivec2 c = ivec2(gl_FragCoord.xy), hi = textureSize(tAir, 0) - 1;
          float d = texelFetch(tAux, c, 0).g; vec4 air = vec4(0.0); float ao = 0.0, w = 0.0;
          for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
            ivec2 q = clamp(c + ivec2(x, y), ivec2(0), hi); vec2 a = texelFetch(tAux, q, 0).rg;
            float k = exp(-float(x * x + y * y) * 0.16) / (1.0 + abs(a.g - d) * 9.0 / (0.25 + d * 0.06));
            air += texelFetch(tAir, q, 0) * k; ao += a.r * k; w += k;
          }
          oAir = air / w; oAux = vec2(ao / w, d);
        }`,
    })

    this.blend = new THREE.ShaderMaterial({
      ...base,
      uniforms: { tColor: { value: null }, tAir: { value: null }, tAux: { value: null }, uDepth: { value: null }, uInv: { value: this.march.uniforms.uInv.value }, uEye: U.uEye },
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor, tAir; uniform highp sampler2D tAux, uDepth; uniform mat4 uInv; uniform vec3 uEye; in vec2 vUv; out vec4 oColor;
        void main() {
          float z = textureLod(uDepth, vUv, 0.0).r;
          vec4 w = uInv * vec4(vec3(vUv, z) * 2.0 - 1.0, 1.0);
          float d = z >= 0.99999 ? 3200.0 : distance(w.xyz / w.w, uEye);
          vec2 g = vUv * vec2(textureSize(tAir, 0)) - 0.5; ivec2 i = ivec2(floor(g)), hi = textureSize(tAir, 0) - 1; vec2 f = g - vec2(i);
          vec4 air = vec4(0.0); float ao = 0.0, s = 0.0;
          for (int k = 0; k < 4; k++) {
            ivec2 o = ivec2(k & 1, k >> 1), q = clamp(i + o, ivec2(0), hi); vec2 a = texelFetch(tAux, q, 0).rg;
            vec2 b = mix(1.0 - f, f, vec2(o));
            float m = (b.x * b.y + 0.02) / (1.0 + abs(a.g - d) * 12.0 / (0.15 + d * 0.05));
            air += texelFetch(tAir, q, 0) * m; ao += a.r * m; s += m;
          }
          air /= s; ao /= s;
          vec3 c = textureLod(tColor, vUv, 0.0).rgb;
          // One runaway highlight would bloom into a lamp. Only the sun itself may be that bright.
          if (any(isnan(c)) || any(isinf(c))) c = vec3(0.0);
          c = min(c, vec3(z >= 0.99999 ? 400.0 : 14.0));
          // Occlusion belongs to skylight, not to surfaces the sun is hitting.
          ao = mix(ao, 1.0, 0.75 * smoothstep(0.25, 1.4, max(c.r, max(c.g, c.b))));
          oColor = vec4(min(c * ao * air.a + air.rgb, vec3(400.0)), 1.0);
        }`,
    })
    this.fullscreenMaterial = this.march
  }

  override setDepthTexture(t: THREE.Texture) {
    this.march.uniforms.uDepth.value = this.blend.uniforms.uDepth.value = t
  }

  override setSize(w: number, h: number) {
    const hw = Math.max(1, Math.ceil(w / 2))
    const hh = Math.max(1, Math.ceil(h / 2))
    this.gather.setSize(hw, hh)
    this.soft.setSize(hw, hh)
    this.march.uniforms.uPx.value.set(1 / w, 1 / h)
  }

  override render(gl: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget) {
    const u = this.march.uniforms
    const map = this.light()?.shadow.map
    u.uShadow.value = map?.depthTexture ?? null
    u.uReady.value = map ? 1 : 0
    u.uProj.value.copy(this.view.projectionMatrix)
    u.uProjInv.value.copy(this.view.projectionMatrixInverse)
    u.uInv.value.multiplyMatrices(this.view.matrixWorld, this.view.projectionMatrixInverse)
    const draw = (m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) => {
      this.fullscreenMaterial = m
      gl.setRenderTarget(to)
      gl.render(this.scene, this.camera)
    }
    draw(this.march, this.gather)
    this.blur.uniforms.tAir.value = this.gather.textures[0]
    this.blur.uniforms.tAux.value = this.gather.textures[1]
    draw(this.blur, this.soft)
    this.blend.uniforms.tColor.value = input.texture
    this.blend.uniforms.tAir.value = this.soft.textures[0]
    this.blend.uniforms.tAux.value = this.soft.textures[1]
    draw(this.blend, this.renderToScreen ? null : output)
  }

  override dispose() {
    this.gather.dispose()
    this.soft.dispose()
    for (const m of [this.march, this.blur, this.blend]) m.dispose()
    super.dispose()
  }
}
