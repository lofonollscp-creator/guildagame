// Conduce el juego compilado en un navegador, con teclas de verdad, y guarda capturas.
// Necesita Playwright: si no está, `npm i --no-save playwright && npx playwright install chromium`.
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { preview } from 'vite'

const { chromium } = createRequire(import.meta.url)('playwright')
mkdirSync('test-results', { recursive: true })
const server = await preview({ preview: { port: 4517, strictPort: true }, logLevel: 'error' })
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const problems = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok   ' : 'FALLO'} ${name} ${detail}`)
  if (!ok) problems.push(name)
}
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  page.on('console', (m) => {
    // Avisos del controlador gráfico por software al hacer capturas: no son del juego.
    if (['error', 'warning'].includes(m.type()) && !/GPU stall/.test(m.text())) problems.push(`consola: ${m.text()}`)
  })
  page.on('pageerror', (e) => problems.push(`excepción: ${e.message}`))
  await page.goto('http://localhost:4517/guildagame/?prueba&mundo=pista')
  await page.waitForFunction(() => window.__juego, null, { timeout: 60_000 })
  const read = () => page.evaluate(() => {
    const { car, driver, rig } = window.__juego
    const t = car.body.translation(), q = car.body.rotation()
    return {
      x: t.x, y: t.y, z: t.z, kmh: car.speed * 3.6, gear: car.gearbox.gear, auto: car.gearbox.automatic, rpm: car.rpm, cruise: driver.cruise, view: rig.view,
      steer: car.steerAngle, yaw: Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)),
    }
  })
  // El navegador de pruebas dibuja despacio: las teclas son reales, pero el tiempo lo lleva la física.
  const hold = async (keys, seconds) => {
    for (const k of keys) await page.keyboard.down(k)
    await page.evaluate((s) => window.__juego.advance(s), seconds)
    for (const k of keys) await page.keyboard.up(k)
  }
  const shot = async (name) => {
    await page.waitForTimeout(250)
    await page.screenshot({ path: `test-results/${name}.png` })
  }

  await shot('0-inicio')
  await page.locator('.overlay').click()
  const a = await read()
  await hold([], 3)
  const b = await read()
  check('parado, no se mueve', Math.hypot(a.x - b.x, a.z - b.z) < 0.01, `${(Math.hypot(a.x - b.x, a.z - b.z) * 1000).toFixed(2)} mm`)

  await hold(['w'], 8)
  const c = await read()
  check('acelera', c.kmh > 60 && c.kmh < 100, `${c.kmh.toFixed(0)} km/h en ${c.gear}.ª`)
  await shot('1-acelerando')

  await hold(['d'], 0.6)
  const d = await read()
  check('gira a la derecha', d.yaw < c.yaw - 0.02, `${((d.yaw - c.yaw) * 57.3).toFixed(1)}°`)
  await hold(['a'], 0.8)
  check('gira a la izquierda', (await read()).yaw > d.yaw)

  await page.keyboard.press('n')
  check('control de crucero', (await read()).cruise !== null)
  await hold(['s'], 6)
  const e = await read()
  check('frena y sigue frenado', Math.abs(e.kmh) < 0.5 && e.gear >= 1, `${e.kmh.toFixed(2)} km/h`)
  check('el freno quita el crucero', e.cruise === null)
  await hold(['s'], 3)
  const f = await read()
  check('al volver a pisar el freno, marcha atrás', f.kmh < -3 && f.gear === -1, `${f.kmh.toFixed(0)} km/h`)
  await shot('2-marcha-atras')

  await page.keyboard.press('r')
  const g = await read()
  check('recoloca en su carril', Math.abs(g.kmh) < 0.1 && Math.abs(g.z - 1.75) < 0.05)

  await page.keyboard.press('g')
  await hold(['w'], 3)
  await page.keyboard.press('x')
  await hold(['w'], 1)
  check('cambio manual con X', (await read()).gear === 2)
  await hold(['s'], 1.2) // a más velocidad, la protección del motor no deja reducir
  await page.keyboard.press('z')
  await hold([], 0.5)
  check('reduce con Z', (await read()).gear === 1)
  await page.keyboard.press('g')

  await page.keyboard.press('c')
  check('cámara exterior', (await read()).view === 'seguimiento')
  await shot('3-exterior')
  await page.keyboard.press('1')
  await page.keyboard.press('F3')
  check('panel F3', await page.locator('.debug').isVisible())
  await page.waitForTimeout(300)
  const torque = page.locator('.debug input[type=range]').first()
  await torque.fill('1.5')
  check('el deslizador cambia el par', (await page.evaluate(() => window.__juego.car.spec.engine.torqueScale)) === 1.5)
  await page.getByRole('button', { name: 'Restaurar' }).click()
  check('restaurar', (await page.evaluate(() => window.__juego.car.spec.engine.torqueScale)) === 1)
  await shot('4-panel')
  const on = await page.evaluate(() => window.__juego.stats())
  console.log('      con retrovisor:', JSON.stringify(on))
  check('menos de 600 llamadas y 2 M de triángulos', on.calls < 600 && on.triangles < 2e6, `${on.calls}, ${on.triangles}`)
  await page.keyboard.press('F3')

  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  check('al perder el foco, pausa', await page.locator('.overlay').isVisible())
  await page.keyboard.press('Escape')
  check('Esc reanuda', !(await page.locator('.overlay').isVisible()))

  for (const [name, s] of [['5-montana', 2050], ['6-horquilla', 2255], ['7-subida', 2800], ['8-pueblo', 3700], ['9-rotonda', 3952]]) {
    await page.evaluate((v) => window.__juego.recolocate(v), s)
    await shot(name)
  }
} finally {
  await browser.close()
  await server.close()
}
if (problems.length) {
  console.error(`\n${problems.length} problema(s):\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log('\nTodo correcto.')
process.exit(0)
