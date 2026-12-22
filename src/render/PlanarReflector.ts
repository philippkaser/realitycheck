import * as THREE from 'three'
import { LAYER, U } from './shared'

const camPos = new THREE.Vector3()
const view = new THREE.Vector3()
const target = new THREE.Vector3()
const look = new THREE.Vector3()
const rot = new THREE.Matrix4()
const plane = new THREE.Plane()
const clip = new THREE.Vector4()
const q = new THREE.Vector4()
const size = new THREE.Vector2()

/**
 * Renders the scene mirrored in a plane, in HDR, with depth. The depth is what lets the mirror image pick up the
 * same fog as the world it reflects.
 */
export class PlanarReflector {
  readonly camera = new THREE.PerspectiveCamera()
  readonly matrix = new THREE.Matrix4()
  readonly target: THREE.WebGLRenderTarget
  readonly uniforms: { uMirror: THREE.IUniform; uMirrorDepth: THREE.IUniform; uMirrorMat: THREE.IUniform; uMirrorInv: THREE.IUniform; uMirrorEye: THREE.IUniform }
  readonly normal = new THREE.Vector3(0, 1, 0)
  readonly origin = new THREE.Vector3()

  constructor(samples = 0) {
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples })
    this.target.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType)
    this.camera.layers.set(LAYER.MAIN)
    this.uniforms = {
      uMirror: { value: this.target.texture },
      uMirrorDepth: { value: this.target.depthTexture },
      uMirrorMat: { value: this.matrix },
      uMirrorInv: { value: new THREE.Matrix4() },
      uMirrorEye: { value: new THREE.Vector3() },
    }
  }

  /** @returns false when the camera is behind the plane */
  render(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, scale: number, hide: THREE.Object3D) {
    camPos.setFromMatrixPosition(camera.matrixWorld)
    view.subVectors(this.origin, camPos)
    if (view.dot(this.normal) > 0) return false
    view.reflect(this.normal).negate().add(this.origin)
    rot.extractRotation(camera.matrixWorld)
    look.set(0, 0, -1).applyMatrix4(rot).add(camPos)
    target.subVectors(this.origin, look).reflect(this.normal).negate().add(this.origin)

    const c = this.camera
    c.position.copy(view)
    c.up.set(0, 1, 0).applyMatrix4(rot).reflect(this.normal)
    c.lookAt(target)
    c.near = camera.near
    c.far = camera.far
    c.updateMatrixWorld()
    c.projectionMatrix.copy(camera.projectionMatrix)
    this.uniforms.uMirrorEye.value.copy(view)
    // depth is un-projected with the oblique matrix below, so keep the inverse in step with it
    this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse)

    // Oblique near plane: nothing behind the mirror may leak into it.
    plane.setFromNormalAndCoplanarPoint(this.normal, this.origin).applyMatrix4(c.matrixWorldInverse)
    clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant)
    const p = c.projectionMatrix
    q.x = (Math.sign(clip.x) + p.elements[8]) / p.elements[0]
    q.y = (Math.sign(clip.y) + p.elements[9]) / p.elements[5]
    q.z = -1
    q.w = (1 + p.elements[10]) / p.elements[14]
    clip.multiplyScalar(2 / clip.dot(q))
    p.elements[2] = clip.x
    p.elements[6] = clip.y
    p.elements[10] = clip.z + 1 - 0.002
    p.elements[14] = clip.w
    c.projectionMatrixInverse.copy(p).invert()
    this.uniforms.uMirrorInv.value.multiplyMatrices(c.matrixWorld, c.projectionMatrixInverse)

    gl.getDrawingBufferSize(size).multiplyScalar(scale).floor().max(q2)
    if (this.target.width !== size.x || this.target.height !== size.y) this.target.setSize(size.x, size.y)

    const prev = gl.getRenderTarget()
    const vis = hide.visible
    hide.visible = false
    // the relief around the walker is a detail this camera skips, so the plain ground has to close over it
    const relief = U.uRelief.value.clone()
    U.uRelief.value.set(0, 0, 0, 0)
    gl.setRenderTarget(this.target)
    gl.clear()
    gl.render(scene, c)
    gl.setRenderTarget(prev)
    hide.visible = vis
    U.uRelief.value.copy(relief)
    return true
  }

  dispose() {
    this.target.depthTexture?.dispose()
    this.target.dispose()
  }
}
const q2 = new THREE.Vector2(4, 4)

/** GLSL: vec3 mirrored(vec2 uv, vec3 P) - fogged reflection radiance as seen at world point P. */
export const MIRROR = /* glsl */ `
uniform sampler2D uMirror; uniform highp sampler2D uMirrorDepth; uniform mat4 uMirrorMat, uMirrorInv; uniform vec3 uMirrorEye;
vec3 mirrored(vec2 uv, vec3 P) {
  vec3 c = texture2D(uMirror, uv).rgb;
  float z = texture2D(uMirrorDepth, uv).r;
  vec4 w = uMirrorInv * vec4(vec3(uv, z) * 2.0 - 1.0, 1.0);
  vec3 hit = w.xyz / w.w;
  vec3 rd = normalize(P - uMirrorEye);
  float t = z > 0.99999 ? 1100.0 : max(distance(hit, uMirrorEye) - distance(P, uMirrorEye), 0.0);
  return applyFog(c, P, rd, t, 0.75);
}
`
