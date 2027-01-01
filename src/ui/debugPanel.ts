import { KMH } from '../core/math'
import { t } from '../locales/i18n'
import type { VehicleSpec } from '../vehicle/spec'
import type { Vehicle } from '../vehicle/vehicle'

export interface DebugStats { fps: number; worstMs: number; calls: number; triangles: number; mirrorMs: number; mirrorCalls: number; mirrorOn: boolean; gear: string; trackS: number }
export interface PanelOptions {
  fov: { get(): number; set(v: number): void }
  resolution: { get(): number; set(v: number): void }
  automatic: { get(): boolean; set(v: boolean): void }
  mirror: { get(): boolean; set(v: boolean): void }
  mouseSteer: { get(): boolean; set(v: boolean): void }
}

/** Panel F3: medidas y deslizadores que cambian el coche en vivo. */
export class DebugPanel {
  readonly root = document.createElement('div')
  private rows = new Map<string, HTMLElement>()
  private bars: HTMLElement[] = []
  private syncs: (() => void)[] = []
  private next = 0

  constructor(parent: HTMLElement, private car: Vehicle, private original: VehicleSpec, opts: PanelOptions) {
    const { root } = this
    root.className = 'debug'
    root.hidden = true
    parent.append(root)
    // El panel no debe robar las teclas de conducir.
    root.addEventListener('keydown', (e) => { if (e.target instanceof HTMLInputElement) e.target.blur() })
    const h = (text: string) => root.append(Object.assign(document.createElement('h2'), { textContent: text }))
    h(t('debug.title'))
    const dl = document.createElement('dl')
    root.append(dl)
    for (const k of ['fps', 'calls', 'triangles', 'mirror', 'speed', 'rpm', 'gear', 'accel', 'position', 'track']) {
      const dd = document.createElement('dd')
      dl.append(Object.assign(document.createElement('dt'), { textContent: t(`debug.${k}`) }), dd)
      this.rows.set(k, dd)
    }
    h(t('debug.grip'))
    const grid = document.createElement('div')
    grid.className = 'grip'
    for (let i = 0; i < 4; i++) {
      const b = document.createElement('div'), fill = document.createElement('i')
      b.append(fill, document.createElement('span'))
      grid.append(b)
      this.bars.push(b)
    }
    root.append(grid, Object.assign(document.createElement('small'), { textContent: t('debug.grip.hint') }))

    const s = car.spec
    const slider = (key: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, unit = '') => {
      const label = document.createElement('label'), input = document.createElement('input'), out = document.createElement('output')
      Object.assign(input, { type: 'range', min: String(min), max: String(max), step: String(step) })
      const sync = () => {
        input.value = String(get())
        out.textContent = `${Number(get().toFixed(3))}${unit}`
      }
      input.addEventListener('input', () => {
        set(Number(input.value))
        sync()
      })
      input.addEventListener('change', () => input.blur())
      label.append(Object.assign(document.createElement('span'), { textContent: t(`debug.${key}`) }), input, out)
      root.append(label)
      this.syncs.push(sync)
      sync()
    }
    const check = (key: string, get: () => boolean, set: (v: boolean) => void) => {
      const label = document.createElement('label'), input = document.createElement('input')
      label.className = 'check'
      input.type = 'checkbox'
      const sync = () => { input.checked = get() }
      input.addEventListener('change', () => {
        set(input.checked)
        input.blur()
      })
      label.append(input, t(`debug.${key}`))
      root.append(label)
      this.syncs.push(sync)
      sync()
    }
    const sus = (f: (v: number) => void) => (v: number) => {
      f(v)
      car.applySuspension()
    }
    h(t('debug.group.motor'))
    slider('torque', 0.5, 2, 0.01, () => s.engine.torqueScale, (v) => (s.engine.torqueScale = v), '×')
    slider('brakes', 2000, 8000, 50, () => s.brakes.maxTorque, (v) => (s.brakes.maxTorque = v), ' N·m')
    slider('bias', 0.5, 0.95, 0.01, () => s.brakes.frontBias, (v) => (s.brakes.frontBias = v))
    h(t('debug.group.steering'))
    slider('steerIn', 0.5, 4, 0.05, () => s.steering.inRate, (v) => (s.steering.inRate = v))
    slider('steerBack', 0.5, 6, 0.05, () => s.steering.returnRate, (v) => (s.steering.returnRate = v))
    slider('steerLimit', 3, 11, 0.1, () => s.steering.lateralLimit, (v) => (s.steering.lateralLimit = v), ' m/s²')
    h(t('debug.group.suspension'))
    slider('front', 1.05, 2.4, 0.01, () => s.suspension.frontHz, sus((v) => (s.suspension.frontHz = v)), ' Hz')
    slider('rear', 1.05, 2.4, 0.01, () => s.suspension.rearHz, sus((v) => (s.suspension.rearHz = v)), ' Hz')
    slider('damping', 0.1, 1, 0.01, () => s.suspension.reboundDamping, sus((v) => {
      s.suspension.reboundDamping = v
      s.suspension.compressionDamping = Number((v * 0.6).toFixed(3))
    }))
    slider('rollFront', 0, 30000, 250, () => s.suspension.frontAntiRoll, (v) => (s.suspension.frontAntiRoll = v), ' N/m')
    slider('rollRear', 0, 30000, 250, () => s.suspension.rearAntiRoll, (v) => (s.suspension.rearAntiRoll = v), ' N/m')
    h(t('debug.group.grip'))
    slider('tyre', 0.4, 1.6, 0.01, () => s.tyre.grip, (v) => (s.tyre.grip = v))
    h(t('debug.group.aids'))
    check('abs', () => s.aids.abs, (v) => (s.aids.abs = v))
    check('traction', () => s.aids.traction, (v) => (s.aids.traction = v))
    check('stability', () => s.aids.stability, (v) => (s.aids.stability = v))
    check('hold', () => s.aids.autoHold, (v) => (s.aids.autoHold = v))
    check('automatic', opts.automatic.get, opts.automatic.set)
    check('mirrorOn', opts.mirror.get, opts.mirror.set)
    check('mouseSteer', opts.mouseSteer.get, opts.mouseSteer.set)
    slider('fov', 50, 85, 1, opts.fov.get, opts.fov.set, '°')
    slider('resolution', 0.5, 2, 0.05, opts.resolution.get, opts.resolution.set, '×')

    const copy = Object.assign(document.createElement('button'), { textContent: t('debug.copy') })
    copy.addEventListener('click', async () => {
      let ok = true
      try { await navigator.clipboard.writeText(JSON.stringify(s, null, 2)) } catch { ok = false }
      copy.textContent = t(ok ? 'debug.copied' : 'debug.copyFail')
      setTimeout(() => (copy.textContent = t('debug.copy')), 1500)
      copy.blur()
    })
    const restore = Object.assign(document.createElement('button'), { textContent: t('debug.restore') })
    restore.addEventListener('click', () => {
      // Se copia grupo a grupo para no romper las referencias que ya tiene el coche.
      for (const k of ['engine', 'brakes', 'steering', 'suspension', 'tyre', 'aids'] as const) Object.assign(s[k], structuredClone(this.original[k]))
      car.applySuspension()
      this.sync()
      restore.blur()
    })
    root.append(copy, restore)
  }

  sync(): void { for (const f of this.syncs) f() }
  toggle(): void {
    this.root.hidden = !this.root.hidden
    this.sync()
  }
  get open() { return !this.root.hidden }

  update(now: number, st: DebugStats): void {
    if (!this.open || now < this.next) return
    this.next = now + 0.1
    const c = this.car, p = c.body.translation()
    const set = (k: string, v: string) => (this.rows.get(k)!.textContent = v)
    set('fps', t('debug.fpsValue', { fps: st.fps.toFixed(0), ms: st.worstMs.toFixed(0) }))
    set('calls', String(st.calls))
    set('triangles', st.triangles.toLocaleString('es'))
    set('mirror', st.mirrorOn ? `${st.mirrorMs.toFixed(1)} ms · ${st.mirrorCalls}` : '–')
    set('speed', `${(c.speed * KMH).toFixed(1)} km/h`)
    set('rpm', `${c.rpm.toFixed(0)} rpm`)
    set('gear', st.gear)
    set('accel', `${c.accelLong.toFixed(1)} / ${c.accelLat.toFixed(1)} m/s²`)
    set('position', `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}`)
    set('track', `${st.trackS.toFixed(0)} m`)
    c.wheels.forEach((w, i) => {
      const fill = this.bars[i].firstElementChild as HTMLElement
      fill.style.height = `${Math.round(Math.min(1, w.usage) * 100)}%`
      fill.className = w.slip > 1.15 ? 'over' : ''
      this.bars[i].lastElementChild!.textContent = `${Math.round(w.usage * 100)} %`
    })
  }
}
