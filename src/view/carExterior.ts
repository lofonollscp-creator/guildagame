import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { lerp, smoothstep } from '../core/math'
import type { VehicleSpec } from '../vehicle/spec'

/** Interpola en una tabla [z, valor] con transición suave. */
function table(rows: [number, number][], z: number): number {
  if (z <= rows[0][0]) return rows[0][1]
  for (let i = 1; i < rows.length; i++) {
    if (z <= rows[i][0]) return lerp(rows[i - 1][1], rows[i][1], smoothstep(rows[i - 1][0], rows[i][0], z))
  }
  return rows[rows.length - 1][1]
}

const TOP: [number, number][] = [[-2.05, 0.6], [-1.9, 0.76], [-1.55, 0.87], [-0.9, 0.97], [0, 0.985], [1.3, 1.02], [1.9, 1.02], [2.05, 0.9]]
const HALF: [number, number][] = [[-2.05, 0.6], [-1.9, 0.77], [-1.6, 0.865], [-1.2, 0.895], [1.2, 0.9], [1.7, 0.86], [1.95, 0.79], [2.05, 0.7]]
const BOTTOM: [number, number][] = [[-2.05, 0.3], [-1.85, 0.2], [1.75, 0.2], [2.05, 0.36]]

/** Recorta los pasos de rueda en el propio material: un círculo limpio, sin dientes. */
function cutArches(m: THREE.Material, spec: VehicleSpec): void {
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBody;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBody = position;')
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBody;')
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if ( abs( vBody.x ) > 0.5 && distance( vec2( abs( vBody.z ), vBody.y ), vec2( ${(spec.wheelbase / 2).toFixed(4)}, ${spec.wheelRadius.toFixed(4)} ) ) < 0.372 ) discard;`)
  }
}

/** Carrocería hasta la línea de ventanas. */
function bodyShell(z0: number, z1: number, onlyTop = false): THREE.BufferGeometry {
  const NZ = Math.round((z1 - z0) / 0.025), NP = 44
  const pos: number[] = [], idx: number[] = []
  for (let i = 0; i <= NZ; i++) {
    const z = lerp(z0, z1, i / NZ)
    const top = table(TOP, z), hw = table(HALF, z), bot = table(BOTTOM, z)
    const mid = (top + bot) / 2, hh = (top - bot) / 2
    for (let j = 0; j <= NP; j++) {
      // Sección en superelipse, con hombro marcado y costado ligeramente abombado.
      const a = lerp(-Math.PI / 2, (Math.PI * 3) / 2, j / NP)
      const c = Math.cos(a), s = Math.sin(a)
      const e = 0.36
      let x = Math.sign(c) * Math.abs(c) ** e * hw
      const y = mid + Math.sign(s) * Math.abs(s) ** e * hh
      const k = (y - bot) / (top - bot)
      x *= 1 - 0.06 * smoothstep(0.62, 1, k) - 0.05 * smoothstep(0.35, 0, k)
      x += Math.sign(x) * 0.012 * Math.exp(-(((k - 0.68) / 0.05) ** 2)) * (Math.abs(x) > hw * 0.8 ? 1 : 0)
      pos.push(x, y, z)
    }
  }
  const C = NP + 1
  const keep = (a: number, b: number, c: number) => {
    if (!onlyTop) return true
    const y = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1]) / 3
    const z = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3
    return y > table(TOP, z) - 0.1
  }
  for (let i = 0; i < NZ; i++) for (let j = 0; j < NP; j++) {
    const a = i * C + j, b = a + 1, d = a + C, e = d + 1
    if (keep(a, b, d)) idx.push(a, d, b)
    if (keep(b, d, e)) idx.push(b, d, e)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

type P = [number, number, number]
function poly(...pts: P[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts.flat(), 3))
  g.setIndex(Array.from({ length: pts.length - 2 }, (_, i) => [0, i + 1, i + 2]).flat())
  g.computeVertexNormals()
  return g
}

/** Barra de sección rectangular entre dos puntos. */
export function strut(a: P, b: P, w: number, t: number): THREE.BufferGeometry {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b)
  const len = A.distanceTo(B)
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), B.clone().sub(A).normalize())
  return new THREE.BoxGeometry(w, t, len).applyQuaternion(q).translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2)
}

/** Puntos de la cabina: los comparten el exterior y el interior para que coincidan. */
export const CABIN = {
  screenBase: [0.74, 0.96, -0.86] as P, screenTop: [0.58, 1.4, -0.16] as P,
  rearTop: [0.56, 1.42, 1.2] as P, rearBase: [0.72, 1.01, 1.86] as P,
  b: [0.585, 1.43, 0.42] as P, bBase: [0.79, 0.985, 0.46] as P,
}
const mirrorX = (p: P): P => [-p[0], p[1], p[2]]

export function wheelModel(radius: number): THREE.Group {
  const g = new THREE.Group()
  const w = 0.1
  const prof = [[0.2, -w * 0.9], [radius - 0.035, -w], [radius - 0.008, -w * 0.86], [radius, -w * 0.6], [radius, w * 0.6], [radius - 0.008, w * 0.86], [radius - 0.035, w], [0.2, w * 0.9]]
  const tyre = new THREE.Mesh(
    new THREE.LatheGeometry(prof.map(([x, y]) => new THREE.Vector2(x, y)), 48).rotateZ(Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.92, side: THREE.DoubleSide }),
  )
  const metal = new THREE.MeshStandardMaterial({ color: 0xa3a7ab, metalness: 0.85, roughness: 0.35 })
  const parts: THREE.BufferGeometry[] = [
    new THREE.TorusGeometry(0.212, 0.013, 10, 48).rotateY(Math.PI / 2).translate(0.085, 0, 0),
    new THREE.CylinderGeometry(0.045, 0.045, 0.03, 20).rotateZ(Math.PI / 2).translate(0.072, 0, 0),
  ]
  for (let k = 0; k < 5; k++) for (const o of [-0.11, 0.11]) {
    parts.push(new THREE.BoxGeometry(0.02, 0.19, 0.026).translate(0.072, 0.12, 0).rotateX((k * Math.PI * 2) / 5 + o))
  }
  const rim = new THREE.Mesh(mergeGeometries(parts), metal)
  const back = new THREE.Mesh(
    new THREE.CylinderGeometry(0.205, 0.205, 0.02, 32).rotateZ(Math.PI / 2).translate(0.02, 0, 0),
    new THREE.MeshStandardMaterial({ color: 0x2b2d30, metalness: 0.6, roughness: 0.6 }),
  )
  tyre.castShadow = true
  g.add(tyre, rim, back)
  return g
}

export interface Lamps { head: THREE.MeshStandardMaterial; tail: THREE.MeshStandardMaterial; left: THREE.MeshStandardMaterial; right: THREE.MeshStandardMaterial; reverse: THREE.MeshStandardMaterial }

export interface CarExterior {
  /** Todo lo que se ve desde fuera, sin las ruedas. */
  shell: THREE.Group
  /** Capó y aletas: lo único del exterior visible desde dentro. */
  bonnet: THREE.Group
  wheels: THREE.Group[]
  lamps: Lamps
  /** No se ve, pero da sombra: sustituye a la carrocería en la vista interior. */
  shadow: THREE.Mesh
}

export function buildExterior(spec: VehicleSpec): CarExterior {
  const paint = new THREE.MeshPhysicalMaterial({ color: 0x24506b, metalness: 0.35, roughness: 0.42, clearcoat: 1, clearcoatRoughness: 0.06, side: THREE.DoubleSide })
  const black = new THREE.MeshStandardMaterial({ color: 0x121315, roughness: 0.7, side: THREE.DoubleSide })
  const trim = new THREE.MeshStandardMaterial({ color: 0x1d1f22, roughness: 0.5 })
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x0b1114, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.72, side: THREE.DoubleSide, envMapIntensity: 1.4 })

  const shell = new THREE.Group(), bonnet = new THREE.Group()
  const add = (g: THREE.BufferGeometry, m: THREE.Material, to = shell) => {
    const mesh = new THREE.Mesh(g, m)
    mesh.castShadow = true
    mesh.receiveShadow = true
    to.add(mesh)
    return mesh
  }
  const bodyPaint = paint.clone()
  cutArches(bodyPaint, spec)
  add(bodyShell(-2.05, 2.05), bodyPaint)
  // Tapas delantera y trasera.
  const cap = (z: number) => {
    const s = new THREE.Shape()
    const hw = table(HALF, z), t = table(TOP, z), b = table(BOTTOM, z), r = 0.09
    s.moveTo(-hw + r, b); s.lineTo(hw - r, b); s.quadraticCurveTo(hw, b, hw, b + r)
    s.lineTo(hw * 0.97, t - r); s.quadraticCurveTo(hw * 0.95, t, hw * 0.94 - r, t)
    s.lineTo(-hw * 0.94 + r, t); s.quadraticCurveTo(-hw * 0.95, t, -hw * 0.97, t - r)
    s.lineTo(-hw, b + r); s.quadraticCurveTo(-hw, b, -hw + r, b)
    return new THREE.ShapeGeometry(s, 8).translate(0, 0, z)
  }
  add(mergeGeometries([cap(-2.05), cap(2.05)]), paint)

  // Cabina: techo, montantes y lunas.
  const { screenBase: sb, screenTop: st, rearTop: rt, rearBase: rb, b, bBase } = CABIN
  const roof = new THREE.PlaneGeometry(2, 2, 14, 20).rotateX(-Math.PI / 2)
  const rp = roof.attributes.position as THREE.BufferAttribute
  for (let i = 0; i < rp.count; i++) {
    const u = rp.getX(i), t = (rp.getZ(i) + 1) / 2
    const hw = lerp(st[0], rt[0], t) + 0.03 + Math.sin(t * Math.PI) * 0.02
    rp.setXYZ(i, u * hw, lerp(st[1], rt[1], t) + Math.sin(t * Math.PI) * 0.045 + (1 - Math.abs(u) ** 2.6) * 0.035, lerp(st[2] - 0.03, rt[2] + 0.08, t))
  }
  roof.computeVertexNormals()
  add(roof, paint)
  const pillars: THREE.BufferGeometry[] = []
  for (const f of [(p: P) => p, mirrorX]) {
    pillars.push(strut(f(sb), f(st), 0.07, 0.05), strut(f(rt), f(rb), 0.15, 0.06), strut(f(st), f(b), 0.05, 0.045), strut(f(b), f(rt), 0.05, 0.045))
    add(strut(f(b), f(bBase), 0.03, 0.09), black)
    add(poly(f(sb), f(st), f(b), f(rt), f(rb), f(bBase)), glass)
    add(strut(f([sb[0] + 0.05, sb[1] + 0.01, sb[2] + 0.05]), f([rb[0] + 0.07, rb[1] + 0.005, rb[2] - 0.1]), 0.02, 0.025), trim)
  }
  add(mergeGeometries(pillars), paint)
  add(poly(mirrorX(sb), sb, st, mirrorX(st)), glass)
  add(poly(mirrorX(rb), rb, rt, mirrorX(rt)), glass)

  // Pasos de rueda y bajos.
  const ax = spec.wheelbase / 2
  for (const z of [-ax, ax]) for (const s of [-1, 1]) {
    add(new THREE.TorusGeometry(0.372, 0.022, 8, 40, Math.PI * 1.12).rotateZ(-Math.PI * 0.06).rotateY(Math.PI / 2).translate(s * 0.885, spec.wheelRadius, z), black)
    add(new THREE.CylinderGeometry(0.37, 0.37, 0.3, 24, 1, true, 0, Math.PI * 1.1).rotateZ(Math.PI / 2).rotateX(-Math.PI * 0.55 + Math.PI / 2).translate(s * 0.72, spec.wheelRadius, z), black)
  }
  add(new THREE.BoxGeometry(1.5, 0.05, 3.6).translate(0, 0.21, 0), black)

  // Frontal sin parrilla reconocible: una toma baja y una franja lisa.
  add(new THREE.BoxGeometry(1.05, 0.13, 0.05).translate(0, 0.4, -2.045), black)
  add(new THREE.BoxGeometry(0.52, 0.11, 0.02).translate(0, 0.56, -2.06), new THREE.MeshStandardMaterial({ color: 0xe9e9e4, roughness: 0.5 }))
  add(new THREE.BoxGeometry(0.52, 0.11, 0.02).translate(0, 0.62, 2.06), new THREE.MeshStandardMaterial({ color: 0xe9e9e4, roughness: 0.5 }))
  add(new THREE.BoxGeometry(1.2, 0.14, 0.05).translate(0, 0.36, 2.03), black)

  const lamp = (color: number, emissive: number) => new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: 0, roughness: 0.15, metalness: 0.1 })
  const lamps: Lamps = {
    head: lamp(0xdfe6ea, 0xfff3df), tail: lamp(0x7a0d0d, 0xff2010),
    left: lamp(0xb8641a, 0xff8a00), right: lamp(0xb8641a, 0xff8a00), reverse: lamp(0xd8d8d8, 0xffffff),
  }
  const blob = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => new THREE.SphereGeometry(1, 20, 12).scale(sx, sy, sz).translate(x, y, z)
  for (const s of [-1, 1]) {
    add(blob(s * 0.6, 0.655, -1.895, 0.17, 0.055, 0.1), lamps.head)
    add(blob(s * 0.745, 0.65, -1.79, 0.045, 0.045, 0.11), s < 0 ? lamps.left : lamps.right)
    add(blob(s * 0.66, 0.84, 1.98, 0.1, 0.085, 0.07), lamps.tail)
    add(blob(s * 0.68, 0.71, 2.0, 0.07, 0.035, 0.05), s < 0 ? lamps.left : lamps.right)
    add(blob(s * 0.5, 0.71, 2.03, 0.05, 0.03, 0.03), lamps.reverse)
    add(blob(s * 0.97, 1.03, -0.56, 0.1, 0.07, 0.06), paint)
    add(new THREE.BoxGeometry(0.1, 0.02, 0.05).translate(s * 0.87, 1.0, -0.57), black)
    for (const z of [0.15, 1.02]) add(new THREE.BoxGeometry(0.02, 0.025, 0.17).translate(s * 0.9, 0.84, z), trim)
  }

  const bonnetPaint = paint.clone()
  bonnetPaint.envMapIntensity = 0.5
  add(bodyShell(-2.05, -0.8, true), bonnetPaint, bonnet)
  bonnet.children.forEach((c) => (c.castShadow = false))

  const wheels = [0, 1, 2, 3].map((i) => {
    const g = new THREE.Group(), m = wheelModel(spec.wheelRadius)
    if (i % 2 === 0) m.rotation.y = Math.PI
    g.add(m)
    return g
  })
  const solid = shell.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh && c.material !== glass)
    .map((c) => {
      const g = (c.geometry as THREE.BufferGeometry).toNonIndexed()
      for (const k of Object.keys(g.attributes)) if (k !== 'position') g.deleteAttribute(k)
      return g
    })
  const shadow = new THREE.Mesh(
    mergeGeometries(solid),
    new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide }),
  )
  shadow.castShadow = true
  return { shell, bonnet, wheels, lamps, shadow }
}
