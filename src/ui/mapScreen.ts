import { t } from '../locales/i18n'

/** `public/mundo/mapa/plano.json`, de `tools/mapa/plano.py`. Las líneas son el primer punto y después diferencias, en metros. */
export interface PlanData {
  caja: [number, number, number, number]
  textos: string[]
  /** clase (0 principal … 4 calle), número, nombre y puntos */
  carreteras: number[][]
  /** 1 río, 0 canal; nombre; puntos */
  rios: [number, string, number[]][]
  lagos: number[][]
  frontera: number[][]
  zona: number[]
  /** nombre, x, z, rango (0 mayor … 3 barrio), habitantes, 1 si está en Aran */
  pueblos: [string, number, number, number, number, number][]
  salidas: { nombre: string; hacia: string; via: string; x: number; z: number; rumbo: number; pais: 'FR' | 'ES' }[]
}
export interface Line { kind: number; ref: string; name: string; pts: Float32Array; box: [number, number, number, number] }
export interface Spot { x: number; z: number; rumbo: number; label: string; distance: number }

const CELL = 256, TILE = 2048
const key = (i: number, j: number) => (i + 512) * 1024 + j + 512

export function decode(a: number[], from = 0): Float32Array {
  const p = new Float32Array(a.length - from)
  for (let i = 0; i < p.length; i++) p[i] = a[from + i] + (i > 1 ? p[i - 2] : 0)
  return p
}

/** Plano en memoria: qué carretera y qué pueblo hay en cada punto. Sin gráficos. */
export class Plan {
  readonly lines: Line[]
  private cells = new Map<number, number[]>()

  constructor(readonly data: PlanData) {
    this.lines = data.carreteras.map((c) => {
      const pts = decode(c, 3)
      const box: Line['box'] = [Infinity, Infinity, -Infinity, -Infinity]
      for (let i = 0; i < pts.length; i += 2) {
        box[0] = Math.min(box[0], pts[i]); box[2] = Math.max(box[2], pts[i])
        box[1] = Math.min(box[1], pts[i + 1]); box[3] = Math.max(box[3], pts[i + 1])
      }
      return { kind: c[0], ref: data.textos[c[1]], name: data.textos[c[2]], pts, box }
    })
    this.lines.forEach((l, n) => {
      for (let i = 0; i + 3 < l.pts.length; i += 2) {
        const [ax, az, bx, bz] = l.pts.subarray(i, i + 4)
        for (let ci = Math.floor(Math.min(ax, bx) / CELL); ci <= Math.floor(Math.max(ax, bx) / CELL); ci++) {
          for (let cj = Math.floor(Math.min(az, bz) / CELL); cj <= Math.floor(Math.max(az, bz) / CELL); cj++) {
            const k = key(ci, cj), list = this.cells.get(k)
            if (list) list.push(n, i)
            else this.cells.set(k, [n, i])
          }
        }
      }
    })
  }

  /** Punto de carretera más cercano, hasta `max` metros. `main` da ventaja a las que tienen número. */
  nearest(x: number, z: number, max: number, main = 0, maxKind = 4): (Spot & { line: Line }) | null {
    let best: (Spot & { line: Line }) | null = null, score = max
    const r = Math.ceil(max / CELL), ci = Math.floor(x / CELL), cj = Math.floor(z / CELL)
    for (let i = ci - r; i <= ci + r; i++) {
      for (let j = cj - r; j <= cj + r; j++) {
        const list = this.cells.get(key(i, j))
        for (let n = 0; list && n < list.length; n += 2) {
          const line = this.lines[list[n]], p = line.pts, k = list[n + 1]
          if (line.kind > maxKind) continue
          const dx = p[k + 2] - p[k], dz = p[k + 3] - p[k + 1]
          const u = Math.max(0, Math.min(1, ((x - p[k]) * dx + (z - p[k + 1]) * dz) / (dx * dx + dz * dz || 1)))
          const qx = p[k] + u * dx, qz = p[k + 1] + u * dz, distance = Math.hypot(x - qx, z - qz)
          const s = distance + (line.ref ? 0 : main)
          if (distance <= max && s < score) {
            score = s
            best = { x: qx, z: qz, rumbo: Math.atan2(-dz, dx), distance, label: line.ref || line.name, line }
          }
        }
      }
    }
    return best
  }

  town(x: number, z: number): string {
    let best = '', d = Infinity
    for (const [name, px, pz, rank] of this.data.pueblos) {
      if (rank > 2) continue
      // Una villa se extiende más que una aldea: su centro puede quedar más lejos.
      const e = Math.hypot(px - x, pz - z) - [500, 150, 0][rank]
      if (e < d) { d = e; best = name }
    }
    return best
  }

  /** «N-230 · Bossòst» */
  where(x: number, z: number): string {
    const road = this.nearest(x, z, 30, 9)?.label
    return [road, this.town(x, z)].filter(Boolean).join(' · ')
  }
}

const COLORS = { road: ['#eab04a', '#e6d9a8', '#c3c8c4', '#8f9a9c', '#66727a'], halo: '#14191c', land: '#222b2e', out: '#181d20', river: '#4a86aa', border: '#d98fb4', text: '#eef1f1', soft: '#b6c0c3', car: '#6fb1d6' }
/** Ancho en píxeles y escala (píxeles por metro) a partir de la que se dibuja cada clase. */
const WIDTH = [3.4, 2.6, 2, 1.5, 1.1], SHOWN = [0, 0, 0.012, 0.03, 0.07]
const FONT = 'system-ui, sans-serif'
const MIN_SCALE = 0.008, MAX_SCALE = 3

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent: HTMLElement, text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  e.className = cls
  e.textContent = text
  parent.append(e)
  return e
}
const trace = (path: Path2D, p: Float32Array) => {
  path.moveTo(p[0], p[1])
  for (let i = 2; i < p.length; i += 2) path.lineTo(p[i], p[i + 1])
}

/** Plano a pantalla completa, minimapa y rótulo «dónde estoy». */
export class MapScreen {
  plan: Plan | null = null
  private box: HTMLElement
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private list: HTMLElement
  private card: HTMLElement
  private cardText: HTMLElement
  private cardGo: HTMLButtonElement
  private corner: HTMLElement
  private mini: HTMLCanvasElement
  private miniCtx: CanvasRenderingContext2D
  private place: HTMLElement
  private x = 0
  private z = 0
  private rumbo = 0
  private scale = 0.02
  private cx = 0
  private cz = 0
  private dirty = false
  private hover: PlanData['salidas'][number] | null = null
  private picked: Spot | null = null
  private before: Element | null = null
  private lastPlace = -1e9
  private lastMini = ''
  private padWas: boolean[] = []
  private frameAt = 0
  private tiles = new Map<number, Path2D[]>()
  private area = new Path2D()
  private lakes = new Path2D()
  private border = new Path2D()
  private rivers = [new Path2D(), new Path2D()]

  /** `onTravel` recibe el punto y el rumbo elegidos; `onToggle`, si se abre o se cierra (para pausar). */
  constructor(root: HTMLElement, private onTravel: (x: number, z: number, rumbo: number) => void, private onToggle: (open: boolean) => void = () => {}) {
    this.corner = make('div', 'plan-corner', root)
    this.mini = make('canvas', '', this.corner)
    this.mini.setAttribute('aria-hidden', 'true')
    this.miniCtx = this.mini.getContext('2d')!
    this.place = make('p', '', this.corner)
    this.corner.hidden = true

    this.box = make('div', 'plan', root)
    this.box.hidden = true
    this.box.setAttribute('role', 'dialog')
    this.box.setAttribute('aria-modal', 'true')
    this.box.setAttribute('aria-label', t('plano.titulo'))
    const side = make('nav', 'plan-side', this.box)
    side.setAttribute('aria-label', t('plano.salidas'))
    make('h2', '', side, t('plano.titulo'))
    make('p', '', side, t('plano.ayuda'))
    this.list = make('div', 'plan-list', side)
    const main = make('div', 'plan-main', this.box)
    this.canvas = make('canvas', '', main)
    this.canvas.tabIndex = 0
    this.canvas.setAttribute('role', 'application')
    this.canvas.setAttribute('aria-label', t('plano.lienzo'))
    this.ctx = this.canvas.getContext('2d')!
    const tools = make('div', 'plan-tools', main)
    const button = (text: string, label: string, run: () => void) => {
      const b = make('button', '', tools, text)
      b.type = 'button'
      b.title = label
      b.setAttribute('aria-label', label)
      b.addEventListener('click', run)
    }
    button('+', t('plano.acercar'), () => this.zoom(1.6))
    button('−', t('plano.alejar'), () => this.zoom(1 / 1.6))
    button('◎', t('plano.centrar'), () => this.centre())
    button('×', t('plano.cerrar'), () => this.toggle())
    this.card = make('div', 'plan-card', main)
    this.card.hidden = true
    this.cardText = make('span', '', this.card)
    this.cardGo = make('button', '', this.card, t('plano.ir'))
    this.cardGo.type = 'button'
    this.cardGo.addEventListener('click', () => { if (this.picked) this.travel(this.picked) })
    make('p', 'plan-credit', main, t('credits.osm'))
    this.events()
  }

  get open(): boolean { return !this.box.hidden }
  get minimap(): boolean { return !this.corner.hidden }
  set minimap(on: boolean) { this.corner.hidden = !on || !this.plan; this.lastMini = '' }

  /** `base`: carpeta de `plano.json`. */
  async load(base = `${import.meta.env.BASE_URL}mundo/mapa/`): Promise<Plan> {
    const r = await fetch(`${base}plano.json`)
    if (!r.ok) throw new Error(`plano.json: ${r.status}`)
    return this.use((await r.json()) as PlanData)
  }

  use(data: PlanData): Plan {
    const plan = (this.plan = new Plan(data))
    trace(this.area, decode(data.zona))
    for (const a of data.lagos) trace(this.lakes, decode(a))
    for (const a of data.frontera) trace(this.border, decode(a))
    for (const [river, , a] of data.rios) trace(this.rivers[river], decode(a))
    // Caminos por cuadros, para dibujar solo lo que se ve: la línea entra en todos los que toca su caja.
    for (const l of plan.lines) {
      for (let i = Math.floor(l.box[0] / TILE); i <= Math.floor(l.box[2] / TILE); i++) {
        for (let j = Math.floor(l.box[1] / TILE); j <= Math.floor(l.box[3] / TILE); j++) {
          const k = key(i, j)
          let paths = this.tiles.get(k)
          if (!paths) this.tiles.set(k, (paths = COLORS.road.map(() => new Path2D())))
          trace(paths[l.kind], l.pts)
        }
      }
    }
    this.list.replaceChildren()
    for (const pais of ['ES', 'FR'] as const) {
      make('h3', '', this.list, t(`plano.${pais}`))
      const ul = make('ul', '', this.list)
      for (const s of data.salidas.filter((e) => e.pais === pais).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))) {
        const b = make('button', '', make('li', '', ul), s.nombre)
        b.type = 'button'
        make('small', '', b, s.via)
        b.title = t('plano.hacia', { v: s.hacia })
        b.addEventListener('click', () => this.travel(s))
        b.addEventListener('focus', () => this.show(s))
        b.addEventListener('pointerenter', () => { this.hover = s; this.dirty = true })
        b.addEventListener('pointerleave', () => { this.hover = null; this.dirty = true })
      }
    }
    this.minimap = true
    return plan
  }

  /** Posición del coche en metros del mapa y rumbo en radianes (0 = este, positivo hacia el norte). Una vez por fotograma. */
  update(pos: { x: number; z: number }, rumbo: number): void {
    this.x = pos.x
    this.z = pos.z
    this.rumbo = rumbo
    if (!this.plan || this.corner.hidden || this.open) return
    const now = performance.now()
    if (now - this.lastPlace > 500) {
      this.lastPlace = now
      const text = this.plan.where(this.x, this.z)
      if (text !== this.place.textContent) this.place.textContent = text
    }
    const state = `${Math.round(this.x)}|${Math.round(this.z)}|${Math.round(rumbo * 60)}|${this.mini.clientWidth}`
    if (state !== this.lastMini && now - this.frameAt > 45) {
      this.lastMini = state
      this.frameAt = now
      this.drawMini()
    }
  }

  toggle(): void {
    const opening = !this.open
    if (opening && !this.plan) return
    this.box.hidden = !opening
    if (opening) {
      this.before = document.activeElement
      if (document.pointerLockElement) document.exitPointerLock()
      this.pick(null)
      this.scale = Math.max(this.scale, 0.03)
      this.centre()
      this.canvas.focus()
      this.padWas = []
      requestAnimationFrame(this.loop)
    } else if (this.before instanceof HTMLElement) this.before.focus()
    this.onToggle(opening)
  }

  private travel(s: { x: number; z: number; rumbo: number }) {
    this.toggle()
    this.onTravel(s.x, s.z, s.rumbo)
  }

  private centre() { this.cx = this.x; this.cz = this.z; this.dirty = true }
  private show(s: { x: number; z: number }) {
    const w = this.canvas.clientWidth / this.scale, h = this.canvas.clientHeight / this.scale
    if (Math.abs(s.x - this.cx) > w * 0.42 || Math.abs(s.z - this.cz) > h * 0.42) { this.cx = s.x; this.cz = s.z }
    this.hover = this.plan!.data.salidas.find((e) => e === s) ?? null
    this.dirty = true
  }

  private pick(s: Spot | null) {
    this.picked = s
    this.card.hidden = !s
    if (s) {
      this.cardText.textContent = this.plan!.where(s.x, s.z) || s.label
      this.cardGo.focus()
    }
    this.dirty = true
  }

  /** Amplía `k` veces sin mover el punto (px, py) de la pantalla; sin punto, el centro. */
  private zoom(k: number, px = this.canvas.clientWidth / 2, py = this.canvas.clientHeight / 2) {
    const s = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.scale * k))
    const dx = px - this.canvas.clientWidth / 2, dy = py - this.canvas.clientHeight / 2
    this.cx += dx / this.scale - dx / s
    this.cz += dy / this.scale - dy / s
    this.scale = s
    this.dirty = true
  }

  private pan(dx: number, dy: number) {
    const [x0, z0, x1, z1] = this.plan!.data.caja
    this.cx = Math.max(x0, Math.min(x1, this.cx + dx / this.scale))
    this.cz = Math.max(z0, Math.min(z1, this.cz + dy / this.scale))
    this.dirty = true
  }

  private toMap(px: number, py: number): [number, number] {
    return [this.cx + (px - this.canvas.clientWidth / 2) / this.scale, this.cz + (py - this.canvas.clientHeight / 2) / this.scale]
  }

  private exitAt(px: number, py: number) {
    const [x, z] = this.toMap(px, py)
    let best: PlanData['salidas'][number] | null = null, d = 14 / this.scale
    for (const s of this.plan!.data.salidas) {
      const e = Math.hypot(s.x - x, s.z - z)
      if (e < d) { d = e; best = s }
    }
    return best ?? this.labels.find((l) => l.exit && px > l.x0 && px < l.x1 && py > l.y0 && py < l.y1)?.exit ?? null
  }

  private choose(px: number, py: number) {
    const exit = this.exitAt(px, py)
    if (exit) { this.travel(exit); return }
    const [x, z] = this.toMap(px, py)
    this.pick(this.plan!.nearest(x, z, Math.min(1500, 40 / this.scale), 0, Math.max(1, SHOWN.findLastIndex((s) => this.scale >= s))))
  }

  private events() {
    // Con el plano abierto, el teclado no llega al coche.
    this.box.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      e.stopPropagation()
      const onMap = e.target === this.canvas, step = 90
      const buttons = [...this.list.querySelectorAll('button')]
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
      const move: Record<string, [number, number]> = { ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0] }
      if (e.code === 'Escape' && this.picked) { this.pick(null); this.canvas.focus() }
      else if (e.code === 'Escape' || e.code === 'KeyM') this.toggle()
      else if (e.key === '+' || e.key === '=') this.zoom(1.4)
      else if (e.key === '-') this.zoom(1 / 1.4)
      else if (onMap && move[e.code]) this.pan(...move[e.code])
      else if (at >= 0 && (e.code === 'ArrowDown' || e.code === 'ArrowUp')) buttons[(at + (e.code === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length].focus()
      else if (onMap && (e.code === 'Enter' || e.code === 'Space')) this.choose(this.canvas.clientWidth / 2, this.canvas.clientHeight / 2)
      else if (e.code === 'Tab') {
        // El tabulador da la vuelta dentro del plano.
        const all = [...this.box.querySelectorAll<HTMLElement>('button, canvas')].filter((b) => b.offsetParent)
        const edge = e.shiftKey ? all[0] : all[all.length - 1]
        if (document.activeElement !== edge) return
        ;(e.shiftKey ? all[all.length - 1] : all[0]).focus()
      } else return
      e.preventDefault()
    })
    const c = this.canvas
    const held = new Map<number, [number, number]>()
    let moved = 0
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      if (!held.size) moved = 0
      held.set(e.pointerId, [e.offsetX, e.offsetY])
      c.setPointerCapture(e.pointerId)
    })
    c.addEventListener('pointermove', (e) => {
      const p = held.get(e.pointerId)
      if (!p) {
        const s = this.exitAt(e.offsetX, e.offsetY)
        if (s !== this.hover) { this.hover = s; this.dirty = true }
        c.style.cursor = s ? 'pointer' : ''
        return
      }
      const other = [...held].find(([id]) => id !== e.pointerId)?.[1]
      const dx = e.offsetX - p[0], dy = e.offsetY - p[1]
      moved += Math.hypot(dx, dy)
      if (other) {
        const was = Math.hypot(p[0] - other[0], p[1] - other[1]), now = Math.hypot(e.offsetX - other[0], e.offsetY - other[1])
        if (was > 10) this.zoom(now / was, (e.offsetX + other[0]) / 2, (e.offsetY + other[1]) / 2)
        this.pan(-dx / 2, -dy / 2)
      } else if (moved > 5) this.pan(-dx, -dy)
      held.set(e.pointerId, [e.offsetX, e.offsetY])
    })
    const release = (e: PointerEvent) => {
      const last = held.delete(e.pointerId) && held.size === 0
      if (last && e.type === 'pointerup' && moved <= 5) this.choose(e.offsetX, e.offsetY)
    }
    c.addEventListener('pointerup', release)
    c.addEventListener('pointercancel', release)
    c.addEventListener('wheel', (e) => {
      e.preventDefault()
      this.zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)), e.offsetX, e.offsetY)
    }, { passive: false })
  }

  private loop = (ms: number) => {
    if (!this.open) return
    const dt = Math.min(0.1, (ms - this.frameAt) / 1000)
    this.frameAt = ms
    this.pad(dt)
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight, r = Math.min(devicePixelRatio, 2)
    if (this.canvas.width !== Math.round(w * r) || this.canvas.height !== Math.round(h * r)) {
      this.canvas.width = Math.round(w * r)
      this.canvas.height = Math.round(h * r)
      this.dirty = true
    }
    if (this.dirty && this.open) { this.dirty = false; this.draw(w, h, r) }
    requestAnimationFrame(this.loop)
  }

  /** Mando: joystick izquierdo mueve, gatillos amplían, A elige y B cierra. Actúa al soltar, para que el botón no llegue al coche. */
  private pad(dt: number) {
    const pad = navigator.getGamepads?.().find((p) => p?.connected && p.mapping === 'standard')
    if (!pad) return
    const axis = (v: number) => (Math.abs(v) < 0.15 ? 0 : v), b = pad.buttons
    const dx = axis(pad.axes[0]), dy = axis(pad.axes[1]), k = b[7].value - b[6].value
    if (dx || dy) { this.pan(dx * dt * 800, dy * dt * 800); this.hover = this.exitAt(this.canvas.clientWidth / 2, this.canvas.clientHeight / 2) }
    if (Math.abs(k) > 0.05) this.zoom(Math.exp(k * dt * 2))
    const up = (i: number) => this.padWas[i] && !b[i].pressed
    const choose = up(0), close = up(1)
    this.padWas = b.map((v) => v.pressed)
    if (choose) { if (this.picked) this.travel(this.picked); else this.choose(this.canvas.clientWidth / 2, this.canvas.clientHeight / 2) }
    else if (close) { if (this.picked) this.pick(null); else this.toggle() }
  }

  /** Fondo, agua y carreteras, con la transformación del mapa ya puesta. `px`: metros por píxel. */
  private ground(c: CanvasRenderingContext2D, px: number, view: [number, number, number, number], thick = 1) {
    c.lineJoin = c.lineCap = 'round'
    c.fillStyle = COLORS.land
    c.fill(this.area)
    c.fillStyle = c.strokeStyle = COLORS.river
    c.fill(this.lakes)
    c.lineWidth = 2.2 * px * thick
    c.stroke(this.rivers[1])
    c.lineWidth = px
    c.stroke(this.rivers[0])
    c.strokeStyle = COLORS.border
    c.lineWidth = 1.6 * px
    c.setLineDash([9 * px, 4 * px, 2 * px, 4 * px])
    c.stroke(this.border)
    c.setLineDash([])
    const seen: Path2D[][] = []
    for (let i = Math.floor(view[0] / TILE); i <= Math.floor(view[2] / TILE); i++) {
      for (let j = Math.floor(view[1] / TILE); j <= Math.floor(view[3] / TILE); j++) {
        const p = this.tiles.get(key(i, j))
        if (p) seen.push(p)
      }
    }
    const grow = Math.min(3.2, Math.max(1, (1 / px / 0.05) ** 0.45)) * thick
    for (const halo of [true, false]) {
      for (let k = 4; k >= 0; k--) {
        if (1 / px < SHOWN[k] || (halo && k > 2)) continue
        c.strokeStyle = halo ? COLORS.halo : COLORS.road[k]
        c.lineWidth = (WIDTH[k] * grow + (halo ? 2.4 : 0)) * px
        for (const p of seen) c.stroke(p[k])
      }
    }
  }

  private labels: { x0: number; y0: number; x1: number; y1: number; exit: PlanData['salidas'][number] | null }[] = []
  private draw(w: number, h: number, r: number) {
    const c = this.ctx, s = this.scale, { data, lines } = this.plan!
    const view: [number, number, number, number] = [...this.toMap(0, 0), ...this.toMap(w, h)]
    const sx = (x: number) => (x - this.cx) * s + w / 2, sy = (z: number) => (z - this.cz) * s + h / 2
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.fillStyle = COLORS.out
    c.fillRect(0, 0, this.canvas.width, this.canvas.height)
    c.setTransform(r * s, 0, 0, r * s, r * (w / 2 - this.cx * s), r * (h / 2 - this.cz * s))
    this.ground(c, 1 / s, view)
    c.setTransform(r, 0, 0, r, 0, 0)

    // Rótulos por orden de importancia; el que pisaría a otro no se pone.
    this.labels = []
    const free = (x0: number, y0: number, x1: number, y1: number) => !this.labels.some((l) => x0 < l.x1 && x1 > l.x0 && y0 < l.y1 && y1 > l.y0)
    const car = [sx(this.x), sy(this.z)]
    this.labels.push({ x0: car[0] - 14, y0: car[1] - 14, x1: car[0] + 14, y1: car[1] + 14, exit: null })
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    const write = (text: string, x: number, y: number, size: number, color: string, weight: number, exit: PlanData['salidas'][number] | null, force = false) => {
      c.font = `${weight} ${size}px ${FONT}`
      const tw = c.measureText(text).width
      for (const [ox, oy] of [[9, 0], [-9 - tw, 0], [-tw / 2, -size], [-tw / 2, size]]) {
        const x0 = x + ox, y0 = y + oy - size * 0.62
        if (x0 < 2 || x0 + tw > w - 2 || (!force && !free(x0 - 2, y0, x0 + tw + 2, y0 + size * 1.24))) continue
        this.labels.push({ x0: x0 - 2, y0, x1: x0 + tw + 2, y1: y0 + size * 1.24, exit })
        c.strokeStyle = COLORS.halo
        c.lineWidth = 3.5
        c.strokeText(text, x0, y + oy)
        c.fillStyle = color
        c.fillText(text, x0, y + oy)
        return true
      }
      return false
    }
    const inside = (x: number, y: number) => x > -20 && x < w + 20 && y > -20 && y < h + 20
    const dot = (x: number, y: number, rad: number, fill: string) => {
      c.beginPath()
      c.arc(x, y, rad, 0, 7)
      c.fillStyle = fill
      c.strokeStyle = COLORS.halo
      c.lineWidth = 2
      c.fill()
      c.stroke()
    }
    if (this.hover) {
      dot(sx(this.hover.x), sy(this.hover.z), 7, COLORS.car)
      write(this.hover.nombre, sx(this.hover.x), sy(this.hover.z), 15, '#fff', 700, this.hover, true)
    }
    const exits = data.salidas.filter((e) => inside(sx(e.x), sy(e.z)))
    for (const e of exits) if (e !== this.hover) dot(sx(e.x), sy(e.z), 4.2, COLORS.text)
    const named = new Set(data.salidas.map((e) => e.nombre))
    const big = (n: string) => data.pueblos.find((p) => p[0] === n)?.[4] ?? 0
    for (const e of exits.sort((a, b) => big(b.nombre) - big(a.nombre))) {
      if (e !== this.hover) write(e.nombre, sx(e.x), sy(e.z), big(e.nombre) > 1000 ? 15 : 13, COLORS.text, 600, e)
    }
    for (const [name, x, z, rank] of data.pueblos) {
      if (named.has(name) || s < [0.01, 0.022, 0.06, 0.12][rank] || !inside(sx(x), sy(z))) continue
      if (write(name, sx(x), sy(z), 12, COLORS.soft, 400, null)) dot(sx(x), sy(z), 2, COLORS.soft)
    }

    // Números de carretera, repetidos cada ~260 píxeles, y nombres de calle sobre el tramo.
    const last = new Map<string, [number, number][]>()
    c.textAlign = 'center'
    for (const l of lines) {
      const text = l.ref || (s > 0.35 ? l.name : '')
      if (!text || s < (l.ref ? [0.01, 0.02, 0.045, 0.12, 0.25][l.kind] : 0.35)) continue
      if (l.box[2] < view[0] || l.box[0] > view[2] || l.box[3] < view[1] || l.box[1] > view[3]) continue
      const at = last.get(text) ?? []
      last.set(text, at)
      c.font = `600 11px ${FONT}`
      const half = c.measureText(text).width / 2 + 5
      for (let i = 0; i + 3 < l.pts.length; i += 2) {
        const ax = sx(l.pts[i]), ay = sy(l.pts[i + 1]), bx = sx(l.pts[i + 2]), by = sy(l.pts[i + 3]), x = (ax + bx) / 2, y = (ay + by) / 2
        if (x < 20 || y < 12 || x > w - 20 || y > h - 12 || at.some((p) => Math.hypot(p[0] - x, p[1] - y) < 260)) continue
        if (!l.ref) {
          if (Math.hypot(bx - ax, by - ay) < half * 2 || !free(x - half, y - 8, x + half, y + 8)) continue
          let a = Math.atan2(by - ay, bx - ax)
          if (Math.abs(a) > Math.PI / 2) a -= Math.sign(a) * Math.PI
          c.save()
          c.translate(x, y)
          c.rotate(a)
          c.font = `400 11px ${FONT}`
          c.strokeStyle = COLORS.halo
          c.lineWidth = 3
          c.strokeText(text, 0, 0)
          c.fillStyle = COLORS.text
          c.fillText(text, 0, 0)
          c.restore()
        } else {
          if (!free(x - half, y - 8, x + half, y + 8)) continue
          c.fillStyle = COLORS.road[l.kind]
          c.strokeStyle = COLORS.halo
          c.lineWidth = 1.5
          c.beginPath()
          c.roundRect(x - half, y - 8, half * 2, 16, 3)
          c.fill()
          c.stroke()
          c.fillStyle = '#14191c'
          c.fillText(text, x, y + 0.5)
        }
        at.push([x, y])
        this.labels.push({ x0: x - half, y0: y - 8, x1: x + half, y1: y + 8, exit: null })
      }
    }
    c.textAlign = 'left'
    if (this.picked) dot(sx(this.picked.x), sy(this.picked.z), 7, COLORS.border)
    if (document.activeElement === this.canvas) {
      // Mira del centro: lo que se elige con Intro o con el mando.
      c.strokeStyle = COLORS.soft
      c.lineWidth = 1
      c.beginPath()
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { c.moveTo(w / 2 + x * 6, h / 2 + y * 6); c.lineTo(w / 2 + x * 13, h / 2 + y * 13) }
      c.stroke()
    }
    this.arrow(c, car[0], car[1], this.rumbo, 13)
    // Escala gráfica.
    const metres = [50, 100, 200, 500, 1000, 2000, 5000, 10000].find((m) => m * s > 70) ?? 10000
    c.strokeStyle = COLORS.text
    c.lineWidth = 2
    c.beginPath()
    c.moveTo(20, h - 24); c.lineTo(20, h - 18); c.lineTo(20 + metres * s, h - 18); c.lineTo(20 + metres * s, h - 24)
    c.stroke()
    c.font = `400 12px ${FONT}`
    c.fillStyle = COLORS.text
    c.fillText(metres < 1000 ? `${metres} m` : `${metres / 1000} km`, 20, h - 34)
  }

  private arrow(c: CanvasRenderingContext2D, x: number, y: number, rumbo: number, size: number) {
    c.save()
    c.translate(x, y)
    c.rotate(-rumbo)
    c.beginPath()
    c.moveTo(size, 0); c.lineTo(-size * 0.75, size * 0.7); c.lineTo(-size * 0.4, 0); c.lineTo(-size * 0.75, -size * 0.7)
    c.closePath()
    c.fillStyle = COLORS.car
    c.strokeStyle = '#fff'
    c.lineWidth = 2
    c.fill()
    c.stroke()
    c.restore()
  }

  /** Minimapa: el coche mira hacia arriba, unos 300 m a cada lado. */
  private drawMini() {
    const c = this.miniCtx, w = this.mini.clientWidth, h = this.mini.clientHeight, r = Math.min(devicePixelRatio, 2)
    if (!w) return
    if (this.mini.width !== Math.round(w * r)) { this.mini.width = Math.round(w * r); this.mini.height = Math.round(h * r) }
    const s = w / 640, reach = 560, oy = h * 0.66
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.fillStyle = COLORS.out
    c.fillRect(0, 0, this.mini.width, this.mini.height)
    c.setTransform(r, 0, 0, r, 0, 0)
    c.translate(w / 2, oy)
    c.rotate(this.rumbo - Math.PI / 2)
    c.scale(s, s)
    c.translate(-this.x, -this.z)
    this.ground(c, 1 / s, [this.x - reach, this.z - reach, this.x + reach, this.z + reach], 0.8)
    c.setTransform(r, 0, 0, r, 0, 0)
    this.arrow(c, w / 2, oy, Math.PI / 2, 9)
    // Norte, en el borde.
    const a = this.rumbo - Math.PI, k = Math.min((w / 2 - 12) / Math.max(1e-3, Math.abs(Math.cos(a))), (Math.sin(a) < 0 ? oy - 12 : h - oy - 12) / Math.max(1e-3, Math.abs(Math.sin(a))))
    c.font = `700 12px ${FONT}`
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.strokeStyle = COLORS.halo
    c.lineWidth = 3
    c.strokeText(t('plano.norte'), w / 2 + Math.cos(a) * k, oy + Math.sin(a) * k)
    c.fillStyle = COLORS.text
    c.fillText(t('plano.norte'), w / 2 + Math.cos(a) * k, oy + Math.sin(a) * k)
  }
}
