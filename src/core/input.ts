import { clamp } from './math'
import keymap from './keymap.json'
import type { DriverInput } from '../vehicle/driver'

export type Action = keyof typeof keymap
/** Acciones que se mantienen; el resto se dispara una vez por pulsación. */
const HELD: Action[] = ['gas', 'brake', 'left', 'right', 'handbrake']

/** Zona muerta reescalada y respuesta progresiva cerca del centro. */
export function stickCurve(x: number, deadzone = 0.08, power = 1.6): number {
  const a = Math.abs(x)
  return a <= deadzone ? 0 : Math.sign(x) * ((a - deadzone) / (1 - deadzone)) ** power
}

/** Botón que hace una cosa al tocarlo y otra al mantenerlo. */
export class TapOrHold {
  private since: number | null = null
  private fired = false
  constructor(private holdTime = 0.5) {}
  update(down: boolean, now: number): 'tap' | 'hold' | null {
    if (down) {
      if (this.since === null) { this.since = now; this.fired = false }
      if (!this.fired && now - this.since >= this.holdTime) { this.fired = true; return 'hold' }
      return null
    }
    const tap = this.since !== null && !this.fired
    this.since = null
    return tap ? 'tap' : null
  }
}

/** Teclado, ratón y mando. */
export class InputManager {
  mouseSteer = false
  private down = new Set<string>()
  private mouseX = 0
  private padWas: boolean[] = []
  private usingPad = false
  private y = new TapOrHold()
  private start = new TapOrHold(0.8)

  constructor(private canvas: HTMLElement, private on: (a: Action) => void, private onLook: (dx: number, dy: number) => void) {
    const actionOf = (code: string) => (Object.keys(keymap) as Action[]).find((a) => keymap[a].includes(code))
    addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (e.target instanceof HTMLInputElement && e.target.type === 'text') return
      const a = actionOf(e.code)
      if (!a) return
      e.preventDefault()
      this.usingPad = false
      if (!e.repeat && !HELD.includes(a)) this.on(a)
      this.down.add(e.code)
    })
    addEventListener('keyup', (e) => this.down.delete(e.code))
    // Al perder el foco no llega el `keyup`: sin esto el coche seguiría acelerando solo.
    addEventListener('blur', () => this.down.clear())
    addEventListener('mousemove', (e) => {
      const locked = document.pointerLockElement === this.canvas
      if (this.mouseSteer && !(e.buttons & 2)) {
        if (locked) this.mouseX = clamp(this.mouseX + e.movementX / 420, -1, 1)
        else this.mouseX = clamp((e.clientX / innerWidth) * 2 - 1, -1, 1)
      } else if (locked || (e.buttons & 1 && e.target === this.canvas)) {
        this.onLook(-e.movementX * 0.0022, -e.movementY * 0.0022)
      }
    })
    canvas.addEventListener('contextmenu', (e) => e.preventDefault())
  }

  private held(a: Action): boolean { return keymap[a].some((c) => this.down.has(c)) }
  centre(): void { this.mouseX = 0 }

  /** Lee el estado y lo vuelca en `out`. `now` en segundos. */
  poll(out: DriverInput, dt: number, now: number): void {
    out.gas = this.held('gas') ? 1 : 0
    out.brake = this.held('brake') ? 1 : 0
    out.handbrake = this.held('handbrake') ? 1 : 0
    out.steer = (this.held('left') ? 1 : 0) - (this.held('right') ? 1 : 0)
    out.analogPedals = out.analogSteer = false
    if (this.mouseSteer && out.steer === 0) {
      out.steer = -stickCurve(this.mouseX, 0.02, 1.3)
      out.analogSteer = true
    }

    const pad = navigator.getGamepads?.().find((p) => p?.connected && p.mapping === 'standard')
    if (!pad) return
    const b = pad.buttons
    const steer = stickCurve(pad.axes[0]), lx = stickCurve(pad.axes[2]), ly = stickCurve(pad.axes[3])
    if (b.some((x) => x.pressed) || steer || b[6].value > 0.05 || b[7].value > 0.05) this.usingPad = true
    if (this.usingPad) {
      if (!out.gas && !out.brake) {
        out.gas = b[7].value
        out.brake = b[6].value
        out.analogPedals = true
      }
      if (!out.steer) { out.steer = -steer; out.analogSteer = true }
      if (b[0].pressed) out.handbrake = 1
      if (lx || ly) this.onLook(-lx * dt * 2.4, -ly * dt * 1.6)
    }
    const edge = (i: number, a: Action) => { if (b[i].pressed && !this.padWas[i]) this.on(a) }
    edge(1, 'reset'); edge(8, 'map'); edge(4, 'gearDown'); edge(5, 'gearUp')
    edge(12, 'lights'); edge(14, 'signalLeft'); edge(15, 'signalRight')
    const y = this.y.update(b[3].pressed, now), s = this.start.update(b[9].pressed, now)
    if (y) this.on(y === 'tap' ? 'camera' : 'cruise')
    if (s) this.on(s === 'tap' ? 'pause' : 'engine')
    this.padWas = b.map((x) => x.pressed)
  }
}
