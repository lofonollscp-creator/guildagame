import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { CLOSURE_HALF, PARAPET, type Place, type PlaceTree } from './place'
import { addHouses, addTrees, instances, railGeometry, toGeometry } from './scenery'
import { asphaltTextures, grassTextures, gravelTextures } from './textures'

/** Recuadros de las imágenes, en metros locales: oeste, norte, este, sur. Los da `tools/common.py`. */
export interface Extents { cerca: [number, number, number, number]; lejos: [number, number, number, number] }

const loader = new THREE.TextureLoader()
async function picture(url: string, srgb: boolean): Promise<THREE.Texture> {
  const t = await loader.loadAsync(url)
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  t.anisotropy = 8
  return t
}

/** Dibuja el lugar real. Devuelve el reloj del agua. */
export async function buildPlaceScenery(scene: THREE.Scene, p: Place, base: string, ext: Extents): Promise<{ time: { value: number } }> {
  const [near, far, mask, sheet] = await Promise.all([picture(`${base}suelo.jpg`, true), picture(`${base}lejos.jpg`, true), picture(`${base}mascara.jpg`, false), picture(`${base}senales.png`, true)])
  const asphalt = asphaltTextures(), grass = grassTextures(), gravel = gravelTextures()
  const std = (o: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(o)
  const nrm = (k: number) => new THREE.Vector2(k, k)
  const time = { value: 0 }

  // Terreno: la ortofoto da el color; de cerca se le suma detalle de hierba, grava o agua.
  const ground = std({ roughness: 1, envMapIntensity: 0.8 })
  ground.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, {
      uNear: { value: near }, uFar: { value: far }, uMask: { value: mask }, uTime: time,
      uGrass: { value: grass.map }, uGravel: { value: gravel.map }, uGrassN: { value: grass.normalMap }, uGravelN: { value: gravel.normalMap },
      uNearBox: { value: new THREE.Vector4(...ext.cerca) }, uFarBox: { value: new THREE.Vector4(...ext.lejos) },
    })
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = position;')
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vW;
uniform sampler2D uNear, uFar, uMask, uGrass, uGravel, uGrassN, uGravelN;
uniform vec4 uNearBox, uFarBox;
uniform float uTime;
vec3 gMask; float gNear;
vec2 boxUv(vec4 b) { vec2 t = (vW.xz - b.xy) / (b.zw - b.xy); return vec2(t.x, 1.0 - t.y); }`)
      .replace('#include <map_fragment>', `
float dist = length(vViewPosition);
vec2 edge = min(vW.xz - uNearBox.xy, uNearBox.zw - vW.xz);
float inside = smoothstep(4.0, 70.0, min(edge.x, edge.y));
vec2 nuv = boxUv(uNearBox);
vec3 photo = mix(texture2D(uFar, boxUv(uFarBox)).rgb, texture2D(uNear, nuv).rgb, inside);
gMask = texture2D(uMask, nuv).rgb * inside;
gNear = 1.0 - smoothstep(18.0, 130.0, dist);
vec3 gN = inverseTransformDirection(normalize(vNormal), viewMatrix);
// En las paredes la foto aérea se estira: se proyecta el detalle de lado y se añade roca.
float steep = smoothstep(0.3, 0.55, 1.0 - gN.y);
vec2 side = abs(gN.x) > abs(gN.z) ? vW.zy : vW.xy;
vec2 duv = mix(vW.xz, side, step(0.5, steep));
vec3 gr = texture2D(uGrass, duv / 5.0).rgb, gv = texture2D(uGravel, duv / 2.5).rgb;
float crag = texture2D(uGravel, side / 19.0).g * 0.6 + texture2D(uGrass, side / 31.0).g;
vec3 grBig = texture2D(uGrass, vW.xz / 23.0).rgb;
vec3 grAvg = vec3(0.13, 0.145, 0.045), gvAvg = vec3(0.17, 0.155, 0.115);
vec3 soft = mix(photo, grAvg * mix(1.0, 0.62, gMask.b), 0.5);
// La foto trae ruido de color en lo claro: la grava toma sobre todo su luz.
vec3 hard = mix(photo, dot(photo, vec3(0.25, 0.65, 0.1)) * vec3(1.06, 1.0, 0.88), 0.75) * 0.78;
vec3 tone = mix(soft, hard, gMask.g);
vec3 detail = mix(mix(gr, grBig, 0.35) / grAvg, vec3(gv.g / gvAvg.g), gMask.g);
vec3 c = mix(photo, tone * clamp(detail, 0.25, 2.2), gNear);
vec3 rock = mix(vec3(0.085, 0.088, 0.07), vec3(0.21, 0.2, 0.17), smoothstep(0.1, 0.42, crag)) * clamp(gv / gvAvg, 0.5, 1.6);
c = mix(c, mix(rock, c * 1.2, 0.45), steep * (1.0 - smoothstep(200.0, 700.0, dist)) * inside);
c = mix(c, mix(photo, vec3(0.016, 0.05, 0.05), 0.55), gMask.r);
diffuseColor.rgb *= c;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.09, smoothstep(0.4, 0.8, gMask.r));')
      // En un valle cerrado el río refleja ladera, no el cielo abierto.
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nfloat shine = smoothstep(0.4, 0.8, gMask.r);\nreflectedLight.indirectSpecular *= shine * 0.3;\nreflectedLight.directSpecular *= mix(0.15, 1.0, shine);')
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
vec3 nw = inverseTransformDirection(normal, viewMatrix);
vec3 tn = mix(texture2D(uGrassN, vW.xz / 5.0).xyz, texture2D(uGravelN, vW.xz / 2.5).xyz, gMask.g) * 2.0 - 1.0;
vec3 w1 = texture2D(uGrassN, vW.xz / 9.0 + vec2(0.0, -uTime * 0.11)).xyz * 2.0 - 1.0;
vec3 w2 = texture2D(uGrassN, vW.zx / 14.0 + vec2(uTime * 0.05, 0.0)).xyz * 2.0 - 1.0;
float wet = smoothstep(0.4, 0.8, gMask.r);
vec2 bump = mix(tn.xy * 0.7 * gNear, (w1.xy + w2.xy) * 0.09 * (1.0 - smoothstep(60.0, 400.0, length(vViewPosition))), wet);
nw = normalize(mix(nw, vec3(0.0, 1.0, 0.0), wet * 0.8) + vec3(bump.x, 0.0, -bump.y));
normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);`)
  }
  // El relieve lejano solo necesita la foto: sin detalle cuesta mucho menos.
  const distant = std({ roughness: 1, envMapIntensity: 0.8 })
  distant.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uFar: { value: far }, uFarBox: { value: new THREE.Vector4(...ext.lejos) } })
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFar;\nuniform vec4 uFarBox;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFar = (position.xz - uFarBox.xy) / (uFarBox.zw - uFarBox.xy);\nvFar.y = 1.0 - vFar.y;')
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFar;\nuniform sampler2D uFar;')
      .replace('#include <map_fragment>', 'diffuseColor.rgb *= texture2D(uFar, vFar).rgb;')
  }
  const whole = new THREE.BufferGeometry()
  whole.setAttribute('position', new THREE.BufferAttribute(p.terrain.positions, 3))
  whole.setIndex(new THREE.BufferAttribute(p.terrain.indices, 1))
  whole.computeVertexNormals()
  const v = new THREE.Vector3(), box = new THREE.Box3()
  for (const c of p.terrain.chunks) {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', whole.attributes.position)
    g.setAttribute('normal', whole.attributes.normal)
    const idx = p.terrain.indices.slice(c.first * 3, (c.first + c.count) * 3)
    g.setIndex(new THREE.BufferAttribute(idx, 1))
    box.makeEmpty()
    for (const i of idx) box.expandByPoint(v.fromArray(p.terrain.positions, i * 3))
    g.boundingBox = box.clone()
    g.boundingSphere = box.getBoundingSphere(new THREE.Sphere())
    const mesh = new THREE.Mesh(g, c.far ? distant : ground)
    mesh.name = 'terreno'
    mesh.receiveShadow = !c.far
    // Después de coche, árboles y calzada: lo que tapan no se calcula.
    mesh.renderOrder = 1
    scene.add(mesh)
  }

  const add = (m: THREE.Mesh, cast = false) => {
    m.receiveShadow = true
    m.castShadow = cast
    scene.add(m)
  }
  add(new THREE.Mesh(toGeometry(p.asphalt), std({ ...asphalt, vertexColors: true, normalScale: nrm(0.55), roughness: 1, envMapIntensity: 0.8 })))
  add(new THREE.Mesh(toGeometry(p.markings), std({
    color: 0xd2d2cb, vertexColors: true, roughness: 0.75, normalMap: asphalt.normalMap, normalScale: nrm(0.35),
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6,
  })))
  const slab = std({ color: 0xb8b2a6, ...gravel, normalScale: nrm(0.25), vertexColors: true, roughness: 0.95 })
  add(new THREE.Mesh(toGeometry(p.concrete), slab), true)
  scene.add(instances(new THREE.BoxGeometry(1, PARAPET.height, PARAPET.width).translate(0, PARAPET.height / 2, 0), std({ color: 0x9c978c, roughness: 0.95 }), p.parapets.length, (o, i) => {
    const q = p.parapets[i]
    o.position.set(q.x, q.y, q.z)
    o.rotation.set(0, q.heading, Math.atan(q.grade))
    o.scale.x = q.length
  }))

  const steel = std({ color: 0x9ea3a6, metalness: 0.75, roughness: 0.45, side: THREE.DoubleSide })
  scene.add(instances(railGeometry(), steel, p.rails.length, (o, i) => {
    const q = p.rails[i]
    o.position.set(q.x, q.y, q.z)
    o.rotation.set(0, q.heading, Math.atan(q.grade))
    o.scale.set(q.length, 1, -q.side)
  }))
  scene.add(instances(new THREE.BoxGeometry(0.1, 1.1, 0.1).translate(0, 0.15, 0), steel, p.rails.length, (o, i) => {
    const q = p.rails[i], k = q.side * 0.08
    o.position.set(q.x + Math.sin(q.heading) * k, q.y, q.z + Math.cos(q.heading) * k)
    o.rotation.y = q.heading
  }))

  addHouses(scene, p.houses)
  // El color de cada copa sale de la ortofoto; se compensa el tono propio del dibujo del árbol.
  const { clamp } = THREE.MathUtils
  addTrees(scene, p.trees, (t, c) => {
    const [r, g, b] = (t as PlaceTree).rgb, l = (r + g + b) / 3 + 1
    // La sombra de la foto no es color: se usa a medias la luz y, del tono, solo cuánto amarillea.
    const light = clamp(0.62 + l / 190, 0.68, 1.25), warm = clamp((r - b) / l, -0.1, 0.5)
    c.setRGB(light * (0.82 + warm * 0.75), light * clamp(0.9 + (g - r) / l * 0.3, 0.85, 1.05), light * (0.8 - warm * 0.5))
  })

  addSigns(scene, p, sheet)

  // Más allá del relieve cargado, la bruma cierra el horizonte de los valles abiertos.
  const haze = new THREE.Mesh(new THREE.CylinderGeometry(11500, 11500, 900, 48, 1, true).translate(0, -430, 0), new THREE.MeshBasicMaterial({ color: 0x9fb6c9, side: THREE.BackSide }))
  scene.add(haze)

  // Cierres de obra en los dos extremos: barreras de hormigón alternas.
  const jersey = new THREE.Shape([[-0.3, 0], [0.3, 0], [0.3, 0.08], [0.14, 0.32], [0.09, 0.9], [-0.09, 0.9], [-0.14, 0.32], [-0.3, 0.08]].map(([x, y]) => new THREE.Vector2(x, y)))
  const L = (CLOSURE_HALF * 2) / 5
  const piece = mergeGeometries([new THREE.ExtrudeGeometry(jersey, { depth: L - 0.06, bevelEnabled: false }).translate(0, 0, -L / 2 + 0.03)])
  for (const [k, color] of [[0, 0xb9382a], [1, 0xe6e4dd]] as const) {
    const places = p.closures.flatMap((c) => [0, 1, 2, 3, 4].filter((i) => i % 2 === k).map((i) => ({ c, d: (i - 2) * L })))
    scene.add(instances(piece, std({ color, roughness: 0.7 }), places.length, (o, i) => {
      const { c, d } = places[i]
      o.position.set(c.x + Math.sin(c.heading) * d, c.y, c.z + Math.cos(c.heading) * d)
      o.rotation.y = c.heading
    }))
  }
  return { time }
}

/** Placas de una sola lámina, con el dorso gris, sobre postes galvanizados. */
function addSigns(scene: THREE.Scene, p: Place, sheet: THREE.Texture): void {
  sheet.anisotropy = 16
  const [W, H] = p.signFile.lamina
  const plates: THREE.BufferGeometry[] = [], posts: THREE.Matrix4[] = []
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0)
  for (const s of p.signs) {
    m.compose(new THREE.Vector3(s.x, s.y + s.height, s.z), q.setFromAxisAngle(up, s.yaw), new THREE.Vector3(1, 1, 1))
    const top = Math.max(...s.plates.map(([, h, y]) => y + h)), width = Math.max(...s.plates.map(([w]) => w))
    for (const [w, h, y, key] of s.plates) for (const back of [0, 1]) {
      const [bx, by, bw, bh] = p.signFile.recuadros[key][back && !s.both ? 1 : 0]
      const g = new THREE.PlaneGeometry(w, h)
      const uv = g.attributes.uv as THREE.BufferAttribute
      for (let i = 0; i < 4; i++) uv.setXY(i, (bx + uv.getX(i) * bw) / W, 1 - (by + (1 - uv.getY(i)) * bh) / H)
      if (back) g.rotateY(Math.PI)
      plates.push(g.translate(0, y + h / 2, back ? -0.045 : 0.045).applyMatrix4(m))
    }
    // Dos postes en las placas anchas; bajan bajo tierra por si hay talud.
    for (const x of width > 1 ? [-width * 0.3, width * 0.3] : [0]) {
      const len = s.height + top - 0.05 + 2.5
      posts.push(new THREE.Matrix4().makeScale(1, len, 1).premultiply(new THREE.Matrix4().makeTranslation(x, top - 0.05 - len / 2, 0)).premultiply(m))
    }
  }
  const mesh = new THREE.Mesh(mergeGeometries(plates), new THREE.MeshStandardMaterial({ map: sheet, alphaTest: 0.5, roughness: 0.55 }))
  mesh.castShadow = mesh.receiveShadow = true
  scene.add(mesh)
  const steel = new THREE.InstancedMesh(new THREE.BoxGeometry(0.08, 1, 0.04), new THREE.MeshStandardMaterial({ color: 0x9ea3a6, metalness: 0.6, roughness: 0.5 }), posts.length)
  posts.forEach((x, i) => steel.setMatrixAt(i, x))
  steel.castShadow = true
  scene.add(steel)
  // Cabina de radar: se sabe dónde está; la forma es genérica.
  for (const r of p.radars) {
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.6, 1.8, 0.6), new THREE.MeshStandardMaterial({ color: 0x8d9290, roughness: 0.7 }))
    box.position.set(r.x, r.y + 0.9, r.z)
    box.rotation.y = r.heading
    box.castShadow = box.receiveShadow = true
    scene.add(box)
  }
}
