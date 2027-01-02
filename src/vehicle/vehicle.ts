import type RAPIER from '@dimforge/rapier3d-compat'
import { Quaternion, Vector3 } from 'three'
import { approach, clamp, GRAVITY, noise2, RPM, smoothstep } from '../core/math'
import { engineTorque } from './engine'
import { Gearbox, gearRatio } from './gearbox'
import type { VehicleSpec } from './spec'
import { ackermann, maxSteerAngle, targetYawRate } from './steering'
import { stepTyre, SURFACES, type Surface, type TyreForce, type TyreState } from './tyre'

/** Órdenes ya suavizadas que recibe el coche. `steer` positivo = izquierda. */
export interface Controls { throttle: number; brake: number; steer: number; handbrake: number }

export interface Pose { x: number; y: number; z: number; yaw: number; pitch?: number }

export interface WheelState {
  omega: number; angle: number; steer: number
  /** Longitud actual del muelle. */
  length: number
  load: number; contact: boolean; surface: Surface
  /** Parte del agarre disponible que se está usando (0 a 1). */
  usage: number
  /** Deslizamiento relativo al de agarre máximo; más de 1 = patina. */
  slip: number
  abs: number
  tyre: TyreState; force: TyreForce
}

/** Subpasos de transmisión y rueda dentro de cada subpaso de físicas. */
const INNER = 4
const FL = 0, FR = 1, RL = 2, RR = 3

export class Vehicle {
  readonly body: RAPIER.RigidBody
  readonly gearbox: Gearbox
  readonly controls: Controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0 }
  readonly wheels: WheelState[]
  engineOn = true
  engineOmega: number
  /** Velocidad longitudinal (m/s), positiva hacia delante. */
  speed = 0
  steerAngle = 0
  odometer = 0
  holding = true
  /** Aceleraciones en ejes del coche (m/s²), para la cabeza del conductor y el panel. */
  accelLong = 0
  accelLat = 0
  absActive = false
  tractionActive = false
  stabilityActive = false

  private controller: RAPIER.DynamicRayCastVehicleController
  private tractionCut = 1
  private stabilityCut = 1
  private stabilityBrake = [0, 0, 0, 0]
  private prevVel = new Vector3()
  // Vectores reutilizados: nada de basura por fotograma.
  private q = new Quaternion()
  private pos = new Vector3()
  private com = new Vector3()
  private vel = new Vector3()
  private ang = new Vector3()
  private fwd = new Vector3()
  private right = new Vector3()
  private up = new Vector3()
  private n = new Vector3()
  private p = new Vector3()
  private wf = new Vector3()
  private ws = new Vector3()
  private cv = new Vector3()
  private tmp = new Vector3()
  private bias = new Vector3()
  private lastCom = new Vector3()
  private lastVel = new Vector3()
  private hasLast = false

  constructor(
    R: typeof RAPIER,
    private world: RAPIER.World,
    readonly spec: VehicleSpec,
    pose: Pose,
    private surfaceOf: (collider: number) => Surface = () => 'asphalt',
  ) {
    const { mass, inertia, wheelbase, frontWeight, comHeight } = spec
    this.gearbox = new Gearbox(spec)
    this.engineOmega = spec.engine.idleRpm / RPM
    this.body = world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setCanSleep(false)
        .setCcdEnabled(true)
        .setAdditionalMassProperties(
          mass,
          { x: 0, y: comHeight, z: wheelbase * (0.5 - frontWeight) },
          { x: inertia.pitch, y: inertia.yaw, z: inertia.roll },
          { x: 0, y: 0, z: 0, w: 1 },
        ),
    )
    const box = (hx: number, hy: number, hz: number, y: number, z: number) =>
      world.createCollider(
        R.ColliderDesc.cuboid(hx, hy, hz).setTranslation(0, y, z).setDensity(0).setFriction(0.35).setRestitution(0.05),
        this.body,
      )
    box(spec.width / 2, 0.34, spec.length / 2, 0.58, 0)
    box(spec.width * 0.4, 0.28, spec.length * 0.3, spec.height - 0.28, 0.25)

    // Sin esto la masa vale 0 hasta el primer paso y el controlador devuelve NaN.
    this.body.recomputeMassPropertiesFromColliders()

    this.controller = world.createVehicleController(this.body)
    for (let i = 0; i < 4; i++) {
      this.controller.addWheel(
        { x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }, { x: 1, y: 0, z: 0 },
        spec.suspension.restLength, spec.wheelRadius,
      )
      this.controller.setWheelFrictionSlip(i, 0)
      this.controller.setWheelSideFrictionStiffness(i, 0)
      this.controller.setWheelMaxSuspensionForce(i, 40_000)
    }
    this.wheels = [0, 1, 2, 3].map(() => ({
      omega: 0, angle: 0, steer: 0, length: 0.15, load: 0, contact: false, surface: 'asphalt' as Surface,
      usage: 0, slip: 0, abs: 1,
      tyre: { slipX: 0, slipY: 0 }, force: { fx: 0, fy: 0, usage: 0, slip: 0 },
    }))
    this.applySuspension()
    this.reset(pose)
  }

  get rpm(): number { return this.engineOmega * RPM }

  /** Relee de `spec` los muelles y amortiguadores; se llama al mover los deslizadores. */
  applySuspension(): void {
    const s = this.spec, sus = s.suspension
    for (let i = 0; i < 4; i++) {
      const front = i < 2
      const w = 2 * Math.PI * (front ? sus.frontHz : sus.rearHz)
      const share = (front ? s.frontWeight : 1 - s.frontWeight) / 2
      const sag = GRAVITY / (w * w)
      const c = this.controller
      c.setWheelChassisConnectionPointCs(i, {
        x: (i % 2 === 0 ? -1 : 1) * (s.track / 2),
        y: s.wheelRadius + sus.restLength - sag,
        z: (front ? -1 : 1) * (s.wheelbase / 2),
      })
      c.setWheelSuspensionStiffness(i, share * w * w)
      c.setWheelSuspensionCompression(i, 2 * sus.compressionDamping * share * w)
      c.setWheelSuspensionRelaxation(i, 2 * sus.reboundDamping * share * w)
      c.setWheelMaxSuspensionTravel(i, Math.min(sag + sus.bumpTravel, sus.restLength - 0.02))
    }
  }

  /** Traslada el coche sin que lo note: cambio de origen del mapa. */
  shift(dx: number, dz: number): void {
    const t = this.body.translation()
    this.body.setTranslation({ x: t.x + dx, y: t.y, z: t.z + dz }, true)
    this.lastCom.x += dx
    this.lastCom.z += dz
  }

  reset(pose: Pose): void {
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), pose.yaw)
    if (pose.pitch) q.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), pose.pitch))
    this.body.setTranslation({ x: pose.x, y: pose.y + 0.02, z: pose.z }, true)
    this.body.setRotation(q, true)
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    for (const w of this.wheels) {
      w.omega = 0
      w.tyre.slipX = w.tyre.slipY = 0
      w.abs = 1
    }
    this.engineOmega = this.engineOn ? this.spec.engine.idleRpm / RPM : 0
    this.gearbox.gear = 1
    this.gearbox.shifting = 0
    this.prevVel.set(0, 0, 0)
    this.bias.set(0, 0, 0)
    this.hasLast = false
    this.holding = true
    this.speed = this.steerAngle = this.accelLat = this.accelLong = 0
    Object.assign(this.controls, { throttle: 0, brake: 0, steer: 0, handbrake: 0 })
  }

  /** Lanza el coche ya rodando (pruebas y medidas). */
  setSpeed(v: number): void {
    const r = this.body.rotation()
    this.fwd.set(0, 0, -1).applyQuaternion(this.q.set(r.x, r.y, r.z, r.w))
    this.body.setLinvel({ x: this.fwd.x * v, y: this.fwd.y * v, z: this.fwd.z * v }, true)
    for (const w of this.wheels) w.omega = v / this.spec.wheelRadius
    this.prevVel.copy(this.fwd).multiplyScalar(v)
    this.speed = v
    this.holding = false
    if (v > 1) {
      const g = this.gearbox, max = this.spec.gearbox.ratios.length
      g.gear = 1
      const rpmIn = (k: number) => (v / this.spec.wheelRadius) * gearRatio(this.spec, k) * RPM
      while (g.gear < max && rpmIn(g.gear) > 3000) g.gear++
      this.engineOmega = rpmIn(g.gear) / RPM
    }
  }

  /** Un subpaso, antes de `world.step()`. */
  step(dt: number): void {
    const { spec, wheels, controls } = this
    this.readBody()
    this.speed = this.vel.dot(this.fwd)
    this.odometer += Math.abs(this.speed) * dt
    this.tmp.copy(this.vel).sub(this.prevVel).divideScalar(dt)
    this.accelLong += (this.tmp.dot(this.fwd) - this.accelLong) * Math.min(1, dt * 20)
    this.accelLat += (this.tmp.dot(this.right) - this.accelLat) * Math.min(1, dt * 20)
    this.prevVel.copy(this.vel)

    this.steerAngle = controls.steer * maxSteerAngle(spec, this.speed)
    const [left, right] = ackermann(spec, this.steerAngle)
    wheels[FL].steer = left
    wheels[FR].steer = right
    this.gearbox.update(dt, this.speed, controls.throttle, controls.brake, this.fwd.y)

    this.controller.updateVehicle(dt)
    this.readBody()
    this.updateLoads(dt)
    this.updateAids(dt)
    this.readBody()
    this.correctVelocityBias(dt)
    this.updateWheels(dt)

    const v = this.vel.length()
    if (v > 0.1) {
      const drag = (0.5 * 1.2 * spec.aero.cdA * v * v * dt) / v
      this.body.applyImpulse(this.tmp.copy(this.vel).multiplyScalar(-drag), true)
    }
  }

  /**
   * La velocidad que se lee aquí no es la media con la que el chasis avanzará en este paso:
   * faltan la gravedad y las fuerzas del propio neumático. Se mide esa diferencia con el
   * desplazamiento real; sin ella, el coche resbala milímetros por segundo en una cuesta.
   */
  private correctVelocityBias(dt: number): void {
    if (this.hasLast) {
      this.tmp.copy(this.com).sub(this.lastCom).divideScalar(dt).sub(this.lastVel)
      // Un salto grande es un choque o una recolocación, no el sesgo que se busca.
      if (this.tmp.lengthSq() < 0.05) this.bias.lerp(this.tmp, 0.04)
    }
    this.hasLast = true
    this.lastCom.copy(this.com)
    this.lastVel.copy(this.vel)
    this.vel.add(this.bias)
  }

  private readBody(): void {
    const r = this.body.rotation(), t = this.body.translation()
    const c = this.body.worldCom(), v = this.body.linvel(), a = this.body.angvel()
    this.q.set(r.x, r.y, r.z, r.w)
    this.pos.set(t.x, t.y, t.z)
    this.com.set(c.x, c.y, c.z)
    this.vel.set(v.x, v.y, v.z)
    this.ang.set(a.x, a.y, a.z)
    this.fwd.set(0, 0, -1).applyQuaternion(this.q)
    this.right.set(1, 0, 0).applyQuaternion(this.q)
    this.up.set(0, 1, 0).applyQuaternion(this.q)
  }

  /** Carga por rueda: muelle de Rapier + estabilizadora + tope + rugosidad del firme. */
  private updateLoads(dt: number): void {
    const { spec, wheels, controller } = this
    const sus = spec.suspension
    for (let i = 0; i < 4; i++) {
      const w = wheels[i]
      w.contact = controller.wheelIsInContact(i)
      w.length = clamp(controller.wheelSuspensionLength(i) ?? sus.restLength, 0.02, sus.restLength + 0.02)
      const ground = controller.wheelGroundObject(i)
      w.surface = ground ? this.surfaceOf(ground.handle) : 'asphalt'
      w.load = w.contact ? (controller.wheelSuspensionForce(i) ?? 0) : 0
    }
    for (let i = 0; i < 4; i++) {
      const w = wheels[i]
      if (!w.contact) continue
      const front = i < 2
      const other = wheels[i ^ 1]
      const wn = 2 * Math.PI * (front ? sus.frontHz : sus.rearHz)
      const sag = GRAVITY / (wn * wn)
      const k = spec.mass * ((front ? spec.frontWeight : 1 - spec.frontWeight) / 2) * wn * wn
      let extra = (other.length - w.length) * (front ? sus.frontAntiRoll : sus.rearAntiRoll)
      const bump = sus.restLength - sag - sus.bumpTravel * 0.6 - w.length
      if (bump > 0) extra += bump * k * 6

      const cp = controller.wheelContactPoint(i)!
      const rough = SURFACES[w.surface].roughness
      extra += k * 3.2 * rough * (noise2(cp.x * 1.9, cp.z * 1.9) + 0.6 * noise2(cp.x * 0.45 + 50, cp.z * 0.45))

      extra = Math.max(extra, -w.load)
      w.load += extra
      const cn = controller.wheelContactNormal(i)!
      this.body.applyImpulseAtPoint(
        { x: cn.x * extra * dt, y: cn.y * extra * dt, z: cn.z * extra * dt }, cp, true,
      )
    }
  }

  private updateAids(dt: number): void {
    const { spec, wheels, controls } = this
    const aids = spec.aids, R = spec.wheelRadius, v = Math.abs(this.speed)

    // ABS: suelta presión en la rueda que se bloquea y la recupera enseguida.
    this.absActive = false
    for (const w of wheels) {
      const slip = (v - Math.abs(w.omega) * R) / Math.max(v, 1)
      if (aids.abs && v > 1.5 && slip > 0.14 && controls.brake > 0.05) {
        w.abs = Math.max(0.05, w.abs - 22 * dt)
        this.absActive = true
      } else w.abs = Math.min(1, w.abs + 9 * dt)
    }

    // Control de tracción.
    const spin = Math.max(
      Math.abs(wheels[FL].omega) * R - v, Math.abs(wheels[FR].omega) * R - v,
    )
    const over = spin - (0.45 + 0.07 * v)
    this.tractionActive = aids.traction && over > 0 && controls.throttle > 0.05
    this.tractionCut = this.tractionActive
      ? Math.max(0.1, this.tractionCut - 9 * dt)
      : Math.min(1, this.tractionCut + 2.5 * dt)

    // Control de estabilidad: compara la guiñada pedida con la real y frena una rueda.
    this.stabilityBrake.fill(0)
    this.stabilityActive = false
    if (aids.stability && this.speed > 6) {
      const mu = spec.tyre.grip * SURFACES[wheels[FL].surface].grip
      const want = targetYawRate(spec, this.speed, this.steerAngle, mu)
      const yaw = this.ang.dot(this.up)
      const err = yaw - want
      const gate = 0.1 + 0.6 / this.speed
      if (Math.abs(err) > gate) {
        this.stabilityActive = true
        const torque = clamp((Math.abs(err) - gate) * 7000, 0, 1600)
        // Par necesario a la derecha (+) o a la izquierda (-) para corregir.
        const toRight = err > 0
        const oversteer = Math.abs(yaw) > Math.abs(want) || yaw * want < 0
        const wheel = oversteer ? (toRight ? FR : FL) : toRight ? RR : RL
        this.stabilityBrake[wheel] = oversteer ? torque : torque * 0.4
      }
    }
    this.stabilityCut = approach(this.stabilityCut, this.stabilityActive ? 0.25 : 1, dt * 4)
  }

  private updateWheels(dt: number): void {
    const { spec, wheels, controls, gearbox } = this
    const R = spec.wheelRadius, Iw = spec.wheelInertia, Ie = spec.engine.inertia
    const h = dt / INNER
    const ratio = gearRatio(spec, gearbox.gear)
    const throttle = (gearbox.shifting > 0 ? 0 : controls.throttle) * this.tractionCut * this.stabilityCut

    // Embrague automático: se acopla según sube el régimen y se abre al parar o cambiar.
    const gearOmega = (ratio * (wheels[FL].omega + wheels[FR].omega)) / 2
    const idle = spec.engine.idleRpm
    let clutch = 0
    if (ratio !== 0 && gearbox.shifting <= 0) {
      const locked = gearOmega * RPM > idle + 120
      const bite = controls.throttle > 0.02 ? clamp((this.rpm - idle - 120) / 1150, 0, 1) : 0
      clutch = spec.gearbox.clutchTorque * (locked ? 1 : this.engineOn ? bite : 0)
    }

    // Retención automática en parado, para no resbalar en cuesta.
    const wantsToGo = controls.throttle > 0.04 && clutch > 45 && ratio !== 0
    if (!spec.aids.autoHold || wantsToGo) this.holding = false
    else if (Math.abs(this.speed) < 0.2 && controls.throttle < 0.04) this.holding = true

    // Velocidad de cada huella, constante durante los subpasos internos.
    const cs: { cp: RAPIER.Vector; vx: number; vy: number; mu: number; f: Vector3; s: Vector3; ix: number; iy: number }[] = []
    for (let i = 0; i < 4; i++) {
      const w = wheels[i]
      const cp = this.controller.wheelContactPoint(i) ?? { x: 0, y: 0, z: 0 }
      const cn = this.controller.wheelContactNormal(i) ?? { x: 0, y: 1, z: 0 }
      this.n.set(cn.x, cn.y, cn.z)
      this.wf.copy(this.fwd).applyAxisAngle(this.up, w.steer)
      this.wf.addScaledVector(this.n, -this.wf.dot(this.n)).normalize()
      this.ws.crossVectors(this.wf, this.n)
      this.p.set(cp.x, cp.y, cp.z).sub(this.com)
      this.cv.crossVectors(this.ang, this.p).add(this.vel)
      const nominal = (spec.mass * GRAVITY) / 4
      const mu = spec.tyre.grip * SURFACES[w.surface].grip * (1 - spec.tyre.loadSensitivity * (w.load / nominal - 1))
      cs.push({
        cp, vx: this.cv.dot(this.wf), vy: this.cv.dot(this.ws), mu: Math.max(mu, 0.1),
        f: this.wf.clone(), s: this.ws.clone(), ix: 0, iy: 0,
      })
    }

    for (let k = 0; k < INNER; k++) {
      const te = engineTorque(spec.engine, this.engineOmega * RPM, throttle, this.engineOn)
      this.engineOmega = Math.max(0, this.engineOmega + (te / Ie) * h)
      if (clutch > 0) {
        const wg = (ratio * (wheels[FL].omega + wheels[FR].omega)) / 2
        const j = clamp((this.engineOmega - wg) / (1 / Ie + (ratio * ratio) / (2 * Iw)), -clutch * h, clutch * h)
        this.engineOmega = Math.max(0, this.engineOmega - j / Ie)
        const eff = j > 0 ? spec.gearbox.efficiency : 1
        wheels[FL].omega += (j * ratio * eff) / (2 * Iw)
        wheels[FR].omega += (j * ratio * eff) / (2 * Iw)
      }
      for (let i = 0; i < 4; i++) {
        const w = wheels[i], c = cs[i], front = i < 2
        const roll = w.omega * R
        stepTyre(
          w.tyre, w.force, h, w.load, c.mu, spec.tyre.longStiffness, spec.tyre.latStiffness,
          c.vx - roll, c.vy, Math.max(Math.abs(c.vx), Math.abs(roll)),
        )
        w.omega -= (w.force.fx * R * h) / Iw
        c.ix += w.force.fx * h
        c.iy += w.force.fy * h

        const b = spec.brakes
        let brake = controls.brake * b.maxTorque * 0.5 * (front ? b.frontBias : 1 - b.frontBias) * w.abs
        brake += this.stabilityBrake[i] * w.abs
        if (!front) brake += controls.handbrake * b.handbrakeTorque * 0.5
        if (this.holding) brake += 900
        brake += w.load * R * (spec.tyre.rolling + SURFACES[w.surface].rolling) * smoothstep(0, 0.5, Math.abs(roll))
        w.omega = approach(w.omega, 0, (brake / Iw) * h)
      }
    }

    for (let i = 0; i < 4; i++) {
      const w = wheels[i], c = cs[i]
      w.usage = w.force.usage
      w.slip = w.force.slip
      w.angle = (w.angle + w.omega * dt) % (Math.PI * 2)
      if (w.load <= 0) continue
      this.tmp.copy(c.f).multiplyScalar(c.ix).addScaledVector(c.s, c.iy)
      this.body.applyImpulseAtPoint(this.tmp, c.cp, true)
    }
  }

  dispose(): void {
    this.world.removeVehicleController(this.controller)
    this.world.removeRigidBody(this.body)
  }
}
