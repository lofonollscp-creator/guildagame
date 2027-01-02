import { KMH } from '../core/math'
import { t } from '../locales/i18n'
import type { Vehicle } from '../vehicle/vehicle'

const el = (tag: string, cls: string, parent: HTMLElement, text = '') => {
  const e = document.createElement(tag)
  e.className = cls
  e.textContent = text
  parent.append(e)
  return e
}
const HELP = ['drive', 'steer', 'look', 'reverse', 'handbrake', 'gears', 'auto', 'cruise', 'signals', 'lights', 'engine', 'camera', 'reset', 'pause', 'debug']

/** Lo mínimo en marcha: con la cámara interior casi todo está en el salpicadero. */
export class Hud {
  private box: HTMLElement
  private speed: HTMLElement
  private gear: HTMLElement
  private mode: HTMLElement
  private overlay: HTMLElement
  private title: HTMLElement
  private hint: HTMLElement
  private last = ''

  constructor(root: HTMLElement, name: string, query: URLSearchParams) {
    this.box = el('div', 'hud', root)
    this.speed = el('span', 'hud-speed', this.box)
    el('span', 'hud-unit', this.box, t('hud.kmh'))
    this.gear = el('span', 'hud-gear', this.box)
    this.mode = el('span', 'hud-unit', this.box)

    this.overlay = el('div', 'overlay', root)
    const card = el('div', 'card', this.overlay)
    el('h1', '', card, name)
    this.title = el('p', 'lead', card, t('loading'))
    // Elegir sitio recarga la página; el clic no debe contar como «empezar».
    const places = el('nav', 'places', card)
    const here = query.get('mundo') === 'pista' ? 'track' : query.get('sentido') === 'francia' ? 'france' : 'aran'
    for (const [id, search] of [['aran', '?'], ['france', '?sentido=francia'], ['track', '?mundo=pista']] as const) {
      const a = el('a', id === here ? 'on' : '', places, t(`place.${id}`)) as HTMLAnchorElement
      a.href = search
      if (id === here) a.setAttribute('aria-current', 'page')
      a.addEventListener('click', (e) => e.stopPropagation())
    }
    const table = el('table', '', card)
    const head = el('tr', '', table)
    for (const h of [t('help.title'), t('help.keyboard'), t('help.pad')]) el('th', '', head, h)
    for (const k of HELP) {
      const row = el('tr', '', table)
      for (const c of t(`help.${k}`).split('|')) el('td', '', row, c)
    }
    this.hint = el('p', 'hint', card)
    if (here !== 'track') {
      const credits = el('p', 'credits', card, `${t('credits.data')} `)
      for (const [key, href] of [['osm', 'https://www.openstreetmap.org/copyright'], ['ign', 'https://geoservices.ign.fr'], ['icgc', 'https://www.icgc.cat'], ['ignes', 'https://www.ign.es']]) {
        const a = el('a', '', credits, t(`credits.${key}`)) as HTMLAnchorElement
        a.href = href
        a.target = '_blank'
        a.rel = 'noopener'
        a.addEventListener('click', (e) => e.stopPropagation())
      }
    }
  }

  ready(): void { this.title.textContent = t('help.start') }
  fail(): void { this.title.textContent = t('error') }
  showPause(on: boolean): void {
    this.overlay.hidden = !on
    this.title.textContent = t('pause.title')
    this.hint.textContent = t('pause.resume')
  }
  get overlayElement() { return this.overlay }

  update(car: Vehicle, gear: string, exterior: boolean): void {
    const v = String(Math.round(Math.abs(car.speed) * KMH))
    const key = `${v}|${gear}|${exterior}|${car.gearbox.automatic}`
    if (key === this.last) return
    this.last = key
    this.box.hidden = !exterior
    this.speed.textContent = v
    this.gear.textContent = gear
    this.mode.textContent = t(car.gearbox.automatic ? 'hud.auto' : 'hud.manual')
  }
}
