import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { makeRandom } from '../core/math'
import type { House, MeshData, Tree, WorldData } from './geometry'
import { ROUNDABOUT } from './track'
import {
  asphaltTextures, facadeTexture, grassTextures, gravelTextures, numberTexture, pavingTextures, slateTexture, treeTexture,
} from './textures'

export function toGeometry(m: MeshData): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3))
  g.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2))
  g.setAttribute('color', new THREE.BufferAttribute(m.colors, 3))
  g.setIndex(new THREE.BufferAttribute(m.indices, 1))
  g.computeVertexNormals()
  return g
}

const dummy = new THREE.Object3D()
export function instances(geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], n: number, place: (o: THREE.Object3D, i: number) => void, shadow = true) {
  const mesh = new THREE.InstancedMesh(geo, mat, n)
  for (let i = 0; i < n; i++) {
    dummy.position.set(0, 0, 0)
    dummy.rotation.set(0, 0, 0, 'YXZ')
    dummy.scale.set(1, 1, 1)
    place(dummy, i)
    dummy.updateMatrix()
    mesh.setMatrixAt(i, dummy.matrix)
  }
  mesh.castShadow = shadow
  mesh.receiveShadow = true
  mesh.computeBoundingSphere()
  return mesh
}

/** Perfil de bionda extruido a lo largo de X. */
export function railGeometry(): THREE.BufferGeometry {
  const prof: [number, number][] = [[0, 0.42], [0.045, 0.46], [0.045, 0.52], [0, 0.56], [0, 0.6], [0.045, 0.64], [0.045, 0.7], [0, 0.74]]
  const pos: number[] = [], idx: number[] = []
  for (const x of [-0.5, 0.5]) for (const [d, y] of prof) pos.push(x, y, d)
  for (let i = 0; i < prof.length - 1; i++) {
    const a = i, b = i + 1, c = i + prof.length, d = c + 1
    idx.push(a, b, c, b, d, c)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

function houseGeometries(houses: House[]) {
  const walls: THREE.BufferGeometry[][] = [[], [], [], []]
  const roofs: THREE.BufferGeometry[] = [], doors: THREE.BufferGeometry[] = [], bases: THREE.BufferGeometry[] = []
  const rnd = makeRandom(5)
  const quad = (v: number[][], uv: number[][]) => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(v.flat(), 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv.flat(), 2))
    g.setIndex(v.length === 3 ? [0, 1, 2] : [0, 1, 2, 0, 2, 3])
    g.computeVertexNormals()
    return g
  }
  for (const h of houses) {
    const m = new THREE.Matrix4().makeRotationY(h.heading).setPosition(h.x, h.y, h.z)
    const f = h.front / 2, d = h.depth / 2, H = h.height
    const floors = Math.round((H - 0.5) / 2.75), bays = Math.max(2, Math.round(h.front / 3.1))
    const add = (list: THREE.BufferGeometry[], g: THREE.BufferGeometry) => list.push(g.applyMatrix4(m))
    // La fachada mira a +Z local; los laterales usan una franja lisa del enlucido.
    add(walls[h.style], quad([[-f, 0.5, d], [f, 0.5, d], [f, H, d], [-f, H, d]], [[0, 0], [bays, 0], [bays, floors], [0, floors]]))
    add(walls[h.style], quad([[f, 0.5, -d], [-f, 0.5, -d], [-f, H, -d], [f, H, -d]], [[0, 0], [bays, 0], [bays, floors], [0, floors]]))
    for (const s of [-1, 1]) {
      const z0 = s * d, z1 = -s * d
      add(walls[h.style], quad([[s * f, 0, z0], [s * f, 0, z1], [s * f, H, z1], [s * f, H, z0]], [[0, 0], [0.1, 0], [0.1, 2], [0, 2]]))
      add(walls[h.style], quad(s > 0
        ? [[f, H, d], [f, H, -d], [f, H + h.roof, 0]]
        : [[-f, H, -d], [-f, H, d], [-f, H + h.roof, 0]], [[0, 0], [0.1, 0], [0.05, 0.6]]))
    }
    const base = new THREE.BoxGeometry(h.front + 0.06, 1.5 + (h.plinth ?? 0), h.depth + 0.06)
    add(bases, base.translate(0, 0.25 - (h.plinth ?? 0) / 2, 0))
    const e = 0.45, drop = (e / d) * h.roof, slope = Math.hypot(d + e, h.roof + drop)
    for (const s of [1, -1]) {
      const g = new THREE.BoxGeometry(h.front + 0.1, 0.12, slope)
      const uv = g.attributes.uv as THREE.BufferAttribute
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (h.front / 3), uv.getY(i) * (slope / 3))
      g.rotateX(s * Math.atan2(h.roof + drop, d + e)).translate(0, H + (h.roof - drop) / 2 + 0.05, (s * (d + e)) / 2)
      add(roofs, g)
    }
    const wide = rnd() < 0.4
    const bay = h.front / bays
    const door = new THREE.BoxGeometry(wide ? Math.min(2.5, bay * 0.95) : Math.min(1.5, bay * 0.95), 2.35, 0.14)
    add(doors, door.translate(-f + bay / 2 + bay * Math.floor(rnd() * bays), 1.72, d + 0.02))
    if (rnd() < 0.7) {
      const ch = new THREE.BoxGeometry(0.7, 1.6, 0.6)
      add(bases, ch.translate((rnd() - 0.5) * h.front * 0.6, H + h.roof, -d * 0.25))
    }
  }
  return { walls, roofs, doors, bases }
}

/** Casas fundidas por material. */
export function addHouses(scene: THREE.Scene, houses: House[]): void {
  const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(o)
  const hg = houseGeometries(houses)
  const addMerged = (list: THREE.BufferGeometry[], mat: THREE.Material) => {
    if (!list.length) return
    const mesh = new THREE.Mesh(mergeGeometries(list), mat)
    mesh.castShadow = mesh.receiveShadow = true
    scene.add(mesh)
  }
  hg.walls.forEach((w, i) => addMerged(w, std({ map: facadeTexture(i), roughness: 0.95 })))
  addMerged(hg.roofs, std({ map: slateTexture(), roughness: 0.7 }))
  addMerged(hg.doors, std({ color: 0x4a3626, roughness: 0.75 }))
  addMerged(hg.bases, std({ color: 0x7d766b, roughness: 1 }))
}

/** Árboles: tres planos cruzados con las normales hacia arriba, para que no se vean como cartones. */
export function addTrees(scene: THREE.Scene, trees: Tree[], forest?: (t: Tree, c: THREE.Color) => void): void {
  const planes = [0, 1, 2].map((k) => new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0).rotateY((k * Math.PI) / 3))
  const treeGeo = mergeGeometries(planes)
  const nAttr = treeGeo.attributes.normal as THREE.BufferAttribute, pAttr = treeGeo.attributes.position
  const v = new THREE.Vector3()
  for (let i = 0; i < nAttr.count; i++) {
    v.set(pAttr.getX(i) * 1.4, 0.75, pAttr.getZ(i) * 1.4).normalize()
    nAttr.setXYZ(i, v.x, v.y, v.z)
  }
  for (const kind of [0, 1]) {
    const list = trees.filter((t) => t.kind === kind)
    if (!list.length) continue
    const map = treeTexture(kind && forest ? 2 : kind)
    const mat = new THREE.MeshStandardMaterial({ map, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 1, envMapIntensity: 0.9 })
    // Three.js invierte la normal en la cara trasera; aquí dejaría medio árbol en negro.
    mat.onBeforeCompile = (sh) => {
      // Y sin brillo: con las normales inventadas, a contraluz el borde de la copa saldría blanco.
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize( vNormal );')
        .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directSpecular = reflectedLight.indirectSpecular = vec3( 0.0 );')
    }
    const mesh = instances(treeGeo, mat, list.length, (o, i) => {
      const t = list[i]
      o.position.set(t.x, t.y, t.z)
      o.rotation.y = t.turn
      // En el bosque real la altura es la medida; la copa, proporcionada, con un mínimo para los arbustos.
      const w = forest && kind ? 1.6 + t.height * (0.48 + ((i * 7) % 10) * 0.022) : t.height * (kind ? 0.62 : 0.46)
      o.scale.set(w, t.height * (kind ? (forest ? 1.07 : 0.9) : 1.2), w)
    })
    const rnd = makeRandom(300 + kind), c = new THREE.Color()
    list.forEach((t, i) => {
      const l = 0.78 + rnd() * 0.4
      if (forest) forest(t, c)
      else c.setRGB(l * (1 + (kind ? rnd() * 0.35 : 0)), l, l * 0.92)
      mesh.setColorAt(i, c)
    })
    scene.add(mesh)
  }
}

/** Dibuja la pista de pruebas. Devuelve las mallas de los conos, que siguen a la física. */
export function buildScenery(scene: THREE.Scene, data: WorldData): { cones: THREE.InstancedMesh } {
  const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(o)
  const nrm = (k: number) => new THREE.Vector2(k, k)
  const asphalt = asphaltTextures(), gravel = gravelTextures(), grass = grassTextures(), paving = pavingTextures()
  const mats: Record<string, THREE.Material> = {
    calzada: std({ ...asphalt, vertexColors: true, normalScale: nrm(0.55), roughness: 1, envMapIntensity: 0.8 }),
    arcen: std({ ...gravel, vertexColors: true, roughness: 1 }),
    cuneta: std({ ...grass, vertexColors: true, roughness: 1, normalScale: nrm(0.8), envMapIntensity: 0.75 }),
    acera: std({ ...paving, vertexColors: true, roughness: 0.9 }),
  }
  mats.terreno = mats.cuneta
  for (const m of data.ground) {
    const mesh = new THREE.Mesh(toGeometry(m), mats[m.name])
    mesh.name = m.name
    mesh.receiveShadow = true
    scene.add(mesh)
  }
  const marks = new THREE.Mesh(toGeometry(data.markings), std({
    color: 0xc9c9c2, vertexColors: true, roughness: 0.75, normalMap: asphalt.normalMap, normalScale: nrm(0.35),
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6,
  }))
  marks.receiveShadow = true
  scene.add(marks)

  // Isla de la rotonda.
  const r = data.track.roundabout
  const curb = new THREE.Mesh(new THREE.CylinderGeometry(ROUNDABOUT.island, ROUNDABOUT.island, 0.5, 72), std({ color: 0x9b978e, roughness: 0.9 }))
  curb.position.set(r.x, r.y - 0.11, r.z)
  const mound = new THREE.Mesh(new THREE.SphereGeometry(ROUNDABOUT.island - 0.3, 48, 12, 0, Math.PI * 2, 0, Math.PI / 2), std({ ...grass, roughness: 1 }))
  ;(grass.map as THREE.Texture).needsUpdate = true
  mound.scale.y = 0.1
  mound.position.set(r.x, r.y + 0.1, r.z)
  for (const m of [curb, mound]) {
    m.receiveShadow = true
    scene.add(m)
  }

  addHouses(scene, data.houses)
  addTrees(scene, data.trees)

  // Biondas y postes.
  const steel = std({ color: 0x9ea3a6, metalness: 0.75, roughness: 0.45, side: THREE.DoubleSide })
  const sideOf = (x: { x: number; z: number; heading: number }) => {
    const p = data.index.nearest(x.x, x.z, 20)!.point
    return Math.sign((x.x - p.x) * Math.sin(p.heading) + (x.z - p.z) * Math.cos(p.heading))
  }
  scene.add(instances(railGeometry(), steel, data.rails.length, (o, i) => {
    const q = data.rails[i]
    o.position.set(q.x, q.y, q.z)
    o.rotation.set(0, q.heading, Math.atan(q.grade))
    o.scale.set(q.length, 1, -sideOf(q))
  }))
  scene.add(instances(new THREE.BoxGeometry(0.1, 1.1, 0.1).translate(0, 0.15, 0), steel, data.rails.length, (o, i) => {
    const q = data.rails[i]
    const s = sideOf(q) * 0.08
    o.position.set(q.x + Math.sin(q.heading) * s, q.y, q.z + Math.cos(q.heading) * s)
    o.rotation.y = q.heading
  }))

  // Hitos de arista: blancos con franja negra y catadióptrico.
  const colored = (g: THREE.BufferGeometry, hex: number) => {
    const c = new THREE.Color(hex), n = g.attributes.position.count
    g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [c.r, c.g, c.b]).flat(), 3))
    return g
  }
  const post = mergeGeometries([
    colored(new THREE.BoxGeometry(0.05, 1.15, 0.13).translate(0, 0.42, 0), 0xe8e8e2),
    colored(new THREE.BoxGeometry(0.055, 0.2, 0.135).translate(0, 0.83, 0), 0x17181a),
    colored(new THREE.BoxGeometry(0.06, 0.13, 0.05).translate(0, 0.83, 0), 0xd99a2b),
  ])
  scene.add(instances(post, std({ vertexColors: true, roughness: 0.6 }), data.posts.length, (o, i) => {
    const q = data.posts[i]
    o.position.set(q.x, q.y - 0.05, q.z)
    o.rotation.y = q.heading
  }))

  // Marcas de 100 m.
  const plate = new THREE.PlaneGeometry(0.9, 0.45)
  for (const b of data.boards) {
    const mesh = new THREE.Mesh(plate, std({ map: numberTexture(String(b.metres)), roughness: 0.6, side: THREE.DoubleSide }))
    mesh.position.set(b.x, b.y + 1.25, b.z)
    mesh.rotation.y = b.heading - Math.PI / 2
    scene.add(mesh)
  }
  scene.add(instances(new THREE.CylinderGeometry(0.03, 0.03, 1.7, 8).translate(0, 0.6, 0), steel, data.boards.length, (o, i) => {
    const b = data.boards[i]
    o.position.set(b.x + 0.04, b.y, b.z)
  }))

  // Conos.
  const cone = mergeGeometries([
    colored(new THREE.BoxGeometry(0.36, 0.04, 0.36).translate(0, 0.02, 0), 0x2a2a2a),
    colored(new THREE.CylinderGeometry(0.095, 0.13, 0.13, 20).translate(0, 0.105, 0), 0xd8481b),
    colored(new THREE.CylinderGeometry(0.058, 0.095, 0.14, 20).translate(0, 0.24, 0), 0xf0f0ea),
    colored(new THREE.CylinderGeometry(0.02, 0.058, 0.2, 20).translate(0, 0.41, 0), 0xd8481b),
  ])
  const cones = instances(cone, std({ vertexColors: true, roughness: 0.55 }), data.cones.length, (o, i) => {
    const c = data.cones[i]
    o.position.set(c.x, c.y, c.z)
  })
  cones.frustumCulled = false
  cones.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  scene.add(cones)
  return { cones }
}
