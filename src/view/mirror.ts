import * as THREE from 'three'

/** Retrovisor central: una segunda cámara a baja resolución, uno de cada dos fotogramas. */
export class RearMirror {
  readonly target = new THREE.WebGLRenderTarget(440, 120, { type: THREE.HalfFloatType, samples: 2 })
  enabled = true
  /** Milisegundos de CPU del último dibujado. */
  cost = 0
  calls = 0
  private camera = new THREE.PerspectiveCamera(13, 440 / 120, 0.5, 20000)
  private frame = 0

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, car: THREE.Object3D): void {
    if (!this.enabled || this.frame++ % 2) return
    const t0 = performance.now(), before = renderer.info.render.calls
    this.camera.position.set(0, 1.3, 0.6).applyMatrix4(car.matrixWorld)
    this.camera.quaternion.copy(car.quaternion).multiply(BACKWARDS)
    const shown = car.visible
    car.visible = false
    renderer.setRenderTarget(this.target)
    renderer.clear()
    renderer.render(scene, this.camera)
    renderer.setRenderTarget(null)
    car.visible = shown
    this.cost = performance.now() - t0
    this.calls = renderer.info.render.calls - before
  }
}
const BACKWARDS = new THREE.Quaternion()
  .setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI)
  .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.02))
