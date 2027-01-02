import RAPIER from '@dimforge/rapier3d-compat'
import { existsSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { clamp, GRAVITY } from '../src/core/math'
import { Simulation, TICK } from '../src/core/simulation'
import { loadSpec } from '../src/vehicle/spec'
import { maxSteerAngle } from '../src/vehicle/steering'
import { choquesEdificios } from '../src/world/mapa/edificios-forma'
import { Fisica, type Choque } from '../src/world/mapa/fisica'
import { readTables } from '../src/world/mapa/format'
import { choques } from '../src/world/mapa/objetos'
import { LADO, preparar, type Pieza } from '../src/world/mapa/pieza'
import { postes } from '../src/world/mapa/senales'

const DIR = process.env.PIEZAS ?? 'public/mundo/mapa/p'
export interface Punto { x: number; y: number; z: number; medio: number; unico: boolean; rotonda: boolean; s: number }

export function ruta(a: number[]): Punto[] {
  const out: Punto[] = []
  for (let i = 0; i < a.length; i += 6) {
    const p = { x: a[i], y: a[i + 1], z: a[i + 2], medio: a[i + 3], unico: a[i + 4] > 0, rotonda: a[i + 5] > 0, s: 0 }, q = out.at(-1)
    if (q) p.s = q.s + Math.hypot(p.x - q.x, p.z - q.z)
    if (!q || p.s - q.s > 1.5) out.push(p)
  }
  return out
}

/** El mapa sin gráficos, con la misma física que el juego, cargado según avanza el coche. */
export class MapaDePrueba {
  readonly S: Simulation
  fisica!: Fisica
  ox = 0
  oz = 0
  faltan = new Set<string>()
  private puestas = new Map<string, Pieza | null>()

  constructor(x: number, y: number, z: number, yaw: number, private obstaculos = true) {
    this.ox = Math.round(x / LADO) * LADO
    this.oz = Math.round(z / LADO) * LADO
    this.S = new Simulation(loadSpec(), { x: x - this.ox, y: y + 0.05, z: z - this.oz, yaw }, (w, firmes) => {
      this.fisica = new Fisica(w, firmes)
      this.fisica.mover(this.ox, this.oz)
      this.cargar(x, z)
      this.fisica.seguir(x - this.ox, z - this.oz, true)
    })
  }

  private cargar(x: number, z: number): void {
    const ci = Math.floor(x / LADO), cj = Math.floor(z / LADO)
    for (const [k, p] of this.puestas) {
      const [i, j] = k.split('_').map(Number)
      if (Math.abs(i - ci) > 1 || Math.abs(j - cj) > 1) { if (p) this.fisica.quitar(p); this.puestas.delete(k) }
    }
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      const k = `${i}_${j}`, f = `${DIR}/${k}.bin`
      if (this.puestas.has(k) || Math.hypot(Math.max(i * LADO - x, 0, x - (i + 1) * LADO), Math.max(j * LADO - z, 0, z - (j + 1) * LADO)) > 200) continue
      if (!existsSync(f)) { this.faltan.add(k); this.puestas.set(k, null); continue }
      const b = gunzipSync(readFileSync(f)), t = readTables(new Uint8Array(b).buffer), p = preparar(i, j, t)
      const c: Choque[] = []
      if (this.obstaculos) {
        for (const q of choquesEdificios(p.resto)) c.push({ forma: 'caja', x: q.x, y: q.y + q.alto / 2, z: q.z, hx: q.ancho / 2, hy: q.alto / 2, hz: q.fondo / 2, yaw: q.rumbo, pitch: 0 })
        if (p.resto['sen/solidos']) for (const q of postes(p.resto)) c.push({ forma: 'cilindro', x: q.x, y: q.y + 1.2, z: q.z, hx: 0.05, hy: 1.3, hz: 0, yaw: 0, pitch: 0 })
        c.push(...choques(p.resto))
      }
      this.fisica.poner(p, c, [])
      this.puestas.set(k, p)
    }
  }

  /** Como el juego: carga, suelo y cambio de origen. */
  seguir(): void {
    const t = this.S.car.body.translation()
    this.cargar(t.x + this.ox, t.z + this.oz)
    while (this.fisica.seguir(t.x, t.z));
    if (Math.max(Math.abs(t.x), Math.abs(t.z)) > 1100) {
      const nx = Math.round((t.x + this.ox) / LADO) * LADO, nz = Math.round((t.z + this.oz) / LADO) * LADO
      this.S.car.shift(this.ox - nx, this.oz - nz)
      this.ox = nx
      this.oz = nz
      this.fisica.mover(nx, nz)
    }
  }

  /** Coloca el punto de mira sin conducir: para sondear el suelo. */
  saltar(x: number, z: number): void {
    this.S.car.body.setTranslation({ x: x - this.ox, y: 3000, z: z - this.oz }, true)
    this.seguir()
    this.S.world.propagateModifiedBodyPositionsToColliders()
    this.S.world.step()
  }
  sonda(x: number, z: number, desde: number, largo = 60): number {
    for (const d of [0, 0.002]) {
      const h = this.S.world.castRay(new RAPIER.Ray({ x: x - this.ox + d, y: desde, z: z - this.oz + d }, { x: 0, y: -1, z: 0 }), largo, true, undefined, undefined, undefined, this.S.car.body)
      if (h) return desde - h.timeOfImpact
    }
    return NaN
  }
}

/** Línea que sigue el coche: el carril derecho, o el centro si la calle es estrecha o de sentido único. */
export function carril(r: Punto[], fino = false): { x: number; z: number; y: number; s: number; v: number }[] {
  // En una esquina cerrada se abre hacia el centro, como haría cualquiera.
  const radio = (i: number) => {
    const a = r[Math.max(0, i - 2)], b = r[i], c = r[Math.min(r.length - 1, i + 2)]
    const t = Math.atan2((b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z))
    return { radio: Math.hypot(c.x - a.x, c.z - a.z) / 2 / Math.max(Math.abs(t), 0.01), signo: Math.sign(t) }
  }
  // En una horquilla, por fuera.
  const fuera = (i: number) => (fino ? -radio(i).signo * Math.max(0, r[i].medio - 1.5) * clamp((9 - radio(i).radio) / 4, 0, 1) : 0)
  const lado = r.map((p, i) => (p.unico || p.rotonda ? 0 : Math.max(0, Math.min(p.medio / 2, p.medio - (fino ? 1.5 : 1.15))) * clamp((radio(i).radio - 7) / 8, 0, 1)) + fuera(i))
  const suave = lado.map((_, i) => { let a = 0, n = 0; for (let k = Math.max(0, i - 4); k <= Math.min(r.length - 1, i + 4); k++) { a += lado[k]; n++ } return a / n })
  const pts = r.map((p, i) => {
    const a = r[Math.max(0, i - 1)], b = r[Math.min(r.length - 1, i + 1)], L = Math.hypot(b.x - a.x, b.z - a.z) || 1
    return { x: p.x - ((b.z - a.z) / L) * suave[i], z: p.z + ((b.x - a.x) / L) * suave[i], y: p.y, s: p.s, v: 25 }
  })
  for (let i = 3; i < pts.length - 3; i++) {
    const [a, b, c] = [pts[i - 3], pts[i], pts[i + 3]]
    const t = Math.abs(Math.atan2((b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z)))
    const k = t / (Math.hypot(c.x - a.x, c.z - a.z) / 2 + 0.01)
    pts[i].v = clamp(Math.sqrt(3.2 / Math.max(k, 1e-4)), 3.2, 25)
  }
  for (let i = pts.length - 2; i >= 0; i--) pts[i].v = Math.min(pts[i].v, Math.sqrt(pts[i + 1].v ** 2 + 2 * 2.5 * (pts[i + 1].s - pts[i].s)))
  return pts
}

export interface Informe { km: number; minutos: number; llega: boolean; donde: string; maniobras: number; saltos: { s: number; x: number; z: number; g: number }[]; desvio: number; faltan: string[] }

/** Conduce la ruta entera por su carril y apunta golpes verticales, atascos y salidas. `permitidas`: marchas atrás para salir de un mismo sitio. */
export function conducir(r: Punto[], desde = 0, hasta = Infinity, permitidas = 0): Informe {
  const fino = permitidas > 0, c = carril(r, fino)
  let i = Math.max(2, c.findIndex((p) => p.s >= desde))
  const fin = Math.min(c.length - 12, hasta === Infinity ? 1e9 : c.findIndex((p) => p.s >= hasta) < 0 ? 1e9 : c.findIndex((p) => p.s >= hasta))
  const a = c[i], b = c[i + 2], M = new MapaDePrueba(a.x, a.y, a.z, Math.atan2(-(b.z - a.z), b.x - a.x) - Math.PI / 2)
  const { S } = M, { car, input } = S
  input.analogPedals = input.analogSteer = true
  const saltos: Informe['saltos'] = []
  let maniobras = 0, aqui = 0, sitio = -1e9, atras = 0, giro = 0, vy = 0, quieto = 0, desvio = 0, ultimo = -1e9
  const s0 = a.s, t0 = S.time
  const informe = (llega: boolean, donde = ''): Informe => ({ km: (c[i].s - s0) / 1000, minutos: (S.time - t0) / 60, llega, donde, maniobras, saltos, desvio, faltan: [...M.faltan] })
  while (i < fin) {
    if (Math.round(S.time / TICK) % 12 === 0) M.seguir()
    const t = car.body.translation(), x = t.x + M.ox, z = t.z + M.oz
    while (i < fin && (c[i + 1].x - x) * (c[i + 1].x - c[i].x) + (c[i + 1].z - z) * (c[i + 1].z - c[i].z) < 0) i++
    const d = Math.hypot(c[i].x - x, c[i].z - z)
    desvio = Math.max(desvio, Math.min(d, 99))
    if (d > 12) return informe(false, `fuera de la ruta a ${d.toFixed(0)} m, en ${x.toFixed(0)},${z.toFixed(0)}`)
    const v = car.speed, mira = fino ? 2 + Math.abs(v) * 0.35 : 2.5 + Math.abs(v) * 0.55
    let k = i
    while (k < c.length - 1 && Math.hypot(c[k].x - x, c[k].z - z) < mira) k++
    const q = car.body.rotation(), yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
    const dx = c[k].x - x, dz = c[k].z - z, h = Math.atan2(-dx, -dz), e = Math.atan2(Math.sin(h - yaw), Math.cos(h - yaw))
    const D = Math.max(3, Math.hypot(dx, dz))
    input.steer = clamp(Math.atan((2 * car.spec.wheelbase * Math.sin(e)) / D) / maxSteerAngle(car.spec, Math.abs(v)), -1, 1)
    const want = Math.min(c[i].v, c[Math.min(c.length - 1, i + 1)].v)
    input.gas = v < want ? clamp((want - v) * 0.5, 0.15, 1) : 0
    input.brake = v > want + 0.7 ? clamp((v - want) * 0.25, 0, 1) : 0
    if (atras > 0) {
      atras -= TICK
      input.gas = 0
      input.brake = 0.6
      input.steer = giro
    }
    S.tick()
    const nv = car.body.linvel().y, g = Math.abs(nv - vy) / TICK / GRAVITY
    vy = nv
    if (S.time - t0 > 1.5 && g > 1.3 && c[i].s - ultimo > 8) { ultimo = c[i].s; saltos.push({ s: Math.round(c[i].s), x: Math.round(x), z: Math.round(z), g: +g.toFixed(1) }) }
    quieto = Math.abs(v) < 0.4 && S.time - t0 > 4 ? quieto + TICK : 0
    if (quieto > 1 && atras <= 0 && permitidas > 0) {
      if (Math.abs(c[i].s - sitio) > 12) { sitio = c[i].s; aqui = 0 }
      if (aqui++ < permitidas) { maniobras++; atras = 1 + aqui * 0.3; giro = -Math.sign(input.steer || 1); quieto = 0 }
    }
    if (quieto > 5) return informe(false, `atascado en ${x.toFixed(1)},${z.toFixed(1)} (km ${(c[i].s / 1000).toFixed(2)})`)
  }
  return informe(true)
}
