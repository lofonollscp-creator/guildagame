import { clamp, lerp, noise2, smoothstep } from '../core/math'

/**
 * Pista de pruebas: un eje cerrado, con su perfil de altura y su anchura.
 * `heading` en radianes desde +X hacia el norte (-Z); positivo = giro a la izquierda.
 */
export interface TrackPoint {
  s: number; x: number; y: number; z: number
  heading: number; curvature: number; grade: number
  /** Ancho de calzada, sin arcenes. */
  width: number
  /** Peralte: pendiente transversal, positiva si sube hacia la derecha. */
  bank: number
  /** Del centro a la línea de borde, si no coincide con el ancho. */
  line?: number
}

/** Carretera genérica: la pista cerrada o un tramo real, abierto por los extremos. */
export interface Road {
  points: TrackPoint[]
  length: number
  step: number
  open?: boolean
  roundabout?: { s: number }
}

type Zone = 'recta' | 'montana' | 'cuesta' | 'pueblo' | 'rotonda' | 'enlace'
interface Segment { zone: Zone; length: number; angle: number; transition: number; width: number; tag?: string }

const straight = (length: number, zone: Zone = 'enlace', tag?: string, width = 7): Segment =>
  ({ zone, length, angle: 0, transition: 0, width, tag })

/** Curva con entrada y salida progresivas. `deg` positivo = izquierda. */
function curve(radius: number, deg: number, zone: Zone = 'enlace', tag?: string, width = 7): Segment {
  const angle = (deg * Math.PI) / 180
  const transition = Math.min(0.45 * radius * Math.abs(angle), 4 + radius * 0.35)
  return { zone, length: radius * Math.abs(angle) + transition, angle, transition, width, tag }
}

export const ROUNDABOUT = { outer: 18, island: 9, drive: 13.5 }
export const SPEED_HUMP = { length: 4, height: 0.06 }
export const DIP = { length: 12, depth: 0.11 }
const STEP = 0.25

function segments(closeA: number, closeB: number): Segment[] {
  return [
    straight(1600, 'recta', 'recta'),
    curve(120, 90, 'enlace', 'salida'),
    straight(50, 'montana', 'montana'),
    curve(55, -50, 'montana', 'c1'),
    straight(35, 'montana'),
    curve(42, 105, 'montana', 'c2'),
    straight(45, 'montana'),
    curve(30, -95, 'montana', 'c3', 7.4),
    straight(55, 'montana'),
    curve(17, 165, 'montana', 'horquilla', 8.4),
    straight(50, 'montana'),
    curve(60, -70, 'montana', 'c5'),
    straight(25, 'montana'),
    curve(85, 55, 'montana', 'c6'),
    curve(110, -20, 'montana', 'c7'),
    straight(260, 'cuesta', 'subida'),
    straight(110, 'cuesta', 'cima'),
    straight(260, 'cuesta', 'bajada'),
    straight(closeA, 'enlace', 'cierreA'),
    straight(70, 'enlace', 'baden'),
    straight(35, 'pueblo', 'entrada', 5.6),
    curve(70, 14, 'pueblo', undefined, 5),
    straight(45, 'pueblo', 'calle', 5),
    curve(60, -24, 'pueblo', undefined, 5),
    straight(40, 'pueblo', undefined, 5),
    curve(70, 10, 'pueblo', 'finPueblo', 5),
    straight(90, 'enlace'),
    straight(60, 'rotonda', 'rotonda'),
    straight(90, 'enlace'),
    curve(90, 90, 'enlace', 'vuelta1'),
    straight(closeB, 'enlace', 'cierreB'),
    curve(90, 90, 'enlace', 'vuelta2'),
  ]
}

const totalLength = (segs: Segment[]) => segs.reduce((a, g) => a + g.length, 0)

/** Curvatura en un punto del segmento: rampa, tramo constante y rampa (clotoides). */
function curvatureAt(g: Segment, u: number): number {
  if (!g.angle) return 0
  const k = g.angle / (g.length - g.transition)
  return k * clamp(Math.min(u, g.length - u) / g.transition, 0, 1)
}

interface Raw { x: number; z: number; heading: number; curvature: number; width: number; zone: Zone }

function integrate(segs: Segment[], step: number): { points: Raw[]; end: Raw; step: number } {
  const total = totalLength(segs)
  const n = Math.round(total / step)
  const h = total / n
  const points: Raw[] = []
  let x = 0, z = 0, heading = 0, i = 0, start = 0
  for (let k = 0; k <= n; k++) {
    const s = Math.min(k * h, total - 1e-9)
    while (i < segs.length - 1 && s >= start + segs[i].length) start += segs[i++].length
    const g = segs[i]
    points.push({ x, z, heading, curvature: curvatureAt(g, s - start), width: g.width, zone: g.zone })
    const m = Math.min(s + h / 2, total - 1e-9)
    let j = i, sm = start
    while (j < segs.length - 1 && m >= sm + segs[j].length) sm += segs[j++].length
    const km = curvatureAt(segs[j], m - sm)
    const mid = heading + (km * h) / 2
    x += Math.cos(mid) * h
    z -= Math.sin(mid) * h
    heading += km * h
  }
  return { points: points.slice(0, n), end: points[n], step: h }
}

export interface Track extends Road {
  points: TrackPoint[]
  length: number
  step: number
  zones: Zone[]
  /** Posición (m) del inicio de cada tramo con nombre. */
  marks: Record<string, number>
  hump: number
  dip: number
  roundabout: { s: number; x: number; y: number; z: number; heading: number }
  parking: { x: number; y: number; z: number; heading: number; length: number; width: number; access: number }
}

export function buildTrack(): Track {
  // Las dos rectas de cierre son perpendiculares: su longitud sale de una resta.
  const open = integrate(segments(100, 100), STEP).end
  const closeA = 100 + open.x
  const closeB = 100 - open.z
  if (closeA < 30 || closeB < 30) throw new Error(`La pista no cierra: ${closeA}, ${closeB}`)
  const segs = segments(closeA, closeB)
  const { points: raw, step } = integrate(segs, STEP)
  const length = totalLength(segs)

  const marks: Record<string, number> = {}
  let acc = 0
  for (const g of segs) {
    if (g.tag) marks[g.tag] = acc
    acc += g.length
  }

  // Perfil de altura por puntos; el suavizado convierte los quiebros en acuerdos parabólicos.
  const m = marks
  const topOfMountain = 16, grade = 0.08
  const crest = topOfMountain + grade * (m.cima - m.subida)
  const foot = crest - grade * (m.cierreA - m.bajada)
  const village = 6
  const knots: [number, number][] = [
    [0, 0], [m.salida, 0], [m.montana, 1], [m.subida, topOfMountain], [m.cima, crest], [m.bajada, crest],
    [m.cierreA, foot], [m.baden, village], [m.calle, village], [m.finPueblo, village - 0.8],
    [m.rotonda - 40, village - 1.5], [m.vuelta1, village - 1.5], [m.vuelta2, 0.3], [length, 0],
  ]
  const n = raw.length
  const base = new Float64Array(n)
  for (let i = 0, k = 0; i < n; i++) {
    const s = i * step
    while (k < knots.length - 2 && s > knots[k + 1][0]) k++
    const [s0, y0] = knots[k], [s1, y1] = knots[k + 1]
    base[i] = lerp(y0, y1, (s - s0) / (s1 - s0))
  }
  const height = smoothLoop(base, Math.round(50 / step))
  const width = smoothLoop(Float64Array.from(raw, (p) => p.width), Math.round(14 / step))
  const bank = smoothLoop(
    Float64Array.from(raw, (p) => (p.zone === 'montana' ? clamp(p.curvature * 2.2, -0.045, 0.045) : 0)),
    Math.round(20 / step),
  )

  const hump = m.entrada + 22
  const dip = m.baden + 30
  const points: TrackPoint[] = raw.map((p, i) => {
    const s = i * step
    let y = height[i]
    const a = Math.abs(s - hump) / (SPEED_HUMP.length / 2)
    if (a < 1) y += SPEED_HUMP.height * Math.cos((a * Math.PI) / 2) ** 2
    const b = Math.abs(s - dip) / (DIP.length / 2)
    if (b < 1) y -= DIP.depth * Math.cos((b * Math.PI) / 2) ** 2
    return { s, x: p.x, y, z: p.z, heading: p.heading, curvature: p.curvature, grade: 0, width: width[i], bank: bank[i] }
  })
  for (let i = 0; i < n; i++) {
    const a = points[(i + n - 2) % n], b = points[(i + 2) % n]
    points[i].grade = (b.y - a.y) / (4 * step)
  }

  const rs = m.rotonda + 30
  const r = points[Math.round(rs / step)]
  const access = ROUNDABOUT.outer + 38
  const half = 34
  // El aparcamiento queda a la izquierda según el sentido de la marcha.
  const lx = -Math.sin(r.heading), lz = -Math.cos(r.heading)
  return {
    points, length, step, zones: raw.map((p) => p.zone), marks, hump, dip,
    roundabout: { s: rs, x: r.x, y: r.y, z: r.z, heading: r.heading },
    parking: {
      x: r.x + lx * (access + 18), y: r.y, z: r.z + lz * (access + 18),
      heading: r.heading, length: half * 2, width: 36, access,
    },
  }
}

/** Media móvil en bucle cerrado. */
function smoothLoop(a: Float64Array, window: number): Float64Array {
  const n = a.length, half = window >> 1, out = new Float64Array(n)
  let sum = 0
  for (let i = -half; i <= half; i++) sum += a[(i + n) % n]
  for (let i = 0; i < n; i++) {
    out[i] = sum / (2 * half + 1)
    sum += a[(i + half + 1) % n] - a[(i - half + n) % n]
  }
  return out
}

export const pointAt = (t: Road, s: number): TrackPoint => {
  const n = t.points.length
  if (t.open) return t.points[clamp(Math.round(s / t.step), 0, n - 1)]
  return t.points[((Math.round(s / t.step) % n) + n) % n]
}

/** Punto a `right` metros a la derecha del eje (negativo = izquierda). */
export function offsetPoint(p: TrackPoint, right: number) {
  return {
    x: p.x + Math.sin(p.heading) * right,
    y: p.y + p.bank * right,
    z: p.z + Math.cos(p.heading) * right,
  }
}

/** Guiñada del coche para mirar hacia un rumbo de la pista. */
export const yawOf = (heading: number) => heading - Math.PI / 2

/** Separación a la derecha que sigue un coche: su carril, y el anillo en la rotonda. */
export function laneOffset(t: Road, p: TrackPoint): number {
  const lane = (p.line ?? p.width / 2) / 2
  if (!t.roundabout) return lane
  const d = p.s - t.roundabout.s
  const r = ROUNDABOUT.drive
  return Math.abs(d) < r ? Math.max(lane, Math.sqrt(r * r - d * d)) : lane
}

/** Busca rápido el punto del eje más cercano, con una rejilla. */
export class TrackIndex {
  private cells = new Map<number, number[]>()
  private static CELL = 20
  private static STRIDE = 8

  constructor(readonly track: Road) {
    track.points.forEach((p, i) => {
      if (i % TrackIndex.STRIDE) return
      const key = this.key(Math.floor(p.x / TrackIndex.CELL), Math.floor(p.z / TrackIndex.CELL))
      const cell = this.cells.get(key)
      if (cell) cell.push(i)
      else this.cells.set(key, [i])
    })
  }
  private key(cx: number, cz: number) { return (cx + 5000) * 10000 + cz + 5000 }

  /** Hasta `reach` metros; `null` si no hay pista cerca. */
  nearest(x: number, z: number, reach = 60): { point: TrackPoint; distance: number } | null {
    const C = TrackIndex.CELL
    const cx = Math.floor(x / C), cz = Math.floor(z / C)
    let best = -1, bd = reach * reach
    const rings = Math.ceil(reach / C)
    for (let r = 0; r <= rings; r++) {
      if (best >= 0 && (r - 1) * C > Math.sqrt(bd)) break
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue
        for (const k of this.cells.get(this.key(cx + i, cz + j)) ?? []) {
          const p = this.track.points[k]
          const d = (p.x - x) ** 2 + (p.z - z) ** 2
          if (d < bd) { bd = d; best = k }
        }
      }
    }
    if (best < 0) return null
    // Afina entre muestras.
    const pts = this.track.points, n = pts.length
    for (let k = best - TrackIndex.STRIDE; k <= best + TrackIndex.STRIDE; k++) {
      if (this.track.open && (k < 0 || k >= n)) continue
      const p = pts[(k + n) % n]
      const d = (p.x - x) ** 2 + (p.z - z) ** 2
      if (d < bd) { bd = d; best = (k + n) % n }
    }
    return { point: pts[best], distance: Math.sqrt(bd) }
  }
}

/** Distancia al borde de las zonas llanas (rotonda y aparcamiento); negativa dentro. */
export function flatAreaDistance(t: Track, x: number, z: number): number {
  const r = t.roundabout, pk = t.parking
  const ring = Math.hypot(x - r.x, z - r.z) - ROUNDABOUT.outer
  const dx = x - pk.x, dz = z - pk.z
  const along = dx * Math.cos(pk.heading) - dz * Math.sin(pk.heading)
  const across = dx * Math.sin(pk.heading) + dz * Math.cos(pk.heading)
  const box = (a: number, b: number, ha: number, hb: number) => {
    const qa = Math.abs(a) - ha, qb = Math.abs(b) - hb
    return Math.hypot(Math.max(qa, 0), Math.max(qb, 0)) + Math.min(Math.max(qa, qb), 0)
  }
  const lot = box(along, across, pk.length / 2, pk.width / 2)
  const mid = pk.access / 2 + 18
  const road = box(along, across - mid, 3.5, pk.access / 2)
  return Math.min(ring, lot, road)
}

/** Altura del terreno natural, sin carretera. */
function wildHeight(x: number, z: number): number {
  const hills = noise2(x / 210, z / 210) * 9 + noise2(x / 75 + 9, z / 75) * 2.5 + noise2(x / 22, z / 22 + 4) * 0.5
  // El terreno sube hacia el norte, como la ladera de un valle.
  const slope = smoothstep(-120, -900, z) * 46
  const south = smoothstep(120, 420, z) * 38
  return hills * 0.6 + slope + south - 1.5
}

/** Terreno ya adaptado a la carretera. */
export function terrainHeight(index: TrackIndex, x: number, z: number): number {
  const t = index.track as Track
  const wild = wildHeight(x, z)
  const near = index.nearest(x, z, 70)
  let h = wild
  if (near) {
    const edge = near.distance - near.point.width / 2 - 3.5
    h = lerp(near.point.y - 0.45, wild, smoothstep(0, 52, edge))
  }
  const flat = flatAreaDistance(t, x, z)
  if (flat < 45) h = lerp(t.roundabout.y - 0.35, h, smoothstep(3, 45, flat))
  return h
}
