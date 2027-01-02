// Recorre el mapa en un navegador: carga, créditos, conducción, viajes, dibujo y capturas.
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { preview } from 'vite'

const { chromium } = createRequire(import.meta.url)('playwright')
mkdirSync('test-results', { recursive: true })
const PORT = 4518, base = `http://localhost:${PORT}/guildagame/`
const server = await preview({ preview: { port: PORT, strictPort: true }, logLevel: 'error' })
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
  page.on('response', (r) => { bytes += Number(r.headers()['content-length'] ?? 0) })
  const state = () => page.evaluate(() => {
    const { car, world } = window.__juego, t = car.body.translation()
    return { ...world.map.absolute(t.x, t.z), y: t.y, kmh: car.speed * 3.6, ...world.map.stats() }
  })
  await page.goto(`${base}?prueba`)
  await page.waitForFunction(() => window.__juego, null, { timeout: 90_000 })
  check('descarga para empezar por debajo de 60 MB', bytes < 60e6, `${(bytes / 1e6).toFixed(1)} MB`)
  const osm = page.getByRole('link', { name: /OpenStreetMap/ })
  await osm.scrollIntoViewIfNeeded()
  check('cita a OpenStreetMap con enlace', /openstreetmap\.org\/copyright/.test(await osm.getAttribute('href')))
  await page.screenshot({ path: 'test-results/10-inicio-mapa.png' })
  await page.locator('.overlay').click({ position: { x: 10, y: 10 } })
  check('el clic empieza', !(await page.locator('.overlay').isVisible()))
  const a = await state()
  await page.keyboard.down('w')
  await page.evaluate(() => window.__juego.advance(6))
  await page.keyboard.up('w')
  const b = await state()
  check('avanza', Math.hypot(b.x - a.x, b.z - a.z) > 15 && b.kmh > 25, `${Math.hypot(b.x - a.x, b.z - a.z).toFixed(0)} m, ${b.kmh.toFixed(0)} km/h`)
  await page.keyboard.press('m')
  check('la M abre el plano', await page.locator('.plan').isVisible())
  await page.screenshot({ path: 'test-results/11-plano.png' })
  await page.keyboard.press('Escape')
  check('Esc lo cierra', !(await page.locator('.plan').isVisible()))

  for (const [name, x, z, r] of [['12-vielha', 4480, 16400, 1], ['13-luchon', -11829, 6236, 1.9], ['14-baqueira', 15738, 17024, 0]]) {
    await page.evaluate(([x, z, r]) => window.__juego.travel(x, z, r), [x, z, r])
    await page.waitForTimeout(6000)
    const s = await state(), on = await page.evaluate(() => window.__juego.stats())
    await page.screenshot({ path: `test-results/${name}.png` })
    check(`viaje a ${name}`, Math.hypot(s.x - x, s.z - z) < 120, `${s.loaded} piezas`)
    // Con el retrovisor, que va en uno de cada dos fotogramas; sin él son 1,3 M como mucho.
    check(`dibujo en ${name}`, on.calls < 600 && on.triangles < 2.5e6, `${on.calls} llamadas, ${on.triangles} triángulos`)
  }
  check('ninguna pieza ha fallado', (await state()).failed === 0)
} finally {
  await browser.close()
  await server.close()
}
if (problems.length) {
  console.error(`\n${problems.length} problemas:\n- ${[...new Set(problems)].slice(0, 12).join('\n- ')}`)
  process.exit(1)
}
console.log('\nTodo correcto')
