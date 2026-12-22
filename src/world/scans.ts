import * as THREE from 'three'
import { depthFor, patch, type PatchOptions } from '../render/shared'
import type { TexName, World } from './assets'

/**
 * Materials for the scanned models. All of them read the same instance attributes (`aFade`, `aTint`) and the same baked
 * vertex data (`aTree`: flex, phase, open sky, and flutter or bark blend), so any model can go through any `Flock`.
 */
export type Part = { geo: THREE.BufferGeometry; mat: THREE.Material; depth: THREE.Material }

const wind = (flutter: boolean) => /* glsl */ `
  { mat3 m_ = mat3(instanceMatrix); float s2 = dot(m_[0], m_[0]);
    vec3 o_ = instanceMatrix[3].xyz;
    float ph = o_.x * 0.13 + o_.z * 0.11, tw = aTree.y * 6.2831853, fx = aTree.x * 1.6;
    float g_ = 0.55 + 0.45 * sin(uTime * 0.31 + ph * 0.4) + uGust;
    vec3 sway = vec3(uWind.x, 0.0, uWind.z) * fx * fx * (0.07 + 0.10 * sin(uTime * 0.9 + ph)) * g_;
    sway += vec3(sin(uTime * 1.7 + tw), sin(uTime * 2.1 + tw * 2.0) * 0.6, cos(uTime * 1.5 + tw)) * fx * 0.035 * g_;
    ${flutter ? 'sway += vec3(sin(uTime * 5.3 + tw * 5.0 + position.x * 3.0), cos(uTime * 6.1 + tw * 3.0 + position.z * 3.0), sin(uTime * 4.7 + position.y * 2.0)) * aTree.w * 0.012 * g_;' : ''}
    transformed += (transpose(m_) * sway) / s2; }`
const PARS = 'attribute vec4 aTree; attribute float aFade, aTint; varying vec4 vTree;'
const vary = (shade: string) => `vTree = vec4(aTree.z, aFade, aTint, aTree.w); vShade = ${shade};`

/** Dithered cross-fade: aFade > 0 keeps that fraction of pixels, < 0 keeps the complementary set. */
export const FADE = /* glsl */ `
  if (vTree.y != 1.0) { float d_ = tign(gl_FragCoord.xy); if (vTree.y >= 0.0 ? d_ > vTree.y : d_ <= -vTree.y) discard; }
`
/** Boughs dissolve as the walker pushes through them instead of being sliced open by the near plane. */
const BRUSH = /* glsl */ `
  { float e_ = distance(vW, uEye); if (e_ < 1.3 && tign(gl_FragCoord.xy + 17.0) > smoothstep(0.6, 1.3, e_)) discard; }
`

type Kind = 'tree' | 'plant' | 'still'
type SolidOptions = { sway?: Kind; barkFrom?: TexName; damp?: boolean; tint?: string }

export function makeScans(world: World) {
  const cache = new Map<string, { mat: THREE.Material; depth: THREE.Material }>()
  const memo = (key: string, make: () => { mat: THREE.Material; depth: THREE.Material }) => {
    let m = cache.get(key)
    if (!m) cache.set(key, (m = make()))
    return m
  }
  const normalOf = (c: TexName) => world.tex[c.replace(/_c$/, '_n') as TexName]

  /** Bark, rock, dead wood. With `barkFrom`, a trunk scan that hands over to tiling bark above head height. */
  const solid = (color: TexName, o: SolidOptions = {}) =>
    memo(`${color}|${JSON.stringify(o)}`, () => {
      const sway = o.sway ?? 'still'
      const blend = o.barkFrom
      const po: PatchOptions = {
        key: `solid-${sway}-${blend ? 1 : 0}-${o.damp ? 1 : 0}-${o.tint ?? ''}`,
        uniforms: blend ? { bC: { value: world.tex[blend] }, bN: { value: normalOf(blend) } } : {},
        vPars: `${PARS} ${blend ? 'varying vec3 vL, vLN;' : ''}`,
        vBody: `${sway === 'still' ? '' : wind(false)} ${blend ? 'vL = position; vLN = normal;' : ''} ${vary(sway === 'tree' ? '1.0 - smoothstep(3.0, 12.0, position.y)' : '1.0')}`,
        ao: `vTree.x${o.damp ? ' * mix(0.45, 1.0, smoothstep(-0.02, 0.35, vW.y - groundAt(vW.xz)))' : ''}`,
        fPars: `varying vec4 vTree; vec3 gN3; ${blend ? 'varying vec3 vL, vLN; uniform sampler2D bC, bN;' : ''}`,
        fReplace: [
          ['#include <clipping_planes_fragment>', sway === 'still' ? FADE : FADE + BRUSH],
          ['#include <map_fragment>', /* glsl */ `
            { vec3 c_ = texture2D(map, vMapUv).rgb; gN3 = texture2D(normalMap, vNormalMapUv).xyz;
              ${blend ? /* glsl */ `
              if (vTree.w > 0.004) {
                vec2 q_ = vec2(1.4, 0.7), ux = vL.zy * q_, uz = vL.xy * q_; float k_ = smoothstep(0.35, 0.65, abs(normalize(vLN).x));
                vec3 b_ = mix(texture2D(bC, uz).rgb, texture2D(bC, ux).rgb, k_), n_ = mix(texture2D(bN, uz).xyz, texture2D(bN, ux).xyz, k_);
                c_ = mix(c_, b_, vTree.w); gN3 = mix(gN3, n_, vTree.w);
              }` : ''}
              diffuseColor.rgb *= c_ * mix(0.82, 1.12, vTree.z)${o.tint ? ` * ${o.tint}` : ''};
              ${o.damp ? 'float wet_ = smoothstep(0.30, 0.04, vW.y); diffuseColor.rgb *= mix(1.0, 0.45, wet_); gN3.z = mix(gN3.z, 0.35, wet_ * smoothstep(-0.04, 0.03, vW.y));' : ''} }`],
          ['#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(gN3.z, 0.2, 1.0);'],
          ['#include <normal_fragment_maps>', /* glsl */ `
            { vec2 q_ = (gN3.xy * 2.0 - 1.0) * normalScale; vec3 t_ = vec3(q_, sqrt(max(0.05, 1.0 - dot(q_, q_))));
              ${blend ? 'vec3 up_ = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), T_ = normalize(cross(up_, normal)); vec3 box_ = normalize(T_ * t_.x + cross(normal, T_) * t_.y + normal * t_.z);' : ''}
              vec3 own_ = normalize(tbn * t_); normal = ${blend ? 'normalize(mix(own_, box_, vTree.w))' : 'own_'}; }`],
        ],
      }
      const mat = patch(new THREE.MeshStandardMaterial({ map: world.tex[color], normalMap: normalOf(color) }), po)
      return { mat, depth: depthFor(po, null) }
    })

  /** Needles and leaves. `cut` is the width of the cut-out atlas, or 0 when every needle is real geometry. */
  const leaf = (color: TexName, o: { cut: number; sway?: Kind; through?: number; tint?: string; mask?: boolean; bump?: number }) =>
    memo(`${color}|${JSON.stringify(o)}`, () => {
      const sway = o.sway ?? 'tree'
      const po: PatchOptions = {
        key: `leaf-${sway}-${o.cut}-${o.through}-${o.mask}-${o.tint ?? ''}`, foliage: true, cutout: o.cut || undefined,
        vPars: PARS, vBody: `${wind(true)} ${vary(sway === 'tree' ? '1.0 - smoothstep(5.0, 16.0, position.y)' : '1.0')}`,
        ao: 'vTree.x', fPars: 'varying vec4 vTree; vec4 gM;',
        fReplace: [
          ['#include <clipping_planes_fragment>', FADE + BRUSH],
          ['#include <map_fragment>', /* glsl */ `
            { vec4 t_ = texture2D(map, vMapUv${o.cut ? ', -0.5' : ''}); gM = texture2D(normalMap, vMapUv);
              diffuseColor = vec4(t_.rgb * mix(vec3(0.80, 0.86, 0.80), vec3(1.08, 1.02, 0.86), vTree.z)${o.tint ? ` * ${o.tint}` : ''}, ${o.cut ? 't_.a' : '1.0'}); }`],
          ['#include <normal_fragment_maps>', `{ vec2 q_ = (gM.xy * 2.0 - 1.0) * ${(o.bump ?? 0.7).toFixed(2)}; normal = normalize(tbn * vec3(q_, sqrt(max(0.05, 1.0 - dot(q_, q_))))); }`],
        ],
        through: `gThrough = diffuseColor.rgb * vec3(1.15, 1.2, 0.8) * ${(o.through ?? 0.9).toFixed(2)} * ${o.mask ? 'gM.b' : '1.0'} * (0.3 + 0.7 * vTree.x);`,
      }
      const mat = patch(new THREE.MeshStandardMaterial({ map: world.tex[color], normalMap: normalOf(color), side: THREE.DoubleSide, roughness: 0.55, alphaTest: o.cut ? 0.45 : 0 }), po)
      return { mat, depth: depthFor(po, o.cut ? world.tex[color] : null) }
    })

  const part = (geo: THREE.BufferGeometry, m: { mat: THREE.Material; depth: THREE.Material }): Part => ({ geo, ...m })
  return { solid, leaf, part }
}
