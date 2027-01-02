// Recorre Pont de Rei en un navegador: carga, sentidos, créditos, dibujo y capturas.
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { preview } from 'vite'

const { chromium } = createRequire(import.meta.url)('playwright')
mkdirSync('test-results', { recursive: true })
const server = await preview({ preview: { port: 4518, strictPort: true }, logLevel: 'error' })
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const problems = []
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok   ' : 'FALLO'} ${name} ${detail}`)
  if (!ok) problems.push(name)
}
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } })
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()) && !/GPU stall/.test(m.text())) problems.push(`consola: ${m.text()}`)
  })
  page.on('pageerror', (e) => problems.push(`excepción: ${e.message}`))
  let bytes = 0
  page.on('response', async (r) => { try { bytes += (await r.body()).length } catch { /* redirección */ } })
  const ready = () => page.waitForFunction(() => window.__juego, null, { timeout: 60_000 })
  const state = () => page.evaluate(() => {
    const { car, world } = window.__juego, t = car.body.translation(), near = world.index.nearest(t.x, t.z, 40)
    return { s: near?.point.s, kmh: car.speed * 3.6, world: world.id, border: 650.8 }
  })
  const gas = async (seconds) => {
    await page.keyboard.down('w')
    await page.evaluate((s) => window.__juego.advance(s), seconds)
    await page.keyboard.up('w')
  }

  await page.goto('http://localhost:4518/guildagame/?prueba')
  await ready()
  check('abre en Pont de Rei', (await state()).world === 'pont-de-rei')
  check('descarga inicial por debajo de 60 MB', bytes < 60e6, `${(bytes / 1e6).toFixed(1)} MB`)
  const osm = page.getByRole('link', { name: /OpenStreetMap/ })
  await osm.scrollIntoViewIfNeeded()
  check('cita a OpenStreetMap con enlace', /openstreetmap\.org\/copyright/.test(await osm.getAttribute('href')))
  await page.screenshot({ path: 'test-results/10-inicio-real.png' })
  await page.locator('.overlay').click({ position: { x: 10, y: 10 } })
  check('el clic empieza', !(await page.locator('.overlay').isVisible()))
  const a = await state()
  await gas(4)
  const b = await state()
  check('avanza hacia Aran', b.s > a.s + 15 && b.kmh > 25, `${(b.s - a.s).toFixed(0)} m, ${b.kmh.toFixed(0)} km/h`)

  for (const [name, s, view] of [['11-rio', 420, 'interior'], ['12-entrada-aran', 662, 'interior'], ['13-puente', 645, 'seguimiento'], ['14-animales', 772, 'interior'], ['15-cierre', 1180, 'interior']]) {
    await page.evaluate(([v, w]) => { const j = window.__juego; j.recolocate(v); j.rig.set(w); j.applyView() }, [s, view])
    await page.waitForTimeout(700)
    await page.screenshot({ path: `test-results/${name}.png` })
    const on = await page.evaluate(() => window.__juego.stats())
    check(`dibujo en ${name}`, on.calls < 600 && on.triangles < 2e6, `${on.calls} llamadas, ${on.triangles} triángulos`)
  }

  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await Promise.all([page.waitForURL(/sentido=francia/), page.getByRole('link', { name: 'hacia Francia' }).click()])
  await page.goto('http://localhost:4518/guildagame/?prueba&sentido=francia')
  await ready()
  await page.keyboard.press('Escape')
  const c = await state()
  await gas(4)
  const d = await state()
  check('avanza hacia Francia', d.s < c.s - 15, `${(d.s - c.s).toFixed(0)} m`)
  await page.keyboard.press('r')
  await gas(4)
  check('recolocar conserva el sentido', (await state()).s < d.s - 15)
  await page.screenshot({ path: 'test-results/16-hacia-francia.png' })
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
