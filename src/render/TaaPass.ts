import { Pass } from 'postprocessing'
import * as THREE from 'three'

const vertexShader = /* glsl */ `out vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }`

const halton = (i: number, b: number) => {
  let f = 1
  let r = 0
  for (; i > 0; i = Math.floor(i / b)) {
    f /= b
    r += f * (i % b)
  }
  return r
}
const PATTERN = Array.from({ length: 16 }, (_, i) => [halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5] as const)

/**
 * Temporal supersampling. Every frame is drawn from a slightly different sub-pixel position and folded into a running
 * average that follows the camera, so a needle thinner than a pixel, a dithered edge or a noisy fog sample all settle
 * into what a real lens would have integrated.
 */
export class TaaPass extends Pass {
  private view: THREE.PerspectiveCamera
  private history: THREE.WebGLRenderTarget[]
  private resolve: THREE.ShaderMaterial
  private present: THREE.ShaderMaterial
  private flip = 0
  private frame = 0
  private fresh = true
  private size = new THREE.Vector2(1, 1)
  private clean = new THREE.Matrix4()
  private proj = new THREE.Matrix4()

  constructor(camera: THREE.PerspectiveCamera) {
    super('TaaPass')
    this.view = camera
    this.needsDepthTexture = true
    const rt = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter })
    this.history = [rt(), rt()]
    const base = { vertexShader, glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, toneMapped: false } as const
    this.resolve = new THREE.ShaderMaterial({
      ...base,
      uniforms: {
        tColor: { value: null }, tHist: { value: null }, uDepth: { value: null }, uReset: { value: 1 }, uJit: { value: new THREE.Vector2() },
        uInv: { value: new THREE.Matrix4() }, uNow: { value: new THREE.Matrix4() }, uPrev: { value: new THREE.Matrix4() },
      },
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor, tHist; uniform highp sampler2D uDepth; uniform float uReset; uniform vec2 uJit; uniform highp mat4 uInv, uNow, uPrev;
        in vec2 vUv; out vec4 oColor;
        // Work in a compressed range so one glinting pixel cannot outvote its neighbours.
        vec3 squash(vec3 c) { return c / (1.0 + max(c.r, max(c.g, c.b))); }
        vec3 expand(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); }
        vec3 toY(vec3 c) { return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
        vec3 toRgb(vec3 c) { return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }
        vec4 cubic(sampler2D t, vec2 uv) { // Catmull-Rom in five taps: history stays sharp however often it is resampled
          vec2 s = vec2(textureSize(t, 0)), p = uv * s, c = floor(p - 0.5) + 0.5, f = p - c;
          vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
          vec2 w12 = w1 + w2, a = (c - 1.0) / s, b = (c + w2 / w12) / s, d = (c + 2.0) / s;
          vec4 r = texture(t, vec2(b.x, a.y)) * w12.x * w0.y + texture(t, vec2(a.x, b.y)) * w0.x * w12.y + texture(t, b) * w12.x * w12.y
                 + texture(t, vec2(d.x, b.y)) * w3.x * w12.y + texture(t, vec2(b.x, d.y)) * w12.x * w3.y;
          float w = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
          return r / w;
        }
        void main() {
          ivec2 p = ivec2(gl_FragCoord.xy), hi = textureSize(tColor, 0) - 1, at = p; float z = 1.0;
          vec3 m1 = vec3(0.0), m2 = vec3(0.0), now = vec3(0.0); float w = 0.0;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            ivec2 q = clamp(p + ivec2(x, y), ivec2(0), hi);
            float d = texelFetch(uDepth, q, 0).r; if (d < z) { z = d; at = q; }
            vec3 c = toY(squash(max(texelFetch(tColor, q, 0).rgb, vec3(0.0))));
            vec2 o = vec2(x, y) - uJit; float k = exp(-2.3 * dot(o, o));
            now += c * k; w += k; m1 += c; m2 += c * c;
          }
          now /= w; m1 /= 9.0; vec3 sd = sqrt(max(m2 / 9.0 - m1 * m1, 0.0));
          vec2 uv = (vec2(at) + 0.5) / vec2(hi + 1);
          vec4 P = uInv * vec4(vec3(uv, z) * 2.0 - 1.0, 1.0); P /= P.w;
          vec4 a = uNow * P, b = uPrev * P;
          vec2 vel = (a.xy / a.w - b.xy / b.w) * 0.5, from = vUv - vel;
          bool lost = uReset > 0.5 || b.w <= 0.0 || any(lessThan(from, vec2(0.0))) || any(greaterThan(from, vec2(1.0)));
          if (lost) { oColor = vec4(expand(toRgb(now)), 1.0); return; }
          vec4 h = cubic(tHist, from); vec3 old = toY(squash(max(h.rgb, vec3(0.0))));
          // Pull history back inside what this neighbourhood could plausibly be, along the line to its mean.
          float px = length(vel * vec2(hi)); vec3 e = sd * mix(1.6, 1.0, smoothstep(0.0, 8.0, px)) + 1e-4, dv = old - m1; vec3 r = abs(dv) / e; float far = max(r.x, max(r.y, r.z));
          if (far > 1.0) old = m1 + dv / far;
          float n = min(max(h.a, 1.0) * (1.0 - 0.5 * smoothstep(1.0, 4.0, far)), 20.0);
          float k = max(1.0 / (n + 1.0), mix(0.045, 0.10, smoothstep(0.5, 12.0, px)));
          vec3 c = expand(toRgb(mix(old, now, k)));
          oColor = vec4(max(c, vec3(0.0)), n + 1.0);
        }`,
    })
    this.present = new THREE.ShaderMaterial({
      ...base,
      uniforms: { tColor: { value: null } },
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor; out vec4 oColor;
        vec3 sq(ivec2 p) { vec3 c = texelFetch(tColor, clamp(p, ivec2(0), textureSize(tColor, 0) - 1), 0).rgb; return c / (1.0 + max(c.r, max(c.g, c.b))); }
        void main() { // averaging softens a little; give back contrast without ringing past the neighbours
          ivec2 p = ivec2(gl_FragCoord.xy); vec3 c = sq(p), l = sq(p - ivec2(1, 0)), r = sq(p + ivec2(1, 0)), u = sq(p + ivec2(0, 1)), d = sq(p - ivec2(0, 1));
          vec3 lo = min(c, min(min(l, r), min(u, d))), hi = max(c, max(max(l, r), max(u, d)));
          vec3 s = clamp(c + (c * 4.0 - l - r - u - d) * 0.16, lo, hi);
          oColor = vec4(s / max(1.0 - max(s.r, max(s.g, s.b)), 1e-3), 1.0);
        }`,
    })
    this.fullscreenMaterial = this.resolve
  }

  /** Forget the past: after a cut, a resize or a teleport. */
  cut() {
    this.fresh = true
  }

  /** Call before drawing: shifts the projection by a fraction of a pixel. */
  begin() {
    const [x, y] = PATTERN[this.frame++ % PATTERN.length]
    const { view } = this
    view.updateMatrixWorld()
    this.proj.copy(view.projectionMatrix)
    this.clean.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse)
    view.projectionMatrix.elements[8] -= (2 * x) / this.size.x
    view.projectionMatrix.elements[9] -= (2 * y) / this.size.y
    view.projectionMatrixInverse.copy(view.projectionMatrix).invert()
    const u = this.resolve.uniforms
    // a sample drawn from +jitter lands at -jitter relative to the pixel centre
    u.uJit.value.set(x, y)
    u.uInv.value.multiplyMatrices(view.matrixWorld, view.projectionMatrixInverse)
    u.uNow.value.copy(this.clean)
  }

  /** Call after drawing: puts the projection back. */
  end() {
    this.view.projectionMatrix.copy(this.proj)
    this.view.projectionMatrixInverse.copy(this.proj).invert()
    this.resolve.uniforms.uPrev.value.copy(this.clean)
  }

  override setDepthTexture(t: THREE.Texture) {
    this.resolve.uniforms.uDepth.value = t
  }
  override setSize(w: number, h: number) {
    if (w === this.size.x && h === this.size.y) return
    this.size.set(w, h)
    for (const t of this.history) t.setSize(w, h)
    this.fresh = true
  }
  override render(gl: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget) {
    const [prev, next] = this.flip ? [this.history[1], this.history[0]] : this.history
    this.flip ^= 1
    const u = this.resolve.uniforms
    u.tColor.value = input.texture
    u.tHist.value = prev.texture
    u.uReset.value = this.fresh ? 1 : 0
    this.fresh = false
    this.fullscreenMaterial = this.resolve
    gl.setRenderTarget(next)
    gl.render(this.scene, this.camera)
    this.present.uniforms.tColor.value = next.texture
    this.fullscreenMaterial = this.present
    gl.setRenderTarget(this.renderToScreen ? null : output)
    gl.render(this.scene, this.camera)
  }
  override dispose() {
    for (const t of this.history) t.dispose()
    this.resolve.dispose()
    this.present.dispose()
    super.dispose()
  }
}
