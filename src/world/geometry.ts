import { clamp, lerp, makeRandom, noise2, smoothstep } from '../core/math'
import type { Surface } from '../vehicle/tyre'
import {
  buildTrack, flatAreaDistance, offsetPoint, pointAt, ROUNDABOUT, terrainHeight, TrackIndex,
  type Track, type TrackPoint,
} from './track'

/** Malla sin dependencias gráficas: la misma sirve para chocar y para dibujar. */
export interface MeshData {
  name: string
  surface: Surface
  positions: Float32Array
  uvs: Float32Array
  colors: Float32Array
  indices: Uint32Array
}
/** `plinth`: cuánto baja el zócalo, para laderas. */
export interface House { x: number; y: number; z: number; heading: number; front: number; depth: number; height: number; roof: number; style: number; plinth?: number }
export interface Rail { x: number; y: number; z: number; heading: number; grade: number; length: number }
export interface Tree { x: number; y: number; z: number; height: number; kind: number; turn: number; solid: boolean }
export interface Spot { x: number; y: number; z: number; heading: number }
export interface Board extends Spot { metres: number }

export interface WorldData {
  track: Track
  index: TrackIndex
  ground: MeshData[]
  markings: MeshData
  houses: House[]
  rails: Rail[]
  trees: Tree[]
  cones: Spot[]
  posts: Spot[]
  boards: Board[]
  start: Spot
}

export class MeshBuilder {
  private p: number[] = []
  private u: number[] = []
  private c: number[] = []
  private i: number[] = []
  constructor(private name: string, private surface: Surface) {}
  get count() { return this.p.length / 3 }
  vertex(x: number, y: number, z: number, u: number, v: number, shade = 1, tint?: [number, number, number]) {
    this.p.push(x, y, z)
    this.u.push(u, v)
    if (tint) this.c.push(...tint)
    else this.c.push(shade, shade, shade)
    return this.count - 1
  }
  tri(a: number, b: number, c: number) { this.i.push(a, b, c) }
  /** Rejilla de filas de `cols` vértices añadidas desde `base`. */
  grid(base: number, rows: number, cols: number, flip = false) {
    for (let r = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++) {
      const a = base + r * cols + c, b = a + 1, d = a + cols, e = d + 1
      if (flip) { this.tri(a, d, b); this.tri(b, d, e) } else { this.tri(a, b, d); this.tri(b, e, d) }
    }
  }
  build(): MeshData {
    return {
      name: this.name, surface: this.surface,
      positions: new Float32Array(this.p), uvs: new Float32Array(this.u),
      colors: new Float32Array(this.c), indices: new Uint32Array(this.i),
    }
  }
}

/** Índices del eje para las mallas: más juntos en badenes y curvas. */
function rowIndices(t: Track, from = 0, to = t.length): number[] {
  const rows: number[] = []
  const n = t.points.length
  let i = Math.round(from / t.step)
  const end = Math.round(to / t.step)
  while (i < end) {
    rows.push(i)
    const p = t.points[((i % n) + n) % n]
    const near = (s: number, d: number) => Math.abs(p.s - s) < d
    i += near(t.hump, 4) || near(t.dip, 9) ? 1 : Math.abs(p.curvature) > 0.008 ? 4 : 8
  }
  rows.push(end)
  return rows
}

const at = (t: Track, i: number) => t.points[((i % t.points.length) + t.points.length) % t.points.length]

/** Cinta a lo largo del eje. `profile` da, para cada punto, desplazamiento lateral, altura y tono. */
function ribbon(
  b: MeshBuilder, t: Track, rows: number[], cols: number, uvScale: number,
  profile: (p: TrackPoint, c: number) => { right: number; dy: number; shade: number },
) {
  const base = b.count
  for (const i of rows) {
    const p = at(t, i), s = i * t.step
    for (let c = 0; c < cols; c++) {
      const { right, dy, shade } = profile(p, c)
      const o = offsetPoint(p, right)
      b.vertex(o.x, o.y + dy, o.z, right / uvScale, s / uvScale, shade)
    }
  }
  b.grid(base, rows.length, cols)
}

const ROAD_COLS = 15
export const SHOULDER = 1
export const SIDEWALK = { width: 1.3, height: 0.12 }

export function roadShade(p: TrackPoint, right: number): number {
  // Rodadas más oscuras y pulidas, centro del carril con goteo, y parches grandes.
  const lane = Math.abs(Math.abs(right) - p.width / 4)
  const rut = Math.exp(-(((lane - 0.78) / 0.28) ** 2)) * 0.1
  const drip = Math.exp(-((lane / 0.25) ** 2)) * 0.06
  const big = noise2(p.s / 23, right / 4 + 7) * 0.05 + noise2(p.s / 6, right / 1.5) * 0.035
  return clamp(0.93 - rut - drip + big, 0.6, 1.05)
}

function buildGround(t: Track, index: TrackIndex): MeshData[] {
  const gap = ROUNDABOUT.outer - 0.5
  const from = t.roundabout.s + gap, to = t.roundabout.s - gap + t.length
  const rows = rowIndices(t, from, to)

  const road = new MeshBuilder('calzada', 'asphalt')
  ribbon(road, t, rows, ROAD_COLS, 4, (p, c) => {
    const right = lerp(-p.width / 2, p.width / 2, c / (ROAD_COLS - 1))
    return { right, dy: 0, shade: roadShade(p, right) }
  })

  const shoulder = new MeshBuilder('arcen', 'gravel')
  const verge = new MeshBuilder('cuneta', 'grass')
  for (const side of [-1, 1]) {
    ribbon(shoulder, t, rows, 3, 2.5, (p, c) => {
      const k = side < 0 ? 2 - c : c
      const wob = noise2(p.s / 3, side * 9) * 0.12
      return { right: side * (p.width / 2 + (k / 2) * (SHOULDER + wob)), dy: [0, -0.03, -0.07][k], shade: [0.75, 1, 0.9][k] }
    })
    ribbon(verge, t, rows, 4, 5, (p, c) => {
      const k = side < 0 ? 3 - c : c
      return { right: side * (p.width / 2 + [0.85, 1.6, 3.2, 7][k]), dy: [-0.055, -0.12, -0.3, -1.3][k], shade: [0.82, 0.95, 0.9, 0.95][k] }
    })
  }

  // Rotonda: anillo de calzada, arcén y cuneta alrededor.
  const r = t.roundabout
  const SIDES = 96
  const ring = (b: MeshBuilder, radii: number[], dys: number[], uv: number, shade: (k: number, a: number) => number) => {
    const base = b.count
    for (let i = 0; i <= SIDES; i++) {
      const a = (i / SIDES) * Math.PI * 2
      radii.forEach((rad, k) => {
        const x = Math.cos(a) * rad, z = Math.sin(a) * rad
        b.vertex(r.x + x, r.y + dys[k], r.z + z, x / uv, z / uv, shade(k, a))
      })
    }
    b.grid(base, SIDES + 1, radii.length, true)
  }
  const radii = Array.from({ length: 9 }, (_, k) => lerp(ROUNDABOUT.island - 0.2, ROUNDABOUT.outer, k / 8))
  ring(road, radii, radii.map(() => 0.008), 4, (k, a) => clamp(0.9 - (k > 2 && k < 6 ? 0.07 : 0) + noise2(a * 8, k) * 0.04, 0, 1))

  const pk = t.parking
  const lot = (b: MeshBuilder, along: [number, number], across: [number, number], dy: number, uv: number, n: number) => {
    const base = b.count
    const ca = Math.cos(pk.heading), sa = Math.sin(pk.heading)
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) {
      const u = lerp(along[0], along[1], i / n), v = lerp(across[0], across[1], j / n)
      b.vertex(pk.x + ca * u + sa * v, pk.y + dy, pk.z - sa * u + ca * v, v / uv, u / uv, 0.96 + noise2(u / 5, v / 5) * 0.06)
    }
    b.grid(base, n + 1, n + 1)
  }
  lot(road, [-pk.length / 2, pk.length / 2], [-pk.width / 2, pk.width / 2], 0, 4, 20)
  lot(road, [-3.5, 3.5], [pk.width / 2 - 0.01, pk.width / 2 + pk.access - ROUNDABOUT.outer + 0.45], 0.002, 4, 12)
  lot(verge, [-pk.length / 2 - 7, pk.length / 2 + 7], [-pk.width / 2 - 7, pk.width / 2 + 7], -0.06, 5, 8)
  lot(verge, [-7, 7], [pk.width / 2 + 6.9, pk.width / 2 + pk.access], -0.06, 5, 8)
  ring(verge, [ROUNDABOUT.outer - 0.3, ROUNDABOUT.outer + 1, ROUNDABOUT.outer + 6], [-0.04, -0.07, -0.8], 5, () => 0.92)

  // Aceras del pueblo.
  const walk = new MeshBuilder('acera', 'paving')
  const wr = rowIndices(t, t.marks.entrada + 10, t.marks.finPueblo + 12)
  for (const side of [-1, 1]) {
    ribbon(walk, t, wr, 4, 2, (p, c) => {
      const k = side < 0 ? 3 - c : c
      return {
        right: side * (p.width / 2 + [0, 0.04, SIDEWALK.width, SIDEWALK.width + 0.5][k]),
        dy: [-0.02, SIDEWALK.height, SIDEWALK.height, -0.3][k], shade: [0.7, 1, 0.95, 0.8][k],
      }
    })
  }

  // Terreno.
  const terrain = new MeshBuilder('terreno', 'grass')
  const X0 = -260, X1 = 2000, Z0 = -760, Z1 = 260, CELL = 6
  const nx = Math.round((X1 - X0) / CELL), nz = Math.round((Z1 - Z0) / CELL)
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
    const x = X0 + i * CELL, z = Z0 + j * CELL
    const k = noise2(x / 60, z / 60) * 0.5 + noise2(x / 14, z / 14) * 0.3
    terrain.vertex(x, terrainHeight(index, x, z), z, x / 5, z / 5, 1, [0.9 + k * 0.16, 0.94 + k * 0.08, 0.86 + k * 0.1])
  }
  terrain.grid(0, nz + 1, nx + 1, true)

  return [road.build(), shoulder.build(), verge.build(), walk.build(), terrain.build()]
}

function buildMarkings(t: Track): MeshData {
  const b = new MeshBuilder('marcas', 'asphalt')
  const LIFT = 0.006
  const stripe = (s0: number, s1: number, right: (p: TrackPoint) => number, w: number) => {
    const base = b.count
    const n = Math.max(1, Math.ceil((s1 - s0) / 1.5))
    for (let i = 0; i <= n; i++) {
      const s = lerp(s0, s1, i / n), p = pointAt(t, s), c = right(p)
      for (const e of [-w / 2, w / 2]) {
        const o = offsetPoint(p, c + e)
        b.vertex(o.x, o.y + LIFT, o.z, (c + e) / 2, s / 2, 0.9 + noise2(s * 0.8, c) * 0.1)
      }
    }
    b.grid(base, n + 1, 2)
  }
  const rs = t.roundabout.s, R = ROUNDABOUT.outer
  const start = rs + R + 1, end = rs - R - 1 + t.length
  const inVillage = (s: number) => s > t.marks.entrada + 8 && s < t.marks.finPueblo + 14
  for (let s = start; s < end; s += 12) {
    const q = s % t.length
    if (inVillage(q)) continue
    const e = Math.min(s + 12, end)
    for (const side of [-1, 1]) stripe(s, e, (p) => side * (p.width / 2 - 0.22), 0.12)
    const solid = t.zones[Math.round(q / t.step) % t.zones.length] === 'montana' || Math.abs(q - rs) < 60
    if (solid) stripe(s, e, () => 0, 0.1)
    else stripe(s, Math.min(s + 3.5, end), () => 0, 0.1)
  }
  // Marcas de distancia en la recta: una línea corta en cada borde cada 100 m.
  for (let m = 0; m <= 1500; m += 100) {
    const s = BOARD_START + m
    const across = (r0: number, r1: number) => {
      const base = b.count
      for (const ds of [-0.1, 0.1]) for (const r of [r0, r1]) {
        const o = offsetPoint(pointAt(t, s), r)
        b.vertex(o.x + ds, o.y + LIFT, o.z, r / 2, ds, 1)
      }
      b.grid(base, 2, 2)
    }
    across(-3.28, -2); across(2, 3.28)
  }
  // Ceda el paso a la entrada de la rotonda, por los dos sentidos.
  const dashes = (s: number, side: 1 | -1) => {
    for (let k = 0; k < 4; k++) {
      const r0 = side * (0.25 + k * 0.8), base = b.count
      for (const ds of [-0.2, 0.2]) for (const r of [r0, r0 + side * 0.5]) {
        const o = offsetPoint(pointAt(t, s + ds), r)
        b.vertex(o.x, o.y + LIFT + 0.003, o.z, r / 2, ds, 1)
      }
      b.grid(base, 2, 2, side < 0)
    }
  }
  dashes(rs - R - 0.6, 1)
  dashes(rs + R + 0.6, -1)

  // Plazas de aparcamiento: dos filas de 2,5 x 5 m.
  const pk = t.parking, ca = Math.cos(pk.heading), sa = Math.sin(pk.heading)
  const rect = (u0: number, u1: number, v0: number, v1: number) => {
    const base = b.count
    for (const u of [u0, u1]) for (const v of [v0, v1]) {
      b.vertex(pk.x + ca * u + sa * v, pk.y + LIFT, pk.z - sa * u + ca * v, v / 2, u / 2, 0.96)
    }
    b.grid(base, 2, 2)
  }
  for (let k = 0; k <= 16; k++) {
    const u = -20 + k * 2.5
    rect(u - 0.05, u + 0.05, -17.5, -12.5)
  }
  rect(-20, 20, -17.55, -17.45)
  return b.build()
}

/** Separación entre el inicio de la pista y la marca de 0 m. */
export const BOARD_START = 50

function buildHouses(t: Track): House[] {
  const rnd = makeRandom(31)
  const houses: House[] = []
  for (const side of [-1, 1]) {
    let s = t.marks.entrada + 14
    while (s < t.marks.finPueblo + 6) {
      const front = 7 + rnd() * 5
      const p = pointAt(t, s + front / 2)
      const depth = 8 + rnd() * 2.5
      const o = offsetPoint(p, side * (p.width / 2 + SIDEWALK.width + 0.15 + depth / 2 + Math.abs(p.curvature) * 12))
      houses.push({
        x: o.x, y: p.y - 0.5, z: o.z, heading: p.heading + (side > 0 ? Math.PI : 0),
        front, depth, height: 5.6 + Math.floor(rnd() * 2) * 2.7 + 0.5, roof: 2.4 + rnd() * 1.2, style: Math.floor(rnd() * 4),
      })
      s += front + (rnd() < 0.2 ? 3.2 : 0.06)
    }
  }
  return houses
}

function buildRails(t: Track): Rail[] {
  const rails: Rail[] = []
  const L = 4
  for (let s = t.marks.montana; s < t.marks.subida; s += L) {
    const p = pointAt(t, s + L / 2)
    // Exterior de las curvas: a la derecha si gira a la izquierda, y al revés.
    const a = pointAt(t, s - 12).curvature, c = pointAt(t, s + 12).curvature
    const k = [p.curvature, a, c].sort((x, y) => Math.abs(y) - Math.abs(x))[0]
    if (Math.abs(k) < 0.009) continue
    const o = offsetPoint(p, Math.sign(k) * (p.width / 2 + SHOULDER + 0.25))
    rails.push({ x: o.x, y: o.y, z: o.z, heading: p.heading, grade: p.grade, length: L * (1 + Math.abs(p.curvature) * 5) })
  }
  return rails
}

function buildTrees(t: Track, index: TrackIndex): Tree[] {
  const rnd = makeRandom(7)
  const trees: Tree[] = []
  for (let i = 0; i < 30000 && trees.length < 4200; i++) {
    const x = lerp(-250, 1990, rnd()), z = lerp(-750, 250, rnd())
    const forest = noise2(x / 120 + 3, z / 120) * 0.6 + smoothstep(-380, -560, z) * 0.55 + smoothstep(1500, 1700, x) * 0.5
    if (rnd() > forest + 0.1) continue
    const near = index.nearest(x, z, 40)
    const edge = near ? near.distance - near.point.width / 2 : 40
    if (edge < 6.5 || flatAreaDistance(t, x, z) < 9) continue
    if (near && near.point.s > t.marks.entrada - 5 && near.point.s < t.marks.finPueblo + 30 && edge < 22) continue
    const high = z < -520 || x > 1700
    trees.push({
      x, z, y: terrainHeight(index, x, z) - 0.25, height: 7 + rnd() * 9, kind: rnd() < (high ? 0.75 : 0.3) ? 0 : 1,
      turn: rnd() * Math.PI, solid: edge < 30,
    })
  }
  return trees
}

export function buildWorldData(): WorldData {
  const track = buildTrack()
  const index = new TrackIndex(track)
  const pk = track.parking
  const ca = Math.cos(pk.heading), sa = Math.sin(pk.heading)
  const inLot = (u: number, v: number, heading = pk.heading): Spot =>
    ({ x: pk.x + ca * u + sa * v, y: pk.y, z: pk.z - sa * u + ca * v, heading })

  // Conos: un hueco para aparcar en línea, un eslalon y una plaza acotada.
  const cones: Spot[] = []
  for (let k = 0; k < 6; k++) cones.push(inLot(-28 + k * 9, 9))
  for (const u of [22.5, 28.5]) for (const v of [-16, -13.8]) cones.push(inLot(u, v))
  cones.push(inLot(-7.5, -12), inLot(-5, -12), inLot(-7.5, -17), inLot(-5, -17))

  const posts: Spot[] = []
  for (let s = 0; s < track.length; s += 50) {
    const p = pointAt(track, s)
    if (Math.abs(s - track.roundabout.s) < 30 || (s > track.marks.entrada && s < track.marks.finPueblo + 20)) continue
    for (const side of [-1, 1]) posts.push({ ...offsetPoint(p, side * (p.width / 2 + SHOULDER + 0.5)), heading: p.heading })
  }
  const boards: Board[] = []
  for (let m = 0; m <= 1500; m += 100) {
    const p = pointAt(track, BOARD_START + m)
    boards.push({ ...offsetPoint(p, p.width / 2 + 1.9), heading: p.heading, metres: m })
  }
  const sp = pointAt(track, 20)
  return {
    track, index, ground: buildGround(track, index), markings: buildMarkings(track),
    houses: buildHouses(track), rails: buildRails(track), trees: buildTrees(track, index),
    cones, posts, boards,
    start: { ...offsetPoint(sp, sp.width / 4), heading: sp.heading },
  }
}
