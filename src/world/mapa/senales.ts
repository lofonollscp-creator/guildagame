import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { Tables } from './format'

/** Señales de una pieza. Las escribe `tools/mapa/senales.py`; las láminas están en `senales.json`. */

/** Columnas de `sen/placas`: x, base y z en cm; giro en 1/10.000 rad; ancho y alto en mm; lámina; recuadro; separación del poste en mm. */
const PLATE = 9
/** Columnas de `sen/solidos`: x, base y z en cm; giro; clase; dos lados y alto en mm. */
const SOLID = 8
const KIND = { post: 0, j1: 1, j3: 2, red: 3, yellow: 4, white: 5, radar: 6 } as const

export interface SignSheet { archivo: string; ancho: number; alto: number; recuadros: number[] }
export interface SignFile { laminas: SignSheet[] }

/** Láminas cargadas por partes: cada zona del mapa usa la común y la suya. */
export class SignSheets {
  private readonly materials = new Map<number, { material: THREE.MeshStandardMaterial; users: number }>()

  constructor(readonly file: SignFile, private readonly base: string, private readonly anisotropy = 8, private readonly loader = new THREE.TextureLoader()) {}

  static async load(base: string, anisotropy = 8): Promise<SignSheets> {
    const r = await fetch(`${base}senales.json`)
    if (!r.ok) throw new Error(`senales.json: ${r.status}`)
    return new SignSheets(await r.json() as SignFile, base, anisotropy)
  }

  /** Material de una lámina; la imagen se pide la primera vez. */
  take(i: number): THREE.MeshStandardMaterial {
    let m = this.materials.get(i)
    if (!m) {
      const map = this.loader.load(this.base + this.file.laminas[i].archivo)
      map.colorSpace = THREE.SRGBColorSpace
      map.anisotropy = this.anisotropy
      const material = new THREE.MeshStandardMaterial({ map, alphaTest: 0.5, roughness: 0.55, side: THREE.DoubleSide })
      // El dorso es gris en los dos países: la misma silueta sin dibujo.
      material.onBeforeCompile = (s) => {
        s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\nif (!gl_FrontFacing) diffuseColor.rgb = vec3(0.27, 0.29, 0.3);')
      }
      m = { material, users: 0 }
      this.materials.set(i, m)
    }
    m.users++
    return m.material
  }

  /** Suelta una lámina; sin piezas que la usen, libera la memoria. La común (0) se queda. */
  drop(i: number): void {
    const m = this.materials.get(i)
    if (!m || --m.users > 0 || i === 0) return
    m.material.map?.dispose()
    m.material.dispose()
    this.materials.delete(i)
  }
}

export interface SignContext { senales: SignSheets }

/** Postes y demás sólidos para los choques, en los ejes de la pieza; `y` es la base. Sin gráficos. */
export function postes(t: Tables): { x: number; y: number; z: number }[] {
  const a = t['sen/solidos'], out: { x: number; y: number; z: number }[] = []
  if (a) for (let i = 0; i < a.length; i += SOLID) out.push({ x: a[i] / 100, y: a[i + 1] / 100, z: a[i + 2] / 100 })
  return out
}

/** Caras de las placas de una lámina: cuatro vértices por placa. */
export function plateArrays(a: ArrayLike<number>, sheet: number, file: SignFile): { position: Float32Array; normal: Float32Array; uv: Float32Array; index: Uint32Array } {
  const rows: number[] = []
  for (let i = 0; i < a.length; i += PLATE) if (a[i + 6] === sheet) rows.push(i)
  const position = new Float32Array(rows.length * 12), normal = new Float32Array(rows.length * 12), uv = new Float32Array(rows.length * 8), index = new Uint32Array(rows.length * 6)
  const { ancho, alto, recuadros } = file.laminas[sheet]
  rows.forEach((i, n) => {
    const yaw = a[i + 3] / 10000, sin = Math.sin(yaw), cos = Math.cos(yaw), w = a[i + 4] / 2000, h = a[i + 5] / 1000, f = a[i + 8] / 1000
    const x = a[i] / 100 + sin * f, y = a[i + 1] / 100, z = a[i + 2] / 100 + cos * f, r = a[i + 7] * 4
    const [bx, by, bw, bh] = [recuadros[r], recuadros[r + 1], recuadros[r + 2], recuadros[r + 3]]
    for (let c = 0; c < 4; c++) {
      const right = c & 1, up = c >> 1, s = right ? w : -w, p = n * 12 + c * 3
      position[p] = x + cos * s; position[p + 1] = y + up * h; position[p + 2] = z - sin * s
      normal[p] = sin; normal[p + 2] = cos
      uv[n * 8 + c * 2] = (bx + right * bw) / ancho
      uv[n * 8 + c * 2 + 1] = 1 - (by + (1 - up) * bh) / alto
    }
    index.set([0, 1, 2, 2, 1, 3].map((v) => v + n * 4), n * 6)
  })
  return { position, normal, uv, index }
}

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) c.toArray(a, i * 3)
  g.setAttribute('color', new THREE.BufferAttribute(a, 3))
  g.deleteAttribute('uv')
  return g
}

/** Baliza cilíndrica de 1,3 m y 20 cm, con banda de 20 cm a 30 cm de la cabeza (IISR, art. 9-2). */
function marker(band: number): THREE.BufferGeometry {
  const ring = (r: number, h: number, y: number, c: number) => paint(new THREE.CylinderGeometry(r, r, h, 10).translate(0, y, 0), c)
  return mergeGeometries([ring(0.1, 1.7, 0.45, 0xe9e9e4), ring(0.103, 0.2, 0.9, band)])
}

/** Cuerpo de una borne: piedra clara de cabeza redonda. La cara es una placa. */
function borne(head: number): THREE.BufferGeometry {
  const s = new THREE.Shape()
  s.moveTo(-0.17, -0.4).lineTo(0.17, -0.4).lineTo(0.17, 0.38).lineTo(-0.17, 0.38)
  const top = new THREE.Shape()
  top.moveTo(-0.17, 0.38).lineTo(0.17, 0.38).lineTo(0.17, 0.43).absarc(0, 0.43, 0.17, 0, Math.PI, false)
  const solid = (q: THREE.Shape, c: number) => paint(new THREE.ExtrudeGeometry(q, { depth: 0.25, bevelEnabled: false, curveSegments: 8 }).translate(0, 0, -0.125), c)
  return mergeGeometries([solid(s, 0xe4e1d6), solid(top, head)])
}

const makers: Record<number, () => THREE.BufferGeometry> = {
  [KIND.j1]: () => marker(0xffffff),
  [KIND.j3]: () => marker(0xc8141d),
  [KIND.red]: () => borne(0xc8141d),
  [KIND.yellow]: () => borne(0xffd400),
  [KIND.white]: () => borne(0xe9e9e4),
  [KIND.radar]: () => mergeGeometries([paint(new THREE.BoxGeometry(0.6, 1.9, 0.6).translate(0, 0.7, 0), 0x8d9290), paint(new THREE.BoxGeometry(0.42, 0.3, 0.02).translate(0, 1.35, 0.305), 0x17191b)]),
}
const models = new Map<number, THREE.BufferGeometry>()
let steel: THREE.MeshStandardMaterial | undefined, painted: THREE.MeshStandardMaterial | undefined, pole: THREE.BoxGeometry | undefined

/**
 * Dibuja las señales de una pieza: una malla por lámina, los postes instanciados y una malla con balizas, bornes y radares.
 * Devuelve `null` si no hay. Al quitar la pieza hay que llamar a `soltar`.
 */
export function construir(t: Tables, contexto: SignContext): THREE.Object3D | null {
  const plates = t['sen/placas'], solids = t['sen/solidos']
  if (!plates?.length && !solids?.length) return null
  const group = new THREE.Group(), used = new Set<number>()
  group.name = 'senales'
  for (let i = 0; i < (plates?.length ?? 0); i += PLATE) used.add(plates[i + 6])
  for (const sheet of used) {
    const { position, normal, uv, index } = plateArrays(plates, sheet, contexto.senales.file)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(position, 3))
    g.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    g.setIndex(new THREE.BufferAttribute(index, 1))
    const mesh = new THREE.Mesh(g, contexto.senales.take(sheet))
    mesh.castShadow = mesh.receiveShadow = true
    group.add(mesh)
  }
  const posts: THREE.Matrix4[] = [], rest: THREE.BufferGeometry[] = [], up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion()
  for (let i = 0; i < (solids?.length ?? 0); i += SOLID) {
    const at = new THREE.Vector3(solids[i] / 100, solids[i + 1] / 100, solids[i + 2] / 100)
    q.setFromAxisAngle(up, solids[i + 3] / 10000)
    const kind = solids[i + 4]
    if (kind === KIND.post) {
      posts.push(new THREE.Matrix4().compose(at, q, new THREE.Vector3(solids[i + 5] / 1000, solids[i + 7] / 1000, solids[i + 6] / 1000)))
    } else {
      let model = models.get(kind)
      if (!model) models.set(kind, model = plain(makers[kind]()))
      rest.push(model.clone().applyMatrix4(new THREE.Matrix4().compose(at, q, new THREE.Vector3(1, 1, 1))))
    }
  }
  if (posts.length) {
    steel ??= new THREE.MeshStandardMaterial({ color: 0x9ea3a6, metalness: 0.6, roughness: 0.5 })
    pole ??= new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
    const m = new THREE.InstancedMesh(pole, steel, posts.length)
    posts.forEach((x, i) => m.setMatrixAt(i, x))
    m.castShadow = true
    m.computeBoundingSphere()
    group.add(m)
  }
  if (rest.length) {
    painted ??= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 })
    const m = new THREE.Mesh(mergeGeometries(rest), painted)
    rest.forEach((g) => g.dispose())
    m.castShadow = m.receiveShadow = true
    group.add(m)
  }
  group.userData.laminas = [...used]
  return group
}

/** Todas sin índice, para poder juntarlas. */
function plain(g: THREE.BufferGeometry): THREE.BufferGeometry {
  return g.index ? g.toNonIndexed() : g
}

/** Libera lo que una pieza reservó; los modelos y materiales comunes se quedan. */
export function soltar(o: THREE.Object3D, contexto: SignContext): void {
  for (const m of o.children) {
    if (m instanceof THREE.InstancedMesh) m.dispose()
    else if (m instanceof THREE.Mesh) m.geometry.dispose()
  }
  for (const i of o.userData.laminas as number[]) contexto.senales.drop(i)
}
