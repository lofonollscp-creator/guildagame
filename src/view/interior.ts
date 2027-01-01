import * as THREE from 'three'
import { clamp, KMH, lerp } from '../core/math'
import { t } from '../locales/i18n'
import type { Vehicle } from '../vehicle/vehicle'
import { CABIN, strut } from './carExterior'

const DIAL = { radius: 0.058, start: (225 * Math.PI) / 180, sweep: (270 * Math.PI) / 180 }

function dialTexture(max: number, step: number, label: string, unit: string, red?: number, divide = 1): THREE.CanvasTexture {
  const N = 512, c = document.createElement('canvas')
  c.width = c.height = N
  const g = c.getContext('2d')!
  g.fillStyle = '#0d0f11'
  g.fillRect(0, 0, N, N)
  g.translate(N / 2, N / 2)
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const minor = step / 5
  for (let v = 0; v <= max + 1e-6; v += minor) {
    const a = DIAL.start - (v / max) * DIAL.sweep
    const major = Math.abs(v / step - Math.round(v / step)) < 1e-6
    const hot = red !== undefined && v >= red
    g.strokeStyle = hot ? '#e2482f' : major ? '#f1f3f2' : '#8f979b'
    g.lineWidth = major ? 7 : 3
    const r0 = 236, r1 = major ? 202 : 218
    g.beginPath()
    g.moveTo(Math.cos(a) * r0, -Math.sin(a) * r0)
    g.lineTo(Math.cos(a) * r1, -Math.sin(a) * r1)
    g.stroke()
    if (major) {
      g.fillStyle = hot ? '#e2482f' : '#f1f3f2'
      g.font = '600 38px sans-serif'
      g.fillText(String(Math.round(v / divide)), Math.cos(a) * 164, -Math.sin(a) * 164)
    }
  }
  g.fillStyle = '#a7afb3'
  g.font = '500 30px sans-serif'
  g.fillText(label, 0, 96)
  g.font = '400 24px sans-serif'
  g.fillText(unit, 0, 130)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  return tex
}

export interface DashState {
  gear: string; cruise: number | null; lights: boolean; left: boolean; right: boolean
  handbrake: boolean; engine: boolean; abs: boolean; stability: boolean; km: string
}

/** Habitáculo: salpicadero, volante, relojes y retrovisor. */
export class Interior {
  readonly group = new THREE.Group()
  readonly mirrorGlass: THREE.Mesh
  private wheel = new THREE.Group()
  private speedNeedle: THREE.Object3D
  private rpmNeedle: THREE.Object3D
  private screen: CanvasRenderingContext2D
  private screenTexture: THREE.CanvasTexture
  private lastScreen = ''
  private shownSpeed = 0
  private shownRpm = 0

  constructor(mirrorMap: THREE.Texture) {
    const std = (color: number, roughness = 0.85, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness, envMapIntensity: 0.55 })
    const soft = std(0x4b4843, 1), dark = std(0x2b2926, 0.9), lining = std(0x8d8a84, 1), fabric = std(0x34373c, 1)
    const metal = std(0x8e9397, 0.4, 0.8)
    const add = (g: THREE.BufferGeometry, m: THREE.Material, to: THREE.Object3D = this.group) => {
      const mesh = new THREE.Mesh(g, m)
      mesh.receiveShadow = true
      to.add(mesh)
      return mesh
    }

    // Salpicadero: perfil lateral extruido a lo ancho.
    const s = new THREE.Shape()
    s.moveTo(0.9, 0.94); s.quadraticCurveTo(0.72, 0.955, 0.6, 0.935); s.quadraticCurveTo(0.52, 0.92, 0.5, 0.86)
    s.lineTo(0.53, 0.72); s.lineTo(0.62, 0.55); s.lineTo(0.95, 0.5); s.closePath()
    add(new THREE.ExtrudeGeometry(s, { depth: 1.5, bevelEnabled: false, curveSegments: 10 }).rotateY(Math.PI / 2).translate(-0.75, 0, 0), soft)
    add(new THREE.BoxGeometry(1.46, 0.012, 0.012).translate(0, 0.845, -0.492), metal)
    // Visera de los relojes.
    const hood = new THREE.Shape()
    hood.moveTo(-0.19, 0); hood.lineTo(-0.175, 0.075); hood.quadraticCurveTo(0, 0.125, 0.175, 0.075); hood.lineTo(0.19, 0)
    hood.lineTo(0.175, 0); hood.lineTo(0.162, 0.064); hood.quadraticCurveTo(0, 0.11, -0.162, 0.064); hood.lineTo(-0.175, 0); hood.closePath()
    add(new THREE.ExtrudeGeometry(hood, { depth: 0.1, bevelEnabled: false }).translate(-0.36, 0.936, -0.555), dark)

    // Relojes.
    const cluster = new THREE.Group()
    cluster.position.set(-0.36, 0.95, -0.5)
    cluster.rotation.x = -0.32
    this.group.add(cluster)
    add(new THREE.BoxGeometry(0.34, 0.125, 0.01).translate(0, -0.004, -0.012), dark, cluster)
    const face = (x: number, tex: THREE.Texture) => {
      const m = new THREE.Mesh(
        new THREE.CircleGeometry(DIAL.radius, 48),
        new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.45, roughness: 0.6 }),
      )
      m.position.set(x, 0, 0)
      cluster.add(m)
      const rim = add(new THREE.TorusGeometry(DIAL.radius + 0.002, 0.003, 8, 48), metal, cluster)
      rim.position.set(x, 0, 0.002)
      const needle = new THREE.Group()
      const n = new THREE.Mesh(
        new THREE.BoxGeometry(0.056, 0.0026, 0.0015).translate(0.02, 0, 0),
        new THREE.MeshStandardMaterial({ color: 0xe8492c, emissive: 0xe8492c, emissiveIntensity: 0.7 }),
      )
      const hub = add(new THREE.CylinderGeometry(0.008, 0.008, 0.005, 20).rotateX(Math.PI / 2), dark, needle)
      hub.position.z = 0.001
      needle.add(n)
      needle.position.set(x, 0, 0.005)
      cluster.add(needle)
      return needle
    }
    this.rpmNeedle = face(-0.105, dialTexture(7000, 1000, t('dash.rpm'), 'x1000', 6200, 1000))
    this.speedNeedle = face(0.105, dialTexture(220, 20, t('dash.speed'), ''))

    // Pantalla central: marcha, testigos y cuentakilómetros.
    const sc = document.createElement('canvas')
    sc.width = 256
    sc.height = 320
    this.screen = sc.getContext('2d')!
    this.screenTexture = new THREE.CanvasTexture(sc)
    this.screenTexture.colorSpace = THREE.SRGBColorSpace
    this.screenTexture.anisotropy = 8
    const display = new THREE.Mesh(
      new THREE.PlaneGeometry(0.088, 0.11),
      new THREE.MeshStandardMaterial({ map: this.screenTexture, emissiveMap: this.screenTexture, emissive: 0xffffff, emissiveIntensity: 0.7, roughness: 0.5 }),
    )
    display.position.z = 0.001
    cluster.add(display)

    // Volante.
    const column = new THREE.Group()
    column.position.set(-0.36, 0.78, -0.31)
    column.rotation.x = -0.42
    this.group.add(column)
    column.add(this.wheel)
    add(new THREE.TorusGeometry(0.18, 0.0155, 14, 64), std(0x17181a, 0.7), this.wheel)
    add(new THREE.SphereGeometry(0.06, 24, 12).scale(1.1, 0.85, 0.35), dark, this.wheel)
    for (const [a, w] of [[0, 0.034], [Math.PI, 0.034], [-Math.PI / 2, 0.042]] as const) {
      add(new THREE.BoxGeometry(0.135, w, 0.013).translate(0.11, 0, -0.004).rotateZ(a), a === -Math.PI / 2 ? metal : dark, this.wheel)
    }
    add(new THREE.BoxGeometry(0.012, 0.01, 0.034).translate(0, 0.18, 0), std(0xb9bec2, 0.5), this.wheel)
    add(new THREE.CylinderGeometry(0.035, 0.045, 0.2, 20).rotateX(Math.PI / 2).translate(0, 0, -0.12), dark, column)
    for (const q of [-1, 1]) add(new THREE.BoxGeometry(0.13, 0.012, 0.014).translate(q * 0.1, 0.02, -0.045), dark, column)

    // Consola, pantalla apagada, aireadores, palanca y freno de mano.
    add(new THREE.BoxGeometry(0.25, 0.145, 0.02).translate(0.02, 0.87, -0.5), std(0x07080a, 0.15))
    for (const x of [-0.66, -0.14, 0.2, 0.64]) for (let k = 0; k < 4; k++) {
      add(new THREE.BoxGeometry(0.1, 0.006, 0.02).translate(x, 0.855 - k * 0.016 - (Math.abs(x) < 0.3 ? 0.085 : 0), -0.498), dark)
    }
    add(new THREE.BoxGeometry(0.22, 0.3, 0.95).translate(0, 0.42, 0.0), soft)
    add(new THREE.CylinderGeometry(0.008, 0.01, 0.16, 10).rotateX(-0.2).translate(0, 0.64, -0.18), metal)
    add(new THREE.SphereGeometry(0.027, 18, 12).translate(0, 0.72, -0.165), dark)
    add(strut([0.03, 0.6, 0.28], [0.03, 0.66, 0.07], 0.026, 0.026), dark)

    // Asientos, puertas, suelo y techo.
    for (const x of [-0.36, 0.36]) {
      add(new THREE.BoxGeometry(0.48, 0.16, 0.5).translate(x, 0.46, 0.28), fabric)
      add(new THREE.BoxGeometry(0.46, 0.62, 0.13).rotateX(0.24).translate(x, 0.78, 0.62), fabric)
      add(new THREE.BoxGeometry(0.25, 0.17, 0.09).rotateX(0.16).translate(x, 1.18, 0.69), fabric)
    }
    add(new THREE.BoxGeometry(1.24, 0.6, 0.16).rotateX(0.28).translate(0, 0.78, 1.38), fabric)
    add(new THREE.BoxGeometry(1.5, 0.04, 2.7).translate(0, 0.3, 0.45), dark)
    for (const q of [-1, 1]) {
      add(new THREE.BoxGeometry(0.06, 0.64, 2.5).translate(q * 0.79, 0.65, 0.42), soft)
      add(new THREE.BoxGeometry(0.09, 0.03, 2.3).translate(q * 0.77, 0.965, 0.38), dark)
      add(new THREE.BoxGeometry(0.08, 0.045, 0.5).translate(q * 0.73, 0.76, 0.1), dark)
    }
    const { screenBase: sb, screenTop: st, rearTop: rt, rearBase: rb, b, bBase } = CABIN
    for (const q of [-1, 1]) {
      const f = (p: number[], dx = 0): [number, number, number] => [q * (p[0] - 0.035 + dx), p[1] - 0.012, p[2] + 0.02]
      add(strut(f(sb), f(st), 0.05, 0.045), lining)
      add(strut(f(st), f(b), 0.06, 0.045), lining)
      add(strut(f(b), f(rt), 0.06, 0.045), lining)
      add(strut(f(b), f(bBase), 0.04, 0.12), lining)
      add(strut(f(rt), f(rb), 0.17, 0.05), lining)
    }
    add(new THREE.BoxGeometry(1.16, 0.03, 1.5).translate(0, 1.425, 0.56), lining)
    for (const q of [-0.34, 0.34]) add(new THREE.BoxGeometry(0.4, 0.014, 0.15).rotateX(0.1).translate(q, 1.395, -0.05), lining)

    // Retrovisor central.
    const mirror = new THREE.Group()
    mirror.position.set(-0.09, 1.3, -0.29)
    mirror.rotation.set(0.05, -0.32, 0)
    this.group.add(mirror)
    add(new THREE.BoxGeometry(0.235, 0.074, 0.022), dark, mirror)
    add(new THREE.CylinderGeometry(0.007, 0.007, 0.07, 8).translate(0, 0.045, -0.012), dark, mirror)
    const plane = new THREE.PlaneGeometry(0.22, 0.06)
    const uv = plane.attributes.uv as THREE.BufferAttribute
    for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i))
    this.mirrorGlass = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map: mirrorMap, color: 0xd6dade }))
    this.mirrorGlass.position.z = 0.0125
    mirror.add(this.mirrorGlass)
  }

  update(dt: number, car: Vehicle, d: DashState): void {
    this.wheel.rotation.z = car.steerAngle * car.spec.steering.ratio
    // Las agujas tienen algo de inercia, como las de verdad.
    const k = 1 - Math.exp(-dt * 14)
    this.shownSpeed = lerp(this.shownSpeed, Math.abs(car.speed) * KMH, k)
    this.shownRpm = lerp(this.shownRpm, car.rpm, k)
    this.speedNeedle.rotation.z = DIAL.start - clamp(this.shownSpeed / 220, 0, 1.02) * DIAL.sweep
    this.rpmNeedle.rotation.z = DIAL.start - clamp(this.shownRpm / 7000, 0, 1.02) * DIAL.sweep

    const key = JSON.stringify(d)
    if (key !== this.lastScreen) {
      this.lastScreen = key
      this.drawScreen(d)
    }
  }

  private drawScreen(d: DashState): void {
    const g = this.screen
    g.fillStyle = '#090b0d'
    g.fillRect(0, 0, 256, 320)
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    const arrow = (x: number, dir: number, on: boolean) => {
      g.fillStyle = on ? '#37d267' : '#1c2422'
      g.beginPath()
      g.moveTo(x + dir * 24, 34); g.lineTo(x, 12); g.lineTo(x, 25); g.lineTo(x - dir * 20, 25)
      g.lineTo(x - dir * 20, 43); g.lineTo(x, 43); g.lineTo(x, 56); g.closePath()
      g.fill()
    }
    arrow(40, -1, d.left)
    arrow(216, 1, d.right)
    g.fillStyle = '#f3f5f4'
    g.font = '700 104px sans-serif'
    g.fillText(d.gear, 128, 118)
    g.font = '600 30px sans-serif'
    g.fillStyle = d.cruise === null ? '#3a4245' : '#37d267'
    g.fillText(d.cruise === null ? t('dash.cruiseOff') : t('dash.cruise', { v: Math.round(d.cruise) }), 128, 196)
    const lamp = (x: number, text: string, on: boolean, color: string) => {
      g.fillStyle = on ? color : '#1e2426'
      g.font = '700 24px sans-serif'
      g.fillText(text, x, 240)
    }
    lamp(30, 'P', d.handbrake, '#f04a33')
    lamp(78, 'ABS', d.abs, '#f2b32c')
    lamp(138, 'ESC', d.stability, '#f2b32c')
    lamp(196, t('dash.lights'), d.lights, '#37d267')
    lamp(238, '!', !d.engine, '#f04a33')
    g.fillStyle = '#9aa4a8'
    g.font = '500 28px sans-serif'
    g.fillText(d.km, 128, 290)
    this.screenTexture.needsUpdate = true
  }
}
