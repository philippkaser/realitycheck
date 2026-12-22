import * as THREE from 'three'
import { rng } from '../gen/random'
import { CELL, RES, SIZE, X0, Z0 } from '../world/layout'

/** Direction *towards* the sun. The HDR sky is rotated and warped so its real sun lands exactly here. */
export const SUN_ELEVATION = 21
export const SUN_AZIMUTH = 0.2 // radians from -Z towards +X
export const SUN_DIR = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - SUN_ELEVATION), Math.PI - SUN_AZIMUTH)
export const SUN_COLOR = new THREE.Color(1, 0.68, 0.38)

/** Layers: what each camera sees. Reflections skip DETAIL; SHADOW_ONLY is seen by the sun alone. */
export const LAYER = { MAIN: 0, DETAIL: 1, SHADOW_ONLY: 2 } as const

/** Uniform objects shared by reference across every material in the world. */
export const U = {
  uTime: { value: 0 },
  /** counts frames; drives noise that the temporal pass averages away */
  uFrame: { value: 0 },
  uWind: { value: new THREE.Vector3(0.8, 0, 0.35) }, // xz direction * strength
  uGust: { value: 0.5 },
  uEye: { value: new THREE.Vector3() },
  uSunDir: { value: SUN_DIR.clone() },
  uSunCol: { value: new THREE.Color() },
  uSkyCol: { value: new THREE.Color() },
  uDay: { value: 1 },
  uFog: { value: new THREE.Vector4(0.0102, 0.055, 0.0004, 0.76) }, // density at y=0, falloff, floor, HG g
  uHeight: { value: null as THREE.Texture | null },
  uGroundN: { value: null as THREE.Texture | null },
  uSplat: { value: null as THREE.Texture | null },
  uNoise: { value: null as THREE.Texture | null },
  uShadowMat: { value: new THREE.Matrix4() },
  /** the square around the walker where relief geometry replaces the plain terrain: x0, z0, x1, z1 */
  uRelief: { value: new THREE.Vector4() },
}

export const COMMON = /* glsl */ `
uniform float uTime, uFrame, uGust, uDay;
uniform vec3 uWind, uEye, uSunDir, uSunCol, uSkyCol;
uniform vec4 uFog, uRelief;
uniform highp sampler2D uHeight;
uniform sampler2D uSplat, uGroundN, uNoise;
uniform mat4 uShadowMat;
const vec2 W0 = vec2(${X0.toFixed(1)}, ${Z0.toFixed(1)});
vec2 worldUv(vec2 p) { return (p - W0) / ${SIZE.toFixed(1)}; }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
/** The same, but a new pattern every frame. */
float tign(vec2 p) { return ign(p + 5.588238 * uFrame); }
float groundAt(vec2 p) {
  vec2 t = clamp((p - W0) / ${CELL.toFixed(4)} - 0.5, vec2(0.0), vec2(${(RES - 1.001).toFixed(3)}));
  ivec2 i = ivec2(t); vec2 f = t - vec2(i);
  return mix(mix(texelFetch(uHeight, i, 0).r, texelFetch(uHeight, i + ivec2(1, 0), 0).r, f.x),
             mix(texelFetch(uHeight, i + ivec2(0, 1), 0).r, texelFetch(uHeight, i + ivec2(1, 1), 0).r, f.x), f.y);
}
`

/** Exponential height fog with a sun lobe. Shared by the volumetric pass, the lake and the mirror. */
export const FOG = /* glsl */ `
float fogDensity(float y) { return uFog.x * exp(-uFog.y * max(y, -4.0)) + uFog.z; }
float fogDepth(vec3 ro, vec3 rd, float t) {
  float x = uFog.y * rd.y * t;
  float i = abs(x) < 1e-3 ? t : t * (1.0 - exp(-clamp(x, -12.0, 60.0))) / x;
  return uFog.x * exp(-uFog.y * max(ro.y, -4.0)) * i + uFog.z * t;
}
float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5); }
float sunPhase(vec3 rd) { float c = dot(rd, uSunDir); return hg(c, uFog.w) * 0.045 + hg(c, 0.25) * 0.05; }
vec3 fogAmbient(vec3 rd) { return uSkyCol * (0.82 + 0.3 * rd.y); }
vec3 applyFog(vec3 col, vec3 ro, vec3 rd, float t, float vis) {
  float T = exp(-fogDepth(ro, rd, t));
  return col * T + (fogAmbient(rd) + uSunCol * sunPhase(rd) * vis) * (1.0 - T);
}
`

// three rotates five shadow taps per pixel, which leaves visible stipple in wide penumbrae. Eight taps with the
// trigonometry done once cost about the same and settle into a clean gradient.
{
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment
  const taps = /shadow = \(\s*texture\( shadowMap, vec3\( shadowCoord\.xy \+ vogelDiskSample\( 0, 5, phi \)[\s\S]*?\) \* 0\.2;/
  if (!taps.test(chunk)) throw new Error('shadow filter: three changed its PCF chunk')
  const N = 8
  const at = Array.from({ length: N }, (_, i) => {
    const r = Math.sqrt((i + 0.5) / N)
    return `vec2(${(Math.cos(i * 2.39996) * r).toFixed(5)}, ${(Math.sin(i * 2.39996) * r).toFixed(5)})`
  })
  THREE.ShaderChunk.shadowmap_pars_fragment = chunk.replace(
    taps,
    `{ float c_ = cos(phi), s_ = sin(phi); mat2 spin = mat2(c_, s_, -s_, c_); shadow = 0.0;
      ${at.map((v) => `shadow += texture(shadowMap, vec3(shadowCoord.xy + spin * ${v} * radius, shadowCoord.z));`).join('\n')}
      shadow *= ${(1 / N).toFixed(4)}; }`,
  )
}

type Pairs = [string, string][]
export type PatchOptions = {
  key: string
  uniforms?: Record<string, THREE.IUniform>
  defines?: Record<string, string | number>
  vPars?: string
  /** runs after <begin_vertex>; may edit `transformed` */
  vBody?: string
  /** runs after <beginnormal_vertex>; may edit `objectNormal` */
  vNormal?: string
  fPars?: string
  fReplace?: Pairs
  vReplace?: Pairs
  /** GLSL expression for extra ambient occlusion in the fragment shader */
  ao?: string
  /** GLSL statements that set gThrough, the colour light picks up passing through a leaf */
  through?: string
  /** *_n textures carry normal.xy + roughness */
  packed?: boolean
  /** use smooth, unflipped normals on both faces */
  foliage?: boolean
  /** alpha cut-out with mip-corrected coverage; value = texture width, or 'coverage' where alpha already is just that */
  cutout?: number | 'coverage'
}

const DIRECT = /* glsl */ `
vec3 gThrough = vec3(0.0);
/** Extra sun occlusion a material works out for itself, such as relief shading its own hollows. */
float gSun = 1.0;
/** Sun occlusion past the edge of the shadow map, where only the canopy map knows about trees. */
float farSun() {
  vec3 s = (uShadowMat * vec4(vW, 1.0)).xyz;
  vec2 e = abs(s.xy - 0.5) * 2.0;
  float k = smoothstep(0.82, 0.98, max(e.x, e.y));
  vec2 up = vW.xz + uSunDir.xz * 7.0;
  float c = max(texture2D(uSplat, worldUv(up)).a, texture2D(uSplat, worldUv(up + uSunDir.xz * 9.0)).a);
  return mix(1.0, 1.0 - 0.86 * c * vShade, k);
}
void RE_Direct_World(const in IncidentLight l, const in vec3 p, const in vec3 n, const in vec3 v, const in vec3 cn, const in PhysicalMaterial m, inout ReflectedLight r) {
  IncidentLight k = l;
  bool isSun = dot(l.direction, normalize((viewMatrix * vec4(uSunDir, 0.0)).xyz)) > 0.9999;
  if (isSun) k.color *= farSun() * gSun;
  RE_Direct_Physical(k, p, n, v, cn, m, r);
  if (gThrough.r + gThrough.g > 0.0) {
    float back = clamp(0.5 - 0.5 * dot(n, l.direction), 0.0, 1.0);
    float fwd = pow(clamp(-dot(v, l.direction), 0.0, 1.0), 6.0);
    r.directDiffuse += k.color * gThrough * (back * 0.75 + fwd * 1.5) * RECIPROCAL_PI;
  }
}
#undef RE_Direct
#define RE_Direct RE_Direct_World
`

const PACKED_NORMAL = /* glsl */ `
#ifdef USE_NORMALMAP_TANGENTSPACE
{ vec3 k = texture2D(normalMap, vNormalMapUv).xyz; vec2 q = (k.xy * 2.0 - 1.0) * normalScale;
  normal = normalize(tbn * vec3(q, sqrt(max(0.05, 1.0 - dot(q, q))))); }
#endif
`

const swap = (src: string, pairs: Pairs) => {
  for (const [a, b] of pairs) {
    if (!src.includes(a)) throw new Error(`shader patch: "${a}" not found`)
    src = src.replace(a, () => b)
  }
  return src
}

function vertexPatch(o: PatchOptions, src: string) {
  return swap(src, [
    ['#include <common>', `#include <common>\n${COMMON}\nvarying vec3 vW;\nvarying float vShade;\n${o.vPars ?? ''}`],
    ...(o.vNormal ? ([['#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${o.vNormal}`]] as Pairs) : []),
    ['#include <begin_vertex>', `#include <begin_vertex>\nvShade = 1.0;\n${o.vBody ?? ''}`],
    ['#include <project_vertex>', `#include <project_vertex>
      { vec4 w_ = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        w_ = instanceMatrix * w_;
      #endif
      vW = (modelMatrix * w_).xyz; }`],
    ...(o.vReplace ?? []),
  ])
}

const cutout = (size: number | 'coverage') => size === 'coverage' ? 'if (diffuseColor.a <= tign(gl_FragCoord.xy)) discard;' : /* glsl */ `
{ vec2 dx = dFdx(vMapUv) * ${size.toFixed(1)}, dy = dFdy(vMapUv) * ${size.toFixed(1)};
  float lod = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
  // Close up: a crisp edge. Far away one pixel spans many leaves, so alpha means "how much of it is leaf". Either way
  // the pixel is kept that fraction of the time, and the temporal pass turns "some of the time" into "partly there".
  float a = diffuseColor.a, soft = smoothstep(0.8, 3.0, lod);
  a = mix(clamp((a - 0.45) / max(fwidth(a), 1e-3) + 0.5, 0.0, 1.0), min(a * 1.18, 1.0), soft);
  if (a <= tign(gl_FragCoord.xy)) discard;
}
`

export function patch<T extends THREE.MeshStandardMaterial>(mat: T, o: PatchOptions): T {
  const uniforms = { ...U, ...o.uniforms }
  if (o.defines) mat.defines = { ...mat.defines, ...o.defines }
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, uniforms)
    s.vertexShader = vertexPatch(o, s.vertexShader)
    s.fragmentShader = swap(s.fragmentShader, [
      ['#include <common>', `#include <common>\n${COMMON}\nvarying vec3 vW;\nvarying float vShade;\n${o.fPars ?? ''}`],
      ['#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>\n${DIRECT}`],
      ...(o.cutout ? ([['#include <alphatest_fragment>', cutout(o.cutout)]] as Pairs) : []),
      ...(o.packed
        ? ([
            ['#include <roughnessmap_fragment>', 'float roughnessFactor = roughness * texture2D(normalMap, vNormalMapUv).b;'],
            ['#include <normal_fragment_maps>', PACKED_NORMAL],
          ] as Pairs)
        : []),
      ...(o.foliage
        ? ([['#include <normal_fragment_begin>', `float faceDirection = 1.0; vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;
            #ifdef USE_NORMALMAP_TANGENTSPACE
              mat3 tbn = getTangentFrame(-vViewPosition, normal, vNormalMapUv);
            #endif`]] as Pairs)
        : []),
      ...(o.fReplace ?? []),
      ['#include <lights_physical_fragment>', `${o.through ?? ''}
        #include <lights_physical_fragment>
        // A rough surface is full of little shadows at grazing angles; without this everything wears a grey sheen.
        material.specularF90 = ${o.foliage ? '0.12' : 'mix(1.0, 0.1, smoothstep(0.25, 0.75, material.roughness))'};
        ${o.foliage ? 'material.specularColor *= 0.6;' : ''}`],
      ['#include <aomap_fragment>', `{
        // Skylight barely reaches the forest floor: attenuate by canopy density, then by baked occlusion.
        float c_ = texture2D(uSplat, worldUv(vW.xz)).a * vShade;
        float b_ = ${o.ao ?? '1.0'};
        // What does arrive has come down through leaves or up off the litter, so it is warmer and greener than the sky.
        vec3 o_ = mix(vec3(1.0, 0.97, 0.92), vec3(0.40, 0.385, 0.30), c_) * mix(vec3(b_ * b_), vec3(b_), vec3(0.62, 0.5, 0.42));
        reflectedLight.indirectDiffuse *= o_;
        reflectedLight.indirectSpecular *= o_ * b_ * mix(1.0, 0.4, c_);
      }`],
    ])
  }
  mat.customProgramCacheKey = () => o.key
  return mat
}

/** Depth material that reproduces the same vertex animation and cut-out for the shadow pass. */
export function depthFor(o: PatchOptions, map: THREE.Texture | null) {
  const m = new THREE.MeshDepthMaterial({ map, alphaTest: map ? 0.45 : 0, side: THREE.DoubleSide })
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U, o.uniforms)
    s.vertexShader = swap(s.vertexShader, [
      ['#include <common>', `#include <common>\n${COMMON}\nvarying float vShade;\n${o.vPars ?? ''}`],
      ['#include <begin_vertex>', `#include <begin_vertex>\nvec3 objectNormal = normal;\n${o.vNormal ?? ''}\n${o.vBody ?? ''}`],
    ])
    // The sun's view is not averaged over time, so its dither stands still; the shadow filter smooths it.
    if (o.cutout === 'coverage')
      s.fragmentShader = swap(s.fragmentShader, [['#include <alphatest_fragment>', 'if (diffuseColor.a <= fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))))) discard;']])
  }
  m.customProgramCacheKey = () => `depth-${o.key}`
  return m
}

/** Tileable RGBA noise: R soft value noise, G finer, B ridged, A white. */
export function makeNoiseTexture() {
  const n = 256
  const data = new Uint8Array(n * n * 4)
  const layer = (seed: number, cells: number, octaves: number) => {
    const r = rng(seed)
    const out = new Float32Array(n * n)
    let amp = 1
    let sum = 0
    for (let o = 0; o < octaves; o++, cells *= 2, amp *= 0.5) {
      const g = Float32Array.from({ length: cells * cells }, r)
      sum += amp
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const u = (x / n) * cells
          const v = (y / n) * cells
          const i = u | 0
          const j = v | 0
          let fu = u - i
          let fv = v - j
          fu = fu * fu * (3 - 2 * fu)
          fv = fv * fv * (3 - 2 * fv)
          const a = g[j * cells + i]
          const b = g[j * cells + ((i + 1) % cells)]
          const c = g[((j + 1) % cells) * cells + i]
          const d = g[((j + 1) % cells) * cells + ((i + 1) % cells)]
          out[y * n + x] += amp * (a + (b - a) * fu + (c - a) * fv + (a - b - c + d) * fu * fv)
        }
    }
    return out.map((v) => v / sum)
  }
  const a = layer(3, 4, 5)
  const b = layer(5, 16, 4)
  const c = layer(9, 8, 4)
  const w = rng(99)
  const stretch = (v: number) => Math.max(0, Math.min(255, (v - 0.5) * 1.9 * 255 + 128))
  for (let i = 0; i < n * n; i++) {
    data[i * 4] = stretch(a[i])
    data[i * 4 + 1] = stretch(b[i])
    data[i * 4 + 2] = (1 - Math.abs(c[i] * 2 - 1) * 2) * 255
    data[i * 4 + 3] = w() * 255
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.needsUpdate = true
  return t
}
