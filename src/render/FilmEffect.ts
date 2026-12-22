import { BlendFunction, Effect, EffectAttribute } from 'postprocessing'
import * as THREE from 'three'

/** Exposure, AgX tone curve, a gentle print grade, lens fall-off and grain. */
export class FilmEffect extends Effect {
  constructor() {
    super(
      'Film',
      /* glsl */ `
      uniform float uExposure, uT, uFade, uDusk;
      vec3 agxCurve(vec3 x) { vec3 x2 = x * x, x4 = x2 * x2;
        return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232; }
      vec3 agx(vec3 c) {
        const mat3 A = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
        c = A * max(c, vec3(0.0));
        c = clamp((log2(max(c, 1e-8)) + 12.47393) / 16.5, 0.0, 1.0);
        return agxCurve(c); }
      vec3 agxOut(vec3 c) {
        const mat3 B = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
        return pow(max(B * c, vec3(0.0)), vec3(2.2)); }
      float grain(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 d = (uv - 0.5) * vec2(min(aspect, 1.6), 1.0);
        float r2 = dot(d, d);
        vec3 c = inputColor.rgb * uExposure * mix(1.0, 0.62, smoothstep(0.08, 0.95, r2));
        c = agx(c);
        // Print: a firmer toe, warm lights over cool shadows.
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = pow(max(c, 0.0), vec3(1.24)) * 1.075;
        c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, mix(1.24, 1.05, uDusk));
        c += mix(vec3(-0.004, 0.001, 0.008), vec3(0.012, 0.004, -0.010), smoothstep(0.15, 0.75, l));
        c = agxOut(c);
        float g = grain(gl_FragCoord.xy + fract(uT) * 971.0) + grain(gl_FragCoord.yx * 1.37 + fract(uT * 1.7) * 613.0) - 1.0;
        c *= 1.0 + g * 0.055 * (1.0 - 0.6 * l);
        c += g * 0.0016;
        outputColor = vec4(mix(c, vec3(1.0, 0.97, 0.92), uFade), inputColor.a);
      }`,
      {
        blendFunction: BlendFunction.SRC,
        attributes: EffectAttribute.NONE,
        uniforms: new Map<string, THREE.Uniform>([['uExposure', new THREE.Uniform(1)], ['uT', new THREE.Uniform(0)], ['uFade', new THREE.Uniform(0)], ['uDusk', new THREE.Uniform(0)]]),
      },
    )
  }
  set(k: 'uExposure' | 'uT' | 'uFade' | 'uDusk', v: number) {
    this.uniforms.get(k)!.value = v
  }
}
