import * as THREE from 'three'
import { clamp } from '../core/math'
import type { Vehicle } from '../vehicle/vehicle'

export type View = 'interior' | 'seguimiento'

/** Ojos del conductor, en ejes del coche. */
const EYE = new THREE.Vector3(-0.36, 1.19, 0.1)

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera
  view: View = 'interior'
  fov = 65
  /** Hacia dónde mira el jugador, en radianes. */
  lookYaw = 0
  lookPitch = 0
  private head = new THREE.Vector3()
  private chaseYaw = 0
  private chasePos = new THREE.Vector3()
  private fresh = true
  private q = new THREE.Quaternion()
  private e = new THREE.Euler(0, 0, 0, 'YXZ')
  private v = new THREE.Vector3()
  private fwd = new THREE.Vector3()

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(this.fov, aspect, 0.1, 40000)
  }

  toggle(): void { this.set(this.view === 'interior' ? 'seguimiento' : 'interior') }
  set(view: View): void {
    this.view = view
    this.snap()
  }
  /** Coloca la cámara de golpe, sin arrastre (al recolocar el coche). */
  snap(): void {
    this.fresh = true
    this.lookYaw = this.lookPitch = 0
  }

  /** Cambio de origen del mapa. */
  shift(dx: number, dz: number): void {
    this.chasePos.x += dx
    this.chasePos.z += dz
  }

  look(dx: number, dy: number): void {
    this.lookYaw = clamp(this.lookYaw + dx, -2.6, 2.6)
    this.lookPitch = clamp(this.lookPitch + dy, -0.75, 0.6)
  }

  update(dt: number, root: THREE.Object3D, car: Vehicle): void {
    const cam = this.camera
    if (cam.fov !== this.fov) {
      cam.fov = this.fov
      cam.updateProjectionMatrix()
    }
    if (this.view === 'interior') {
      // La cabeza cede un poco a las aceleraciones.
      const k = 1 - Math.exp(-dt * 6)
      this.v.set(clamp(-car.accelLat * 0.0035, -0.035, 0.035), 0, clamp(car.accelLong * 0.005, -0.05, 0.03))
      this.head.lerp(this.v, k)
      cam.position.copy(EYE).add(this.head).applyMatrix4(root.matrixWorld)
      // Mira un poco hacia donde gira, como haría cualquiera.
      const into = clamp(car.steerAngle * 0.35, -0.16, 0.16)
      this.e.set(-0.075 + this.lookPitch, this.lookYaw + into, 0)
      cam.quaternion.copy(root.quaternion).multiply(this.q.setFromEuler(this.e))
      return
    }
    this.fwd.set(0, 0, -1).applyQuaternion(root.quaternion)
    const yaw = Math.atan2(-this.fwd.x, -this.fwd.z)
    if (this.fresh) this.chaseYaw = yaw
    const d = Math.atan2(Math.sin(yaw - this.chaseYaw), Math.cos(yaw - this.chaseYaw))
    this.chaseYaw += d * (1 - Math.exp(-dt * 4))
    const a = this.chaseYaw + this.lookYaw
    const dist = 5.6, up = 1.75 - this.lookPitch * 4
    this.v.set(root.position.x + Math.sin(a) * dist, root.position.y + Math.max(0.5, up), root.position.z + Math.cos(a) * dist)
    if (this.fresh) this.chasePos.copy(this.v)
    this.chasePos.x = this.v.x
    this.chasePos.z = this.v.z
    this.chasePos.y += (this.v.y - this.chasePos.y) * (1 - Math.exp(-dt * 8))
    this.fresh = false
    cam.position.copy(this.chasePos)
    cam.lookAt(this.v.copy(root.position).addScaledVector(this.fwd, 1.5).add(UP))
  }
}
const UP = new THREE.Vector3(0, 0.95, 0)
