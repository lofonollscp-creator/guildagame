import * as THREE from 'three'
import { Sky } from 'three/addons/objects/Sky.js'
import { clamp, lerp, noise2, smoothstep } from '../core/math'

/** Hacia el sol: tarde de otoño, desde el suroeste. */
export const SUN = new THREE.Vector3(-0.62, 0.6, 0.55).normalize()
const SHADOW_HALF = 48
const SHADOW_SIZE = 2048

/** Cielo procedural, luz ambiental derivada de él, sol con sombras y niebla. */
export class Environment {
  readonly sun = new THREE.DirectionalLight(0xffe9cf, 4.6)
  private sky = new Sky()
  private right = new THREE.Vector3()
  private upv = new THREE.Vector3()
  private anchor = new THREE.Vector3()

  constructor(private scene: THREE.Scene, renderer: THREE.WebGLRenderer, inventedMountains: boolean) {
    const u = this.sky.material.uniforms
    u.rayleigh.value = 1.3
    u.mieCoefficient.value = 0.004
    u.mieDirectionalG.value = 0.8
    u.cloudCoverage.value = 0.42
    u.cloudDensity.value = 0.45
    u.sunPosition.value.copy(SUN)
    this.sky.scale.setScalar(8000)
    this.sky.frustumCulled = false
    this.sky.renderOrder = 2

    // Luz ambiental: se captura el cielo, sin el disco solar, con un suelo debajo.
    const envScene = new THREE.Scene()
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(900, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 0.105, 0.07) }),
    )
    ground.position.y = -12
    envScene.add(this.sky, ground)
    u.showSunDisc.value = 0
    const pmrem = new THREE.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(envScene, 0, 1, 10000).texture
    pmrem.dispose()
    // El cielo viene en unidades propias: se escala para que mande el sol, como en un día claro.
    scene.environmentIntensity = 0.34
    u.showSunDisc.value = 1
    scene.add(this.sky)
    scene.fog = new THREE.FogExp2(0x9fb6c9, 0.00016)

    this.sun.castShadow = true
    this.sun.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE)
    const cam = this.sun.shadow.camera
    cam.left = cam.bottom = -SHADOW_HALF
    cam.right = cam.top = SHADOW_HALF
    cam.near = 10
    cam.far = 320
    this.sun.shadow.bias = -0.0002
    this.sun.shadow.normalBias = 0.035
    scene.add(this.sun, this.sun.target)
    this.right.crossVectors(new THREE.Vector3(0, 1, 0), SUN).normalize()
    this.upv.crossVectors(SUN, this.right)
    if (inventedMountains) scene.add(buildMountains())
  }

  /** La sombra acompaña al coche, a saltos de un texel para que los bordes no bailen. */
  follow(p: THREE.Vector3, forward: THREE.Vector3): void {
    const texel = (SHADOW_HALF * 2) / SHADOW_SIZE
    this.anchor.copy(p).addScaledVector(forward, SHADOW_HALF * 0.6)
    const r = this.anchor.dot(this.right), u = this.anchor.dot(this.upv)
    this.anchor.addScaledVector(this.right, Math.round(r / texel) * texel - r)
    this.anchor.addScaledVector(this.upv, Math.round(u / texel) * texel - u)
    this.sun.target.position.copy(this.anchor)
    this.sun.position.copy(this.anchor).addScaledVector(SUN, 160)
  }

  get fog() { return this.scene.fog as THREE.FogExp2 }
}

/** Montañas lejanas: solo silueta, alrededor de la pista. */
function buildMountains(): THREE.Mesh {
  const A = 420, R = 44
  const pos: number[] = [], col: number[] = [], idx: number[] = []
  const c = new THREE.Color()
  const forest = new THREE.Color(0x2e3a26), meadow = new THREE.Color(0x5d6440), rock = new THREE.Color(0x6e6c69), snow = new THREE.Color(0xe4e9ee)
  for (let i = 0; i <= A; i++) for (let j = 0; j <= R; j++) {
    const a = ((i % A) / A) * Math.PI * 2, t = j / R
    const rad = lerp(1500, 6200, t ** 1.25)
    const x = Math.cos(a) * rad, z = Math.sin(a) * rad
    // Más altas al norte y al sur; el valle se abre hacia el este y el oeste.
    const wall = 0.3 + 0.7 * Math.abs(Math.sin(a)) ** 1.3
    const ridged = (s: number, o: number) => 1 - Math.abs(noise2(x / s + o, z / s + o))
    const shape = ridged(1500, 3) * 0.5 + ridged(620, 8) * 0.3 + ridged(240, 1) * 0.13 + ridged(110, 5) * 0.07
    const h = -14 + smoothstep(0.02, 0.72, t) * wall * (shape * 1750 - 330)
    pos.push(x + 870, h, z - 250)
    const k = noise2(x / 130, z / 130) * 90
    c.copy(forest).lerp(meadow, clamp(noise2(x / 330, z / 330) + 0.15, 0, 1) * 0.7)
    c.lerp(rock, smoothstep(520, 760, h + k)).lerp(snow, smoothstep(860, 1010, h + k))
    col.push(c.r, c.g, c.b)
  }
  const C = R + 1
  for (let i = 0; i < A; i++) for (let j = 0; j < R; j++) {
    const a = i * C + j, b = a + 1, d = a + C, e = d + 1
    idx.push(a, d, b, b, d, e)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, envMapIntensity: 0.7 }))
  m.name = 'montañas'
  return m
}
