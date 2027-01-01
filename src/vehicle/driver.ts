import { approach, clamp, KMH } from '../core/math'
import { smoothSteer } from './steering'
import type { Vehicle } from './vehicle'

/** Lo que pide el jugador en bruto, venga del teclado, ratón o mando. `steer` positivo = izquierda. */
export interface DriverInput {
  gas: number; brake: number; steer: number; handbrake: number
  /** Verdadero si los valores ya son progresivos (gatillos, joystick, ratón). */
  analogPedals: boolean
  analogSteer: boolean
}

export const idleInput = (): DriverInput => ({
  gas: 0, brake: 0, steer: 0, handbrake: 0, analogPedals: false, analogSteer: false,
})

/** Traduce lo que pide el jugador a órdenes suaves para el coche. */
export class Driver {
  /** Velocidad del control de crucero en m/s, o `null`. */
  cruise: number | null = null
  private cruiseIntegral = 0
  private gas = 0
  private brake = 0
  private brakeWasDown = false
  private gasWasDown = false

  constructor(private car: Vehicle) {}

  reset(): void {
    this.cruise = null
    this.gas = this.brake = 0
  }

  toggleCruise(): void {
    if (this.cruise !== null) this.cruise = null
    else if (this.car.speed * KMH > 30 && this.car.gearbox.gear > 0) {
      this.cruise = this.car.speed
      this.cruiseIntegral = this.car.controls.throttle
    }
  }

  update(dt: number, input: DriverInput): void {
    const { car } = this
    const box = car.gearbox
    const stopped = Math.abs(car.speed) < 0.4

    // En automático, parado, volver a pisar el freno mete marcha atrás; el gas, primera.
    const brakeDown = input.brake > 0.1, gasDown = input.gas > 0.1
    if (box.automatic && stopped && car.engineOn) {
      if (box.gear >= 0 && brakeDown && !this.brakeWasDown && !gasDown) box.request(-1)
      else if (box.gear <= 0 && gasDown && !this.gasWasDown && !brakeDown) box.request(1)
    }
    this.brakeWasDown = brakeDown
    this.gasWasDown = gasDown

    const reversed = box.automatic && box.gear < 0
    const wantGas = clamp(reversed ? input.brake : input.gas, 0, 1)
    const wantBrake = clamp(reversed ? input.gas : input.brake, 0, 1)
    if (input.analogPedals) {
      this.gas = approach(this.gas, wantGas, dt * 8)
      this.brake = approach(this.brake, wantBrake, dt * 10)
    } else {
      this.gas = approach(this.gas, wantGas, dt * (wantGas > this.gas ? 1.9 : 5))
      // El pie carga el freno poco a poco: un toque corto es una frenada suave.
      const rate = this.brake < 0.35 ? 2.6 : 1.5
      this.brake = approach(this.brake, wantBrake, dt * (wantBrake > this.brake ? rate : 6))
    }

    let throttle = this.gas
    if (this.cruise !== null) {
      if (this.brake > 0.02 || input.handbrake > 0 || box.gear < 1 || !car.engineOn) this.cruise = null
      else {
        const err = this.cruise - car.speed
        this.cruiseIntegral = clamp(this.cruiseIntegral + err * dt * 0.12, 0, 1)
        throttle = Math.max(throttle, clamp(err * 0.35 + this.cruiseIntegral, 0, 1))
      }
    }

    const c = car.controls
    c.throttle = throttle
    c.brake = this.brake
    c.handbrake = approach(c.handbrake, input.handbrake, dt * 6)
    const target = clamp(input.steer, -1, 1)
    c.steer = input.analogSteer ? approach(c.steer, target, dt * 4.5) : smoothSteer(c.steer, target, dt, car.spec)
  }
}
