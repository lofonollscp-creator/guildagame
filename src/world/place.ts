import RAPIER from '@dimforge/rapier3d-compat'
import type { Surface } from '../vehicle/tyre'
import { clamp, lerp, noise2 } from '../core/math'
import { MeshBuilder, roadShade, type House, type MeshData, type Spot, type Tree } from './geometry'
import { offsetPoint, pointAt, TrackIndex, type Road, type TrackPoint } from './track'

/** Lugar real generado por `tools/`. Sin gráficos: las pruebas usan los mismos archivos que el juego. */

interface RoadFile {
  paso: number
  x: number[]; y: number[]; z: number[]; rumbo: number[]; curvatura: number[]; pendiente: number[]; peralte: number[]
  ancho: number[]; linea: number[]
  marcas: { s: [number, number]; lado: number; trazo: number; hueco: number }[]
  barreras: { s: [number, number]; lado: number }[]
  firme: { desde: number; tono: number; pais: 'fr' | 'es' }[]
  puente: [number, number]
  frontera: number
  cierres: [number, number]
  tableros: { tipo: 'principal' | 'camino'; filas: number[][]; canto: number }[]
}
/** Señales: `s` y `d` (a la derecha del eje hacia Aran) dicen dónde; cada placa es [ancho, alto, altura, recuadro]. */
interface SignFile {
  lamina: [number, number]
  recuadros: [number, number, number, number][][]
  senales: { tipo: string; s: number; d: number; mira: 'aran' | 'francia' | 'acceso' | 'ambos'; altura: number; placas: [number, number, number, number][] }[]
  radares: { s: number; d: number }[]
}
export interface Sign { x: number; y: number; z: number; yaw: number; both: boolean; height: number; plates: [number, number, number, number][] }
interface BuildingFile { edificios: { x: number; y: number; z: number; rumbo: number; frente: number; fondo: number; alero: number; tejado: number }[] }

export interface Terrain {
  positions: Float32Array
  indices: Uint32Array
  /** Grava bajo cada vértice, de 0 a 255. */
  gravel: Uint8Array
  chunks: { first: number; count: number; far: boolean }[]
}
export interface PlaceTree extends Tree { rgb: [number, number, number] }
/** Caja alargada: barreras, pretiles y vallas de obra. */
export interface Bar { x: number; y: number; z: number; heading: number; grade: number; length: number; side: number }

export interface Place {
  road: Road
  index: TrackIndex
  file: RoadFile
  terrain: Terrain
  asphalt: MeshData
  concrete: MeshData
  markings: MeshData
  houses: House[]
  trees: PlaceTree[]
  rails: Bar[]
  parapets: Bar[]
  closures: Spot[]
  signs: Sign[]
  signFile: SignFile
  radars: Spot[]
  border: number
}

const FILES = ['vias.json', 'edificios.json', 'senales.json', 'terreno.bin', 'arboles.bin'] as const

async function gunzip(b: ArrayBuffer): Promise<ArrayBuffer> {
  return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}

export async function loadPlace(read: (name: string) => Promise<ArrayBuffer>): Promise<Place> {
  const [roads, buildings, signs, terrain, trees] = await Promise.all(FILES.map(read))
  const json = (b: ArrayBuffer) => JSON.parse(new TextDecoder().decode(b)) as unknown
  return buildPlace(json(roads) as RoadFile, json(buildings) as BuildingFile, json(signs) as SignFile, readTerrain(await gunzip(terrain)), readTrees(await gunzip(trees)))
}

function readTerrain(b: ArrayBuffer): Terrain {
  const head = new Uint32Array(b, 0, 4)
  if (head[0] !== 0x52455447) throw new Error('terreno.bin no es válido')
  const [, nv, nt, nc] = head
  const raw = new Uint32Array(b, 16, nc * 3)
  let o = 16 + nc * 12
  const positions = new Float32Array(b, o, nv * 3)
  const indices = new Uint32Array(b, (o += nv * 12), nt * 3)
  return {
    positions, indices, gravel: new Uint8Array(b, o + nt * 12, nv),
    chunks: Array.from({ length: nc }, (_, i) => ({ first: raw[i * 3], count: raw[i * 3 + 1], far: raw[i * 3 + 2] === 1 })),
  }
}

function readTrees(b: ArrayBuffer): PlaceTree[] {
  const v = new DataView(b)
  if (v.getUint32(0, true) !== 0x42524147) throw new Error('arboles.bin no es válido')
  return Array.from({ length: v.getUint32(4, true) }, (_, i) => {
    const o = 8 + i * 12
    return {
      x: v.getInt16(o, true) / 10, y: v.getInt16(o + 2, true) / 10 - 0.25, z: v.getInt16(o + 4, true) / 10,
      height: v.getUint8(o + 6) / 5, kind: v.getUint8(o + 7), turn: (i * 2.39996) % Math.PI, solid: false,
      rgb: [v.getUint8(o + 8), v.getUint8(o + 9), v.getUint8(o + 10)],
    }
  })
}

/** Altura del vértice del terreno más cercano: basta para plantar un poste. */
function groundAt(t: Terrain, x: number, z: number, fallback: number): number {
  let best = 9, y = fallback
  for (let i = 0; i < t.positions.length; i += 3) {
    const d = Math.hypot(t.positions[i] - x, t.positions[i + 2] - z)
    if (d < best) { best = d; y = t.positions[i + 1] }
  }
  return y
}

const COLS = 15
const PARAPET = { height: 0.85, width: 0.25 }

function buildPlace(f: RoadFile, b: BuildingFile, g: SignFile, terrain: Terrain, trees: PlaceTree[]): Place {
  const points: TrackPoint[] = f.x.map((x, i) => ({
    s: i * f.paso, x, y: f.y[i], z: f.z[i], heading: f.rumbo[i], curvature: f.curvatura[i], grade: f.pendiente[i],
    width: f.ancho[i], bank: f.peralte[i], line: f.linea[i],
  }))
  const road: Road = { points, step: f.paso, length: (points.length - 1) * f.paso, open: true }
  const index = new TrackIndex(road)
  const tone = (s: number) => f.firme.reduce((t, q) => (s >= q.desde ? q : t), [...f.firme].sort((a, c) => a.desde - c.desde)[0]).tono

  const asphalt = new MeshBuilder('calzada', 'asphalt')
  for (const p of points) for (let c = 0; c < COLS; c++) {
    const right = lerp(-p.width / 2, p.width / 2, c / (COLS - 1)), o = offsetPoint(p, right)
    asphalt.vertex(o.x, o.y, o.z, right / 4, p.s / 4, clamp(roadShade(p, right) * tone(p.s), 0, 1.3))
  }
  asphalt.grid(0, points.length, COLS)

  // Tableros: cara superior desde el borde de la calzada, frente vertical y cara inferior.
  const concrete = new MeshBuilder('hormigon', 'asphalt')
  const parapets: Bar[] = []
  const quad = (v: [number, number, number][], uv: [number, number][], shade: number) => {
    const k = v.map((q, i) => concrete.vertex(...q, ...uv[i], shade))
    concrete.tri(k[0], k[1], k[2]); concrete.tri(k[0], k[2], k[3])
  }
  const bar = (a: [number, number, number], c: [number, number, number], side: number): Bar => {
    const d = Math.hypot(c[0] - a[0], c[2] - a[2])
    return {
      x: (a[0] + c[0]) / 2, y: (a[1] + c[1]) / 2, z: (a[2] + c[2]) / 2,
      heading: Math.atan2(-(c[2] - a[2]), c[0] - a[0]), grade: (c[1] - a[1]) / d, length: d + 0.04, side,
    }
  }
  for (const t of f.tableros) {
    const rows = t.filas.map((r) => {
      if (t.tipo === 'camino') {
        const [lx, lz, rx, rz, y] = r
        return { L: [lx, y, lz], R: [rx, y, rz], l: [lx, y, lz], r: [rx, y, rz] } as const
      }
      const p = points[r[0]], at = (right: number) => { const o = offsetPoint(p, right); return [o.x, o.y, o.z] as const }
      return { L: at(r[1]), R: at(r[2]), l: at(-p.width / 2), r: at(p.width / 2) }
    }) as { L: [number, number, number]; R: [number, number, number]; l: [number, number, number]; r: [number, number, number] }[]
    const low = (q: [number, number, number]): [number, number, number] => [q[0], q[1] - t.canto, q[2]]
    for (let i = 0; i + 1 < rows.length; i++) {
      const a = rows[i], c = rows[i + 1]
      const ds = Math.hypot(c.L[0] - a.L[0], c.L[2] - a.L[2]), v0 = (i * ds) / 2, v1 = v0 + ds / 2
      const top = (p: [number, number, number], q: [number, number, number], r: [number, number, number], s: [number, number, number]) => {
        const w = Math.hypot(q[0] - p[0], q[2] - p[2]) / 2
        quad([p, q, r, s], [[0, v0], [w, v0], [w, v1], [0, v1]], 1)
      }
      if (t.tipo === 'camino') top(a.L, a.R, c.R, c.L)
      else { top(a.L, a.l, c.l, c.L); top(a.r, a.R, c.R, c.r) }
      quad([low(a.L), a.L, c.L, low(c.L)], [[0, v0], [0.6, v0], [0.6, v1], [0, v1]], 0.8)
      quad([a.R, low(a.R), low(c.R), c.R], [[0, v0], [0.6, v0], [0.6, v1], [0, v1]], 0.8)
      quad([low(a.R), low(a.L), low(c.L), low(c.R)], [[0, v0], [4, v0], [4, v1], [0, v1]], 0.5)
      // Donde empieza o acaba una losa lateral no hay pretil atravesado.
      if (Math.hypot(c.L[0] - a.L[0], c.L[2] - a.L[2]) < 4.5) parapets.push(bar(a.L, c.L, -1))
      if (Math.hypot(c.R[0] - a.R[0], c.R[2] - a.R[2]) < 4.5) parapets.push(bar(a.R, c.R, 1))
    }
  }

  const rails: Bar[] = []
  for (const r of f.barreras) for (let s = r.s[0]; s < r.s[1] - 1; s += 4) {
    const e = Math.min(s + 4, r.s[1]), at = (q: number): [number, number, number] => {
      const p = pointAt(road, q), o = offsetPoint(p, r.lado * (p.width / 2 + 0.35))
      return [o.x, o.y, o.z]
    }
    rails.push(bar(at(s), at(e), r.lado))
  }

  const signs = g.senales.map((q): Sign => {
    const p = pointAt(road, q.s), o = offsetPoint(p, q.d)
    // La placa mira a quien llega: de frente al tráfico, o al acceso lateral en los STOP.
    const back = { aran: Math.PI, ambos: Math.PI, francia: 0, acceso: Math.sign(q.d) * -Math.PI / 2 }[q.mira]
    return { x: o.x, y: Math.abs(q.d) > 12 ? groundAt(terrain, o.x, o.z, o.y) : o.y, z: o.z, yaw: p.heading + Math.PI / 2 + back, both: q.mira === 'ambos', height: q.altura, plates: q.placas }
  })

  return {
    signs, signFile: g, radars: g.radares.map((q) => { const p = pointAt(road, q.s); return { ...offsetPoint(p, q.d), heading: p.heading } }),
    road, index, file: f, terrain, asphalt: asphalt.build(), concrete: concrete.build(), markings: buildMarkings(road, f),
    houses: b.edificios.map((h, i) => ({
      x: h.x, y: h.y - 0.5, z: h.z, heading: h.rumbo, front: h.frente, depth: h.fondo, height: h.alero + 0.5, roof: h.tejado, style: i % 4, plinth: 6,
    })),
    trees, rails, parapets,
    closures: f.cierres.map((s) => { const p = pointAt(road, s); return { x: p.x, y: p.y, z: p.z, heading: p.heading } }),
    border: f.frontera,
  }
}

function buildMarkings(road: Road, f: RoadFile): MeshData {
  const b = new MeshBuilder('marcas', 'asphalt')
  /** Interpola entre puntos del eje: los trazos no empiezan en metros enteros. */
  const at = (s: number, side: number, e: number) => {
    const u = clamp(s / road.step, 0, road.points.length - 1.001), i = Math.floor(u), k = u - i
    const P = [road.points[i], road.points[i + 1]].map((p) => offsetPoint(p, side * p.line! + e))
    return { x: lerp(P[0].x, P[1].x, k), y: lerp(P[0].y, P[1].y, k) + 0.006, z: lerp(P[0].z, P[1].z, k) }
  }
  const stripe = (s0: number, s1: number, side: number) => {
    const base = b.count, w = side ? 0.15 : 0.12, n = Math.max(1, Math.ceil(s1 - s0))
    for (let i = 0; i <= n; i++) for (const e of [-w / 2, w / 2]) {
      const s = lerp(s0, s1, i / n), o = at(s, side, e)
      b.vertex(o.x, o.y, o.z, e / 2, s / 2, 0.9 + noise2(s * 0.8, side * 3) * 0.1)
    }
    b.grid(base, n + 1, 2)
  }
  for (const m of f.marcas) {
    if (!m.trazo) stripe(m.s[0], m.s[1], m.lado)
    else for (let s = m.s[0]; s < m.s[1]; s += m.trazo + m.hueco) stripe(s, Math.min(s + m.trazo, m.s[1]), m.lado)
  }
  return b.build()
}

/** Posición de salida: justo después del cierre, en el carril que toca. */
export function startPose(p: Place, toFrance: boolean) {
  const s = toFrance ? p.file.cierres[1] - 25 : p.file.cierres[0] + 25
  return lanePose(pointAt(p.road, s), toFrance)
}

/** Carril derecho en un punto, en uno u otro sentido. */
export function lanePose(p: TrackPoint, reverse: boolean) {
  const lane = (p.line ?? p.width / 2) / 2
  const o = offsetPoint(p, reverse ? -lane : lane)
  return { ...o, yaw: p.heading - Math.PI / 2 + (reverse ? Math.PI : 0), pitch: Math.atan(p.grade) * (reverse ? -1 : 1) }
}

const turn = (a: number, grade = 0) => {
  const h = a / 2, g = Math.atan(grade) / 2
  return { x: Math.sin(h) * Math.sin(g), y: Math.sin(h) * Math.cos(g), z: Math.cos(h) * Math.sin(g), w: Math.cos(h) * Math.cos(g) }
}
/** Hasta dónde hay suelo que pisar, desde el eje. */
const REACH = 130
export const CLOSURE_HALF = 5

export function buildPlaceColliders(world: RAPIER.World, p: Place, surfaces: Map<number, Surface>): RAPIER.RigidBody[] {
  const mesh = (v: Float32Array, i: Uint32Array, surface: Surface) => {
    const c = world.createCollider(RAPIER.ColliderDesc.trimesh(v, i, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES).setFriction(0.6))
    surfaces.set(c.handle, surface)
  }
  mesh(p.asphalt.positions, p.asphalt.indices, 'asphalt')
  mesh(p.concrete.positions, p.concrete.indices, 'asphalt')

  const { positions: v, indices, gravel, chunks } = p.terrain
  const lists: Record<'gravel' | 'grass', number[]> = { gravel: [], grass: [] }
  for (const c of chunks) {
    if (c.far) continue
    for (let t = c.first; t < c.first + c.count; t++) {
      const [i, j, k] = [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]]
      const near = p.index.nearest((v[i * 3] + v[j * 3] + v[k * 3]) / 3, (v[i * 3 + 2] + v[j * 3 + 2] + v[k * 3 + 2]) / 3, REACH)
      if (!near) continue
      const verge = near.distance < near.point.width / 2 + 1
      lists[verge || gravel[i] + gravel[j] + gravel[k] > 330 ? 'gravel' : 'grass'].push(i, j, k)
    }
  }
  for (const s of ['gravel', 'grass'] as const) {
    // Solo los vértices usados.
    const map = new Map<number, number>(), pos: number[] = []
    const idx = lists[s].map((i) => {
      let n = map.get(i)
      if (n === undefined) { n = map.size; map.set(i, n); pos.push(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]) }
      return n
    })
    if (idx.length) mesh(new Float32Array(pos), new Uint32Array(idx), s)
  }

  const box = (b: Bar, h: number, w: number, lift: number, friction: number) => world.createCollider(
    RAPIER.ColliderDesc.cuboid(b.length / 2, h / 2, w / 2).setTranslation(b.x, b.y + lift, b.z).setRotation(turn(b.heading, b.grade)).setFriction(friction),
  )
  for (const r of p.rails) box(r, 0.8, 0.12, 0.42, 0.15)
  for (const r of p.parapets) box(r, PARAPET.height + 0.3, PARAPET.width, PARAPET.height / 2 - 0.15, 0.3)
  for (const h of p.houses) {
    const H = h.height + 1
    world.createCollider(RAPIER.ColliderDesc.cuboid(h.front / 2, H / 2, h.depth / 2).setTranslation(h.x, h.y + H / 2 - 1, h.z).setRotation(turn(h.heading)).setFriction(0.4))
  }
  for (const t of p.trees) {
    const near = p.index.nearest(t.x, t.z, 40)
    if (near) world.createCollider(RAPIER.ColliderDesc.cylinder(2, clamp(t.height * 0.012, 0.08, 0.3)).setTranslation(t.x, t.y + 2, t.z))
  }
  for (const g of p.signs) world.createCollider(RAPIER.ColliderDesc.cylinder(1.3, 0.04).setTranslation(g.x, g.y + 1.3, g.z))
  for (const g of p.radars) world.createCollider(RAPIER.ColliderDesc.cuboid(0.3, 0.9, 0.3).setTranslation(g.x, g.y + 0.9, g.z).setRotation(turn(g.heading)))
  for (const c of p.closures) {
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.3, 0.45, CLOSURE_HALF).setTranslation(c.x, c.y + 0.45, c.z).setRotation(turn(c.heading)).setFriction(0.5))
  }
  return []
}
export { PARAPET }
