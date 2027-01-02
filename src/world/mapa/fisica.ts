import RAPIER from '@dimforge/rapier3d-compat'
import type { Surface } from '../../vehicle/tyre'
import { BLOQUE, LADO, type Firme, type Pieza } from './pieza'

/** Obstáculo en coordenadas de la pieza: caja de medias medidas (`hx` a lo largo del rumbo) o cilindro (`hx` radio, `hy` media altura). */
export interface Choque { forma: 'caja' | 'cilindro'; x: number; y: number; z: number; hx: number; hy: number; hz: number; yaw: number; pitch: number }
/** Pared fija: malla de triángulos en coordenadas de la pieza. */
export interface Muro { pos: Float32Array; idx: Uint32Array }

const N = LADO / BLOQUE
const PONER = 110, QUITAR = 190
interface Bloque { x: number; z: number; pieza: Pieza; n: number; choques: Choque[]; muros: Muro[]; hechos: RAPIER.Collider[] | null }

/** Suelo y obstáculos alrededor del coche, en cuadros de 128 m. El resto del mapa no existe para la física. */
export class Fisica {
  private bloques = new Map<string, Bloque>()
  private ox = 0
  private oz = 0

  constructor(private world: RAPIER.World, private firmes: Map<number, Surface>) {}

  poner(p: Pieza, choques: Choque[], muros: Muro[]): void {
    const clave = (x: number, z: number) => Math.max(0, Math.min(N - 1, Math.floor(z / BLOQUE))) * N + Math.max(0, Math.min(N - 1, Math.floor(x / BLOQUE)))
    const lista = p.bloques.map((_, n): Bloque => ({ x: p.i * LADO + (n % N) * BLOQUE, z: p.j * LADO + Math.floor(n / N) * BLOQUE, pieza: p, n, choques: [], muros: [], hechos: null }))
    for (const c of choques) lista[clave(c.x, c.z)].choques.push(c)
    for (const m of muros) lista[clave(m.pos[0], m.pos[2])].muros.push(m)
    const a = p.arboles
    if (a) for (let k = 0; k < a.pos.length / 3; k++) {
      const h = a.datos[k * 4] / 5
      if (!a.datos[k * 4 + 3] || h < 3) continue
      lista[clave(a.pos[k * 3], a.pos[k * 3 + 2])].choques.push({ forma: 'cilindro', x: a.pos[k * 3], y: a.pos[k * 3 + 1] + 2, z: a.pos[k * 3 + 2], hx: Math.min(0.35, Math.max(0.08, h * 0.012)), hy: 2, hz: 0, yaw: 0, pitch: 0 })
    }
    lista.forEach((b) => this.bloques.set(`${p.i}_${p.j}_${b.n}`, b))
  }

  quitar(p: Pieza): void {
    for (let n = 0; n < N * N; n++) {
      const k = `${p.i}_${p.j}_${n}`, b = this.bloques.get(k)
      if (b) { this.deshacer(b); this.bloques.delete(k) }
    }
  }

  private deshacer(b: Bloque): void {
    for (const c of b.hechos ?? []) { this.firmes.delete(c.handle); this.world.removeCollider(c, false) }
    b.hechos = null
  }

  private hacer(b: Bloque): void {
    const { world, firmes } = this, px = b.pieza.i * LADO - this.ox, pz = b.pieza.j * LADO - this.oz
    const out: RAPIER.Collider[] = (b.hechos = [])
    const suelos = b.pieza.bloques[b.n]
    for (const f of Object.keys(suelos) as Firme[]) {
      const m = suelos[f]!
      if (!m.idx.length) continue
      const c = world.createCollider(RAPIER.ColliderDesc.trimesh(m.pos, m.idx, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES).setTranslation(px, 0, pz).setFriction(0.6))
      firmes.set(c.handle, f)
      out.push(c)
    }
    for (const m of b.muros) out.push(world.createCollider(RAPIER.ColliderDesc.trimesh(m.pos, m.idx).setTranslation(px, 0, pz).setFriction(0.4)))
    for (const q of b.choques) {
      const d = q.forma === 'caja' ? RAPIER.ColliderDesc.cuboid(q.hx, q.hy, q.hz) : RAPIER.ColliderDesc.cylinder(q.hy, q.hx)
      const h = q.yaw / 2, g = q.pitch / 2
      out.push(world.createCollider(d.setTranslation(q.x + px, q.y, q.z + pz).setFriction(0.3)
        .setRotation({ x: Math.sin(h) * Math.sin(g), y: Math.sin(h) * Math.cos(g), z: Math.cos(h) * Math.sin(g), w: Math.cos(h) * Math.cos(g) })))
    }
  }

  /** Pone y quita suelo según dónde está el coche (coordenadas del juego). `todo` lo hace de una vez. */
  seguir(x: number, z: number, todo = false): boolean {
    const X = x + this.ox, Z = z + this.oz
    let best: Bloque | null = null, near = PONER, hecho = false
    for (const b of this.bloques.values()) {
      const d = Math.hypot(Math.max(b.x - X, 0, X - b.x - BLOQUE), Math.max(b.z - Z, 0, Z - b.z - BLOQUE))
      if (b.hechos) { if (d > QUITAR) this.deshacer(b) }
      else if (todo && d < PONER) { this.hacer(b); hecho = true }
      else if (d < near) { near = d; best = b }
    }
    if (best) { this.hacer(best); hecho = true }
    return hecho
  }

  /** Mueve todo lo puesto al cambiar el origen. */
  mover(ox: number, oz: number): void {
    const dx = this.ox - ox, dz = this.oz - oz
    this.ox = ox
    this.oz = oz
    for (const b of this.bloques.values()) for (const c of b.hechos ?? []) {
      const t = c.translation()
      c.setTranslation({ x: t.x + dx, y: t.y, z: t.z + dz })
    }
  }

  vaciar(): void { for (const b of this.bloques.values()) this.deshacer(b) }
}
