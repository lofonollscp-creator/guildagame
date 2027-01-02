import type RAPIER from '@dimforge/rapier3d-compat'
import * as THREE from 'three'
import type { Surface } from '../../vehicle/tyre'
import type { Pose } from '../../vehicle/vehicle'
import { Bosque } from './arboles'
import type { Pedido } from './carga.worker'
import { Fisica, type Choque, type Muro } from './fisica'
import type { Tables } from './format'
import { Materiales } from './materiales'
import { LADO, type Eje, type Malla, type Pieza } from './pieza'

/** Índice de lo que hay en `public/mundo/mapa/`, de `tools/mapa/juntar.py`. */
export interface Indice { version: string; piezas: number[]; lejos: number[]; nombres: string[] }

/** Cada familia de objetos (edificios, señales, mobiliario) dibuja lo suyo de una pieza. */
export interface Modulo {
  construir(t: Tables): THREE.Object3D | null
  liberar(o: THREE.Object3D): void
  /** `x`, `z` del coche en coordenadas de la pieza. */
  actualizar?(o: THREE.Object3D, x: number, z: number): void
  solidos?(t: Tables): { choques: Choque[]; muros: Muro[] }
}

const GRANDE = 2048
/** Distancias a la pieza: se pide, se quita. Y lo mismo para los trozos lejanos. */
const PEDIR = 1000, QUITAR = 1450, PEDIR_LEJOS = 5200, QUITAR_LEJOS = 7000
/** El origen de los gráficos y la física sigue al coche, para no perder milímetros lejos del centro. */
const DERIVA = 1100

interface Cargada { clave: string; i: number; j: number; lejos: boolean; grupo: THREE.Group; pieza?: Pieza; partes: [Modulo, THREE.Object3D][]; tirar: { dispose(): void }[]; pasos: (() => void)[]; lista: boolean }
export interface Cerca { eje: Eje; x: number; y: number; z: number; rumbo: number; pendiente: number; medio: number; d: number }

const clave = (i: number, j: number, lejos = false) => `${lejos ? 'L' : ''}${i}_${j}`
const hueco = (i: number, j: number, lado: number, x: number, z: number) =>
  Math.hypot(Math.max(i * lado - x, 0, x - (i + 1) * lado), Math.max(j * lado - z, 0, z - (j + 1) * lado))

export class Mapa {
  readonly raiz = new THREE.Group()
  readonly origen = { x: 0, z: 0 }
  readonly cargadas = new Map<string, Cargada>()
  private hay = new Set<string>()
  private pedidas = new Set<string>()
  private mats: Materiales
  private bosque = new Bosque()
  private fisica!: Fisica
  private hilos: Worker[]
  private espera = new Map<number, (r: { out: never; images: ImageBitmap[]; error?: string }) => void>()
  private turno = 0
  private volando = 0
  private cierre: THREE.BufferGeometry
  private cierreMat = [0xb9382a, 0xe6e4dd].map((color) => new THREE.MeshStandardMaterial({ color, roughness: 0.7 }))
  private aqui = new THREE.Vector3()
  fallos = 0

  private constructor(private base: string, readonly indice: Indice, private modulos: Modulo[]) {
    const is = indice.piezas.filter((_, k) => k % 2 === 0), js = indice.piezas.filter((_, k) => k % 2)
    const li = indice.lejos.filter((_, k) => k % 2 === 0), lj = indice.lejos.filter((_, k) => k % 2)
    is.forEach((i, k) => this.hay.add(clave(i, js[k])))
    li.forEach((i, k) => this.hay.add(clave(i, lj[k], true)))
    const w = Math.min(...li) * 4, n = Math.min(...lj) * 4
    this.mats = new Materiales(w, n, (Math.max(...li) + 1) * 4 - w, (Math.max(...lj) + 1) * 4 - n)
    this.hilos = Array.from({ length: Math.min(3, Math.max(1, (navigator.hardwareConcurrency ?? 4) - 2)) }, () => {
      const h = new Worker(new URL('./carga.worker.ts', import.meta.url), { type: 'module' })
      h.onmessage = (e) => { this.espera.get(e.data.n)?.(e.data); this.espera.delete(e.data.n) }
      return h
    })
    const jersey = new THREE.Shape([[-0.3, 0], [0.3, 0], [0.3, 0.08], [0.14, 0.32], [0.09, 0.9], [-0.09, 0.9], [-0.14, 0.32], [-0.3, 0.08]].map(([x, y]) => new THREE.Vector2(x, y)))
    this.cierre = new THREE.ExtrudeGeometry(jersey, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5)
    this.raiz.add(this.bosque.volumen)
  }

  static async abrir(base: string, modulos: Modulo[]): Promise<Mapa> {
    const r = await fetch(`${base}mapa.json`, { cache: 'no-cache' })
    if (!r.ok) throw new Error(`mapa.json: ${r.status}`)
    const m = new Mapa(base, await r.json() as Indice, modulos)
    await m.fondo()
    return m
  }

  get tiempo() { return this.mats.tiempo }

  fisicaEn(w: RAPIER.World, firmes: Map<number, Surface>): void {
    this.fisica = new Fisica(w, firmes)
    this.fisica.mover(this.origen.x, this.origen.z)
    for (const c of this.cargadas.values()) if (c.pieza) this.pisar(c.pieza)
    this.fisica.seguir(this.aqui.x, this.aqui.z, true)
  }

  private pedir(tipo: Pedido['tipo'], ruta: string, i = 0, j = 0): Promise<{ out: never; images: ImageBitmap[] }> {
    const n = ++this.turno
    return new Promise((ok, mal) => {
      this.espera.set(n, (r) => (r.error ? mal(new Error(r.error)) : ok(r)))
      this.hilos[n % this.hilos.length].postMessage({ n, url: `${new URL(this.base + ruta, location.href)}?${this.indice.version}`, tipo, i, j } satisfies Pedido)
    })
  }

  private foto(b: ImageBitmap, color: boolean): THREE.Texture {
    const t = new THREE.Texture(b)
    t.flipY = false
    t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace
    t.anisotropy = color ? 8 : 1
    t.onUpdate = () => { b.close(); t.onUpdate = null }
    t.needsUpdate = true
    return t
  }

  private async fondo(): Promise<void> {
    const { out, images } = await this.pedir('fondo', 'lejos.bin')
    const o = out as { pos: Float32Array; nor: Int8Array; idx: Uint32Array; caja: Int32Array }
    const foto = this.foto(images[0], true), n = o.pos.length
    const mesh = new THREE.Mesh(geometria(o), this.mats.lejano(foto, o.pos[n - 3], o.pos[n - 1], 0))
    mesh.userData.caja = [o.caja[0], o.caja[1]]
    mesh.name = 'fondo'
    mesh.renderOrder = 1
    this.raiz.add(mesh)
  }

  private async cargar(i: number, j: number, lejos: boolean): Promise<void> {
    const k = clave(i, j, lejos)
    this.pedidas.add(k)
    this.volando++
    try {
      const { out, images } = await this.pedir(lejos ? 'lejos' : 'pieza', `${lejos ? 'l' : 'p'}/${i}_${j}.bin`, i, j)
      const grupo = new THREE.Group()
      const c: Cargada = { clave: k, i, j, lejos, grupo, partes: [], tirar: [], pasos: [], lista: false }
      this.colocar(c)
      this.cargadas.set(k, c)
      if (lejos) this.montarLejos(c, out, images[0])
      else this.montar(c, out as Pieza, images)
    } catch (e) {
      this.fallos++
      console.warn(e)
      // Se vuelve a intentar más tarde, no en bucle.
      await new Promise((r) => setTimeout(r, 4000))
    } finally {
      this.volando--
      this.pedidas.delete(k)
    }
  }

  private colocar(c: Cargada): void {
    const l = c.lejos ? GRANDE : LADO
    c.grupo.position.set(c.i * l - this.origen.x, 0, c.j * l - this.origen.z)
    c.grupo.updateMatrixWorld(true)
  }

  private montarLejos(c: Cargada, o: { pos: Float32Array; nor: Int8Array; idx: Uint32Array }, b: ImageBitmap): void {
    c.pasos.push(() => {
      const foto = this.foto(b, true), mat = this.mats.lejano(foto, GRANDE, GRANDE, 1), g = geometria(o)
      const m = new THREE.Mesh(g, mat)
      m.name = 'lejos'
      m.renderOrder = 1
      c.grupo.add(m)
      c.tirar.push(foto, mat, g)
      for (let b = 0; b < 4; b++) for (let a = 0; a < 4; a++) {
        const i = c.i * 4 + a, j = c.j * 4 + b
        if (this.mats.estado(i, j) < 2) this.mats.cubrir(i, j, 1)
      }
    })
  }

  private montar(c: Cargada, p: Pieza, images: ImageBitmap[]): void {
    c.pieza = p
    const add = (m: THREE.Mesh, nombre: string, sombra = false, orden = 0) => {
      m.name = nombre
      m.receiveShadow = true
      m.castShadow = sombra
      m.renderOrder = orden
      c.grupo.add(m)
      c.tirar.push(m.geometry)
    }
    c.pasos.push(() => {
      const foto = this.foto(images[0], true), mask = this.foto(images[1], false), mat = this.mats.terreno(foto, mask)
      const g = geometria(p.suelo)
      g.setAttribute('via', new THREE.BufferAttribute(p.suelo.via, 4))
      g.addGroup(0, p.suelo.corte, 0)
      if (p.suelo.corte < p.suelo.idx.length) g.addGroup(p.suelo.corte, p.suelo.idx.length - p.suelo.corte, 1)
      c.tirar.push(foto, mask, mat)
      add(new THREE.Mesh(g, [mat, this.mats.calzada] as THREE.Material[]), 'terreno', false, 1)
      if (p.marca) add(new THREE.Mesh(geometria(p.marca), this.mats.marca), 'marcas', false, 1)
      if (p.acera) add(new THREE.Mesh(geometria(p.acera), this.mats.acera), 'aceras')
      for (const [m, dentro] of [[p.tablero, 0], [p.tubo, 1]] as const) {
        if (!m) continue
        const g = geometria(m), n = m.pos.length / 3
        g.setAttribute('mat', new THREE.BufferAttribute(m.mat, 1))
        g.setAttribute('dentro', new THREE.BufferAttribute(new Uint8Array(n).fill(dentro), 1))
        add(new THREE.Mesh(g, this.mats.obra), dentro ? 'tunel' : 'puente', true)
      }
      for (let k = 0; k < p.cierres.length; k += 5) this.cerrar(c, p.cierres.subarray(k, k + 5))
      this.mats.cubrir(c.i, c.j, 2)
    })
    if (p.arboles) c.pasos.push(() => {
      this.bosque.poner(c.clave, p.arboles!, c.grupo)
      c.tirar.push((c.grupo.children.at(-1) as THREE.Mesh).geometry)
    })
    for (const m of this.modulos) c.pasos.push(() => {
      const o = m.construir(p.resto)
      if (!o) return
      c.grupo.add(o)
      c.partes.push([m, o])
      o.updateMatrixWorld(true)
      m.actualizar?.(o, this.aqui.x + this.origen.x - c.i * LADO, this.aqui.z + this.origen.z - c.j * LADO)
    })
    c.pasos.push(() => { if (this.fisica) this.pisar(p) })
  }

  private pisar(p: Pieza): void {
    const choques: Choque[] = [], muros: Muro[] = []
    for (const m of this.modulos) {
      const s = m.solidos?.(p.resto)
      if (s) { choques.push(...s.choques); muros.push(...s.muros) }
    }
    // Cierre de obra donde la carretera sale del mapa.
    for (let k = 0; k < p.cierres.length; k += 5) {
      const [x, y, z, rumbo, medio] = p.cierres.subarray(k, k + 5)
      choques.push({ forma: 'caja', x, y: y + 1, z, hx: 0.35, hy: 1.5, hz: medio + 2.5, yaw: rumbo, pitch: 0 })
    }
    this.fisica.poner(p, choques, muros)
  }

  private cerrar(c: Cargada, [x, y, z, rumbo, medio]: Float32Array): void {
    const n = Math.ceil((medio * 2 + 4) / 2), paso = (medio * 2 + 4) / n
    for (const tono of [0, 1]) {
      const m = new THREE.InstancedMesh(this.cierre, this.cierreMat[tono], Math.ceil((n - tono) / 2))
      const o = new THREE.Object3D()
      for (let k = tono, q = 0; k < n; k += 2, q++) {
        const d = (k + 0.5) * paso - medio - 2
        o.position.set(x + Math.sin(rumbo) * d, y, z + Math.cos(rumbo) * d)
        o.rotation.y = rumbo
        o.scale.set(1, 1, paso - 0.06)
        o.updateMatrix()
        m.setMatrixAt(q, o.matrix)
      }
      m.castShadow = m.receiveShadow = true
      c.grupo.add(m)
      c.tirar.push(m)
    }
  }

  private quitar(c: Cargada): void {
    this.raiz.remove(c.grupo)
    this.cargadas.delete(c.clave)
    for (const [m, o] of c.partes) m.liberar(o)
    for (const t of c.tirar) t.dispose()
    if (c.lejos) for (let b = 0; b < 4; b++) for (let a = 0; a < 4; a++) {
      if (this.mats.estado(c.i * 4 + a, c.j * 4 + b) < 2) this.mats.cubrir(c.i * 4 + a, c.j * 4 + b, 0)
    }
    else {
      this.mats.cubrir(c.i, c.j, this.cargadas.has(clave(Math.floor(c.i / 4), Math.floor(c.j / 4), true)) ? 1 : 0)
      this.bosque.quitar(c.clave)
      if (this.fisica && c.pieza) this.fisica.quitar(c.pieza)
    }
  }

  /** Da un paso de montaje: uno por fotograma para no dar tirones. */
  private paso(c: Cargada): void {
    c.pasos.shift()?.()
    if (c.pasos.length || c.lista) return
    c.lista = true
  }

  private cola(x: number, z: number): [number, number, boolean][] {
    const out: [number, number, boolean, number][] = []
    for (const [lejos, lado, max] of [[false, LADO, PEDIR], [true, GRANDE, PEDIR_LEJOS]] as const) {
      const r = Math.ceil(max / lado), ci = Math.floor(x / lado), cj = Math.floor(z / lado)
      for (let i = ci - r; i <= ci + r; i++) for (let j = cj - r; j <= cj + r; j++) {
        const k = clave(i, j, lejos), d = hueco(i, j, lado, x, z)
        if (d < max && this.hay.has(k) && !this.cargadas.has(k) && !this.pedidas.has(k)) out.push([i, j, lejos, lejos ? d * 0.3 + 200 : d])
      }
    }
    return out.sort((a, b) => a[3] - b[3]).map(([i, j, l]) => [i, j, l])
  }

  /** Sigue al coche (coordenadas del juego). Devuelve cuánto hay que mover todo si cambia el origen. */
  seguir(p: THREE.Vector3, vx: number, vz: number): { x: number; z: number } | null {
    this.aqui.copy(p)
    const x = p.x + this.origen.x, z = p.z + this.origen.z
    // Se mira un poco por delante: a 90 km/h, 150 m.
    const ax = x + vx * 6, az = z + vz * 6
    if (this.volando < this.hilos.length * 2) for (const [i, j, l] of this.cola(ax, az).slice(0, this.hilos.length * 2 - this.volando)) void this.cargar(i, j, l)
    for (const c of [...this.cargadas.values()]) {
      if (hueco(c.i, c.j, c.lejos ? GRANDE : LADO, x, z) > (c.lejos ? QUITAR_LEJOS : QUITAR)) this.quitar(c)
    }
    let best: Cargada | null = null, near = Infinity
    for (const c of this.cargadas.values()) {
      if (c.lista) {
        for (const [m, o] of c.partes) m.actualizar?.(o, x - c.i * LADO, z - c.j * LADO)
        continue
      }
      const d = hueco(c.i, c.j, c.lejos ? GRANDE : LADO, x, z)
      if (d < near) { near = d; best = c }
    }
    if (best) { this.montarEnEscena(best); this.paso(best) }
    else this.fisica?.seguir(p.x, p.z)
    // Lo que se va a pisar no puede esperar.
    if (best && near > 0) this.fisica?.seguir(p.x, p.z)
    this.bosque.seguir(p)
    if (Math.max(Math.abs(p.x), Math.abs(p.z)) < DERIVA) return null
    const nx = Math.round(x / LADO) * LADO, nz = Math.round(z / LADO) * LADO
    const d = { x: this.origen.x - nx, z: this.origen.z - nz }
    this.mover(nx, nz)
    this.aqui.x += d.x
    this.aqui.z += d.z
    this.bosque.seguir(this.aqui)
    return d
  }

  private montarEnEscena(c: Cargada): void { if (!c.grupo.parent) this.raiz.add(c.grupo) }

  private mover(nx: number, nz: number): void {
    this.origen.x = nx
    this.origen.z = nz
    this.mats.mover(nx, nz)
    this.fisica?.mover(nx, nz)
    for (const c of this.cargadas.values()) this.colocar(c)
    for (const o of this.raiz.children) if (o.userData.caja) {
      o.position.set(o.userData.caja[0] - nx, 0, o.userData.caja[1] - nz)
      o.updateMatrixWorld(true)
    }
    this.bosque.olvidar()
  }

  /** Lleva el mapa a un punto (coordenadas del mapa) y espera a tener suelo alrededor. */
  async ir(x: number, z: number, avance: (hecho: number, total: number) => void = () => {}): Promise<void> {
    this.mover(Math.round(x / LADO) * LADO, Math.round(z / LADO) * LADO)
    const q = this.aqui.set(x - this.origen.x, 0, z - this.origen.z)
    for (const c of [...this.cargadas.values()]) if (hueco(c.i, c.j, c.lejos ? GRANDE : LADO, x, z) > (c.lejos ? QUITAR_LEJOS : QUITAR)) this.quitar(c)
    const falta = () => {
      const near: string[] = []
      const ci = Math.floor(x / LADO), cj = Math.floor(z / LADO)
      for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) if (this.hay.has(clave(i, j)) && hueco(i, j, LADO, x, z) < 380) near.push(clave(i, j))
      near.push(clave(Math.floor(x / GRANDE), Math.floor(z / GRANDE), true))
      const mine = near.filter((k) => this.hay.has(k))
      return [mine.filter((k) => !this.cargadas.get(k)?.lista).length, mine.length]
    }
    const limite = performance.now() + 60000
    for (;;) {
      this.seguir(q, 0, 0)
      const [f, n] = falta()
      avance(n - f, n)
      if (!f) break
      if (performance.now() > limite) throw new Error('El mapa tarda demasiado en cargar')
      await new Promise((r) => setTimeout(r, 15))
    }
    this.fisica?.seguir(q.x, q.z, true)
  }

  /** Punto de eje más cercano (coordenadas del juego). `rango` mínimo de la carretera. */
  cerca(x: number, z: number, max: number, rango = 0): Cerca | null {
    const X = x + this.origen.x, Z = z + this.origen.z
    let best: Cerca | null = null, bd = max
    for (const c of this.cargadas.values()) {
      if (!c.pieza || hueco(c.i, c.j, LADO, X, Z) > max + 300) continue
      const ox = c.i * LADO, oz = c.j * LADO
      for (const e of c.pieza.ejes) {
        if (e.rango < rango) continue
        const p = e.pos
        for (let k = 0; k + 7 < p.length; k += 4) {
          const ax = p[k] + ox - X, az = p[k + 2] + oz - Z, dx = p[k + 4] - p[k], dz = p[k + 6] - p[k + 2]
          const L = Math.hypot(dx, dz)
          if (L < 0.05) continue
          const u = Math.max(0, Math.min(1, -(ax * dx + az * dz) / (L * L))), d = Math.hypot(ax + dx * u, az + dz * u)
          if (d >= bd) continue
          bd = d
          const dy = p[k + 5] - p[k + 1]
          best = { eje: e, x: x + ax + dx * u, y: p[k + 1] + dy * u, z: z + az + dz * u, rumbo: Math.atan2(-dz, dx), pendiente: dy / L, medio: p[k + 3] + (p[k + 7] - p[k + 3]) * u, d }
        }
      }
    }
    return best
  }

  /** Carril derecho en un punto de eje, hacia donde mira el rumbo dado. */
  carril(c: Cerca, rumbo: number): Pose {
    const s = c.eje.sentido || (Math.cos(rumbo - c.rumbo) >= 0 ? 1 : -1), h = s > 0 ? c.rumbo : c.rumbo + Math.PI
    const lado = c.eje.sentido ? (c.medio > 3.2 ? c.medio / 2 : 0) : c.medio > 2.5 ? c.medio / 2 : Math.max(0, c.medio - 1.25)
    return { x: c.x + Math.sin(h) * lado, y: c.y + 0.05, z: c.z + Math.cos(h) * lado, yaw: h - Math.PI / 2, pitch: Math.atan(c.pendiente) * s }
  }
}

function geometria(m: Pick<Malla, 'pos' | 'nor' | 'idx'>): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(m.pos, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(m.nor, 4, true))
  g.setIndex(new THREE.BufferAttribute(m.idx, 1))
  g.computeBoundingSphere()
  return g
}
