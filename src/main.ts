import RAPIER from '@dimforge/rapier3d-compat'
import * as THREE from 'three'
import config from './config.json'
import { InputManager, type Action } from './core/input'
import { KMH } from './core/math'
import { Simulation, TICK } from './core/simulation'
import './style.css'
import { DebugPanel } from './ui/debugPanel'
import { Hud } from './ui/hud'
import { MapScreen } from './ui/mapScreen'
import { loadSpec } from './vehicle/spec'
import type { Pose } from './vehicle/vehicle'
import { CameraRig } from './view/cameras'
import { buildExterior } from './view/carExterior'
import { Interior } from './view/interior'
import { RearMirror } from './view/mirror'
import { Environment } from './world/sky'
import { loadWorld } from './world/worlds'

document.title = config.name
const canvas = document.querySelector<HTMLCanvasElement>('#game')!
const ui = document.querySelector<HTMLElement>('#ui')!
const query = new URLSearchParams(location.search)
const hud = new Hud(ui, config.name, query)

async function start() {
  // Deja pintar el aviso de carga antes del trabajo pesado.
  await new Promise((r) => setTimeout(r, 30))
  const [world] = await Promise.all([loadWorld(query, (a, b) => hud.progress(a, b)), RAPIER.init()])

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
  renderer.toneMapping = THREE.AgXToneMapping
  renderer.toneMappingExposure = 0.9
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  renderer.info.autoReset = false
  let resolution = Math.min(devicePixelRatio, 1.5)

  const scene = new THREE.Scene()
  const environment = new Environment(scene, renderer, !world.real)
  const { cones: coneMesh, time: waterTime } = await world.scenery(scene)

  const spec = loadSpec()
  let cones: RAPIER.RigidBody[] = []
  const sim = new Simulation(spec, world.start, (w, surfaces) => {
    cones = world.colliders(w, surfaces)
  })
  const { car, driver } = sim

  // Coche visible.
  const mirror = new RearMirror()
  const carRoot = new THREE.Group()
  const exterior = buildExterior(spec)
  const interior = new Interior(mirror.target.texture)
  carRoot.add(exterior.shell, exterior.shadow, exterior.bonnet, interior.group, ...exterior.wheels)
  scene.add(carRoot)
  const beams = [-0.6, 0.6].map((x) => {
    const s = new THREE.SpotLight(0xfff1dc, 0, 90, 0.5, 0.6, 1.6)
    s.position.set(x, 0.68, -2)
    s.target.position.set(x * 1.4, -0.3, -24)
    carRoot.add(s, s.target)
    return s
  })

  const rig = new CameraRig(innerWidth / innerHeight)
  const applyView = () => {
    const inside = rig.view === 'interior'
    exterior.shell.visible = !inside
    exterior.bonnet.visible = inside
    exterior.shadow.visible = inside
    interior.group.visible = true
    interior.mirrorGlass.visible = inside
  }

  const m4 = new THREE.Matrix4(), cq = new THREE.Quaternion(), cv = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1)
  const fwd = new THREE.Vector3()
  let paused = true, started = false, lights = false, travelling = false
  let signal: -1 | 0 | 1 = 0, signalTurned = false
  const setPaused = (p: boolean) => {
    paused = p
    if (started) hud.showPause(p)
    if (p && document.pointerLockElement) document.exitPointerLock()
  }
  const noseHeading = () => {
    fwd.set(0, 0, -1).applyQuaternion(cq.copy(car.body.rotation()))
    return Math.atan2(-fwd.z, fwd.x)
  }
  const place = (pose: Pose) => {
    car.reset(pose)
    driver.reset()
    input.centre()
    rig.snap()
    copyPose(prev)
    copyPose(cur)
  }
  /** Vuelve al carril derecho en el punto más cercano, en el sentido en que iba el coche. */
  const recolocate = () => {
    const p = car.body.translation(), pose = world.recolocate(p.x, p.z, noseHeading())
    if (pose) place(pose)
  }
  /** Lleva el coche a otro punto del mapa. */
  const travel = async (x: number, z: number, rumbo: number) => {
    if (!world.map || travelling) return
    travelling = true
    hud.showTravel(true)
    try {
      place(await world.map.travel(x, z, rumbo, (a, b) => hud.progress(a, b)))
    } catch (e) {
      console.error(e)
    } finally {
      travelling = false
      hud.showTravel(false)
      if (started) setPaused(false)
    }
  }
  const mapScreen = new MapScreen(ui, (x, z, rumbo) => void travel(x, z, rumbo), (open) => {
    if (open) { beforeMap = paused; paused = true } else if (!travelling) paused = beforeMap
  })
  let beforeMap = false
  if (world.map) await mapScreen.load()

  const actions: Partial<Record<Action, () => void>> = {
    gearUp: () => car.gearbox.automatic || car.gearbox.shift(1, car.speed),
    gearDown: () => car.gearbox.automatic || car.gearbox.shift(-1, car.speed),
    automatic: () => {
      car.gearbox.automatic = !car.gearbox.automatic
      panel.sync()
    },
    cruise: () => driver.toggleCruise(),
    signalLeft: () => { signal = signal === 1 ? 0 : 1; signalTurned = false },
    signalRight: () => { signal = signal === -1 ? 0 : -1; signalTurned = false },
    lights: () => { lights = !lights },
    engine: () => {
      car.engineOn = !car.engineOn
      if (car.engineOn) car.engineOmega = (spec.engine.idleRpm * 0.9 * Math.PI) / 30
    },
    camera: () => { rig.toggle(); applyView() },
    view1: () => { rig.set('interior'); applyView() },
    view2: () => { rig.set('seguimiento'); applyView() },
    reset: () => recolocate(),
  }
  const input = new InputManager(canvas, (a) => {
    if (a === 'debug') panel.toggle()
    else if (a === 'map') { if (started && !travelling) mapScreen.toggle() }
    else if (mapScreen.open || travelling) return
    else if (a === 'pause') {
      // Algunos navegadores envían Esc además de soltar el ratón: no debe reanudar lo que acaba de pausar.
      if (!started) begin()
      else if (performance.now() - unlockedAt > 300) setPaused(!paused)
    }
    else if (!paused) actions[a]?.()
  }, (dx, dy) => { if (!paused) rig.look(dx, dy) })

  const lock = () => {
    // Algunos navegadores lo rechazan; se puede seguir mirando arrastrando el ratón.
    try { void Promise.resolve(canvas.requestPointerLock()).catch(() => {}) } catch { /* sin captura */ }
  }
  const begin = () => {
    started = true
    setPaused(false)
    canvas.focus()
  }
  hud.overlayElement.addEventListener('click', () => { begin(); if (!panel.open) lock() })
  canvas.addEventListener('click', () => { if (started && !paused && !panel.open && !document.pointerLockElement) lock() })
  let wasLocked = false, unlockedAt = -1e9
  document.addEventListener('pointerlockchange', () => {
    const now = document.pointerLockElement === canvas
    // Con el ratón capturado, el navegador se queda con Esc: salir de la captura es pausar.
    if (wasLocked && !now && !paused && !panel.open && !mapScreen.open) setPaused(true)
    if (wasLocked && !now) unlockedAt = performance.now()
    wasLocked = now
  })
  addEventListener('blur', () => { if (started && !paused && !travelling) setPaused(true) })
  addEventListener('keydown', (e) => { if (e.code === 'F3' && document.pointerLockElement) document.exitPointerLock() })

  const resize = () => {
    renderer.setPixelRatio(resolution)
    renderer.setSize(innerWidth, innerHeight, false)
    rig.camera.aspect = innerWidth / innerHeight
    rig.camera.updateProjectionMatrix()
  }
  const panel = new DebugPanel(ui, car, loadSpec(), {
    fov: { get: () => rig.fov, set: (v) => (rig.fov = v) },
    resolution: { get: () => resolution, set: (v) => { resolution = v; resize() } },
    automatic: { get: () => car.gearbox.automatic, set: (v) => (car.gearbox.automatic = v) },
    mirror: { get: () => mirror.enabled, set: (v) => (mirror.enabled = v) },
    mouseSteer: { get: () => input.mouseSteer, set: (v) => (input.mouseSteer = v) },
  })
  addEventListener('resize', resize)
  resize()
  applyView()

  // Interpolación entre los dos últimos pasos de física.
  interface Snapshot { p: THREE.Vector3; q: THREE.Quaternion; len: number[]; angle: number[]; steer: number[] }
  const snapshot = (): Snapshot => ({ p: new THREE.Vector3(), q: new THREE.Quaternion(), len: [0, 0, 0, 0], angle: [0, 0, 0, 0], steer: [0, 0, 0, 0] })
  const copyPose = (s: Snapshot) => {
    const p = car.body.translation(), q = car.body.rotation()
    s.p.set(p.x, p.y, p.z)
    s.q.set(q.x, q.y, q.z, q.w)
    car.wheels.forEach((w, i) => { s.len[i] = w.length; s.angle[i] = w.angle; s.steer[i] = w.steer })
  }
  let prev = snapshot(), cur = snapshot()
  copyPose(prev)
  copyPose(cur)

  const wheelX = [-1, 1, -1, 1].map((k) => (k * spec.track) / 2)
  const wheelZ = [-1, -1, 1, 1].map((k) => (k * spec.wheelbase) / 2)
  const gearName = () => {
    const g = car.gearbox
    if (g.gear < 0) return 'R'
    if (g.gear === 0) return 'N'
    return String(g.gear)
  }

  let ticks = 0
  const tick = () => {
    const swap = prev
    prev = cur
    cur = swap
    sim.tick()
    copyPose(cur)
    // El intermitente se apaga solo al enderezar el volante después de girar.
    if (signal !== 0) {
      const turned = car.controls.steer * signal
      if (turned > 0.45) signalTurned = true
      else if (signalTurned && turned < 0.1) signal = 0
    }
    if (++ticks % 30 === 0) {
      const p = car.body.translation()
      if (world.lost(p.x, p.y, p.z)) recolocate()
    }
  }

  let acc = 0, last = performance.now() / 1000, fps = 60, worst = 0, worstShown = 0, worstAt = 0
  let odo = '', calls = 0, triangles = 0

  const vel = new THREE.Vector3()
  /** El mapa se carga alrededor del coche y, de vez en cuando, cambia el origen de coordenadas. */
  const follow = () => {
    if (!world.map) return
    const v = car.body.linvel(), t = car.body.translation()
    const d = world.map.follow(vel.set(t.x, t.y, t.z), v.x, v.z)
    if (!d) return
    car.shift(d.x, d.z)
    for (const s of [prev, cur]) { s.p.x += d.x; s.p.z += d.z }
    rig.shift(d.x, d.z)
  }

  const draw = (dt: number, now: number, alpha: number) => {
    carRoot.position.lerpVectors(prev.p, cur.p, alpha)
    carRoot.quaternion.slerpQuaternions(prev.q, cur.q, alpha)
    carRoot.updateMatrixWorld(true)
    exterior.wheels.forEach((w, i) => {
      const len = prev.len[i] + (cur.len[i] - prev.len[i]) * alpha
      let da = cur.angle[i] - prev.angle[i]
      if (da > Math.PI) da -= Math.PI * 2
      if (da < -Math.PI) da += Math.PI * 2
      const hz = i < 2 ? spec.suspension.frontHz : spec.suspension.rearHz
      const sag = 9.81 / (2 * Math.PI * hz) ** 2
      w.position.set(wheelX[i], spec.wheelRadius + spec.suspension.restLength - sag - len, wheelZ[i])
      w.rotation.set(0, prev.steer[i] + (cur.steer[i] - prev.steer[i]) * alpha, 0)
      w.children[0].rotation.x = (i % 2 === 0 ? 1 : -1) * (prev.angle[i] + da * alpha)
    })
    cones.forEach((b, i) => {
      const p = b.translation(), q = b.rotation()
      coneMesh?.setMatrixAt(i, m4.compose(cv.set(p.x, p.y, p.z), cq.set(q.x, q.y, q.z, q.w), one))
    })
    if (coneMesh) coneMesh.instanceMatrix.needsUpdate = true
    if (waterTime) waterTime.value = now % 1000

    const blink = now % 0.72 < 0.38
    const left = signal === 1 && blink, right = signal === -1 && blink
    const L = exterior.lamps
    L.head.emissiveIntensity = lights ? 5 : 0.25
    L.tail.emissiveIntensity = car.controls.brake > 0.03 ? 4 : lights ? 1 : 0
    L.left.emissiveIntensity = left ? 4 : 0
    L.right.emissiveIntensity = right ? 4 : 0
    L.reverse.emissiveIntensity = car.gearbox.gear < 0 ? 3 : 0
    for (const b of beams) b.intensity = lights ? 220 : 0

    odo = `${(car.odometer / 1000).toFixed(1)} km`
    interior.update(dt, car, {
      gear: gearName(), cruise: driver.cruise === null ? null : driver.cruise * KMH, lights, left, right,
      handbrake: car.controls.handbrake > 0.05, engine: car.engineOn, abs: car.absActive, stability: car.stabilityActive || car.tractionActive, km: odo,
    })
    hud.update(car, gearName(), rig.view !== 'interior')
    rig.update(dt, carRoot, car)
    fwd.set(0, 0, -1).applyQuaternion(carRoot.quaternion)
    environment.follow(carRoot.position, fwd)

    renderer.info.reset()
    if (rig.view === 'interior') mirror.render(renderer, scene, carRoot)
    renderer.shadowMap.needsUpdate = true
    renderer.render(scene, rig.camera)
    calls = renderer.info.render.calls
    triangles = renderer.info.render.triangles
  }

  const frame = () => {
    const now = performance.now() / 1000
    const dt = Math.min(now - last, 0.25)
    last = now
    input.poll(sim.input, dt, now)
    if (!travelling) follow()
    if (!paused && !travelling) {
      // Si el equipo no llega, el juego va más lento en vez de dar saltos.
      acc = Math.min(acc + dt, TICK * 6)
      while (acc >= TICK) {
        tick()
        acc -= TICK
      }
    }
    draw(paused ? 0 : dt, now, acc / TICK)
    if (world.map) mapScreen.update(world.map.absolute(carRoot.position.x, carRoot.position.z), Math.atan2(-fwd.z, fwd.x))
    fps += (1 / Math.max(dt, 0.001) - fps) * 0.05
    worst = Math.max(worst, dt * 1000)
    if (now > worstAt) { worstShown = worst; worst = 0; worstAt = now + 1 }
    if (panel.open) {
      const p = car.body.translation()
      panel.update(now, {
        fps, worstMs: worstShown, calls, triangles, mirrorMs: mirror.cost, mirrorCalls: mirror.calls,
        mirrorOn: mirror.enabled && rig.view === 'interior', gear: `${gearName()} (${car.gearbox.automatic ? 'A' : 'M'})`,
        trackS: world.along(p.x, p.z),
      })
    }
  }
  for (let i = 0; i < 12; i++) follow()
  renderer.compile(scene, rig.camera)
  renderer.setAnimationLoop(frame)
  hud.ready()

  // Ganchos para las pruebas automáticas en navegador.
  if (query.has('prueba')) {
    Object.assign(window, {
      __juego: {
        scene, car, sim, driver, world, rig, mirror, recolocate, applyView, travel, follow, mapScreen, hud,
        /** Avanza la física sin dibujar, con la entrada que haya en ese momento. */
        advance: (seconds: number) => {
          for (let i = Math.round(seconds / TICK); i > 0; i--) { input.poll(sim.input, TICK, performance.now() / 1000); follow(); tick() }
        },
        stats: () => ({ calls, triangles, fps, mirrorMs: mirror.cost, mirrorCalls: mirror.calls }),
      },
    })
  }
}

start().catch((e: unknown) => {
  console.error(e)
  hud.fail()
})
