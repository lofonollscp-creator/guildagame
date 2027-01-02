"""Señales verticales: posición de OpenStreetMap, formas y letras del reglamento de cada país.

España: Norma 8.1-IC, letra Carretera Convencional (CCRIGE, SIL OFL). Francia: IISR, letra L2.
La letra francesa no tiene licencia para redistribuirse: se lee de data/raw/fuentes, fuera de git, y solo
sale de aquí como dibujo. Los pictogramas son dibujos propios a partir del catálogo.
"""
import io
import math
import xml.etree.ElementTree as ET

import numpy as np
import resvg_py
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.ttLib import TTFont
from PIL import Image

from common import OUT, RAW, ROOT, TO_UTM, WORK, json, to_local, write_json

PX = 270  # píxeles por metro de señal
RED, BLUE, BROWN, EU_BLUE, YELLOW = '#c1121c', '#0a4ea2', '#6b3a1f', '#2f4d97', '#fbe81f'


class Letters:
    def __init__(self, path):
        f = TTFont(path)
        self.glyphs, self.cmap = f.getGlyphSet(), f.getBestCmap()
        pen = BoundsPen(self.glyphs)
        self.glyphs[self.cmap[ord('E')]].draw(pen)
        self.cap = pen.bounds[3]

    def width(self, text, size, track=0):
        return sum(self.glyphs[self.cmap[ord(c)]].width for c in text) * size / self.cap + track * (len(text) - 1)

    def draw(self, text, x, y, size, fill, track=0, anchor=0.5):
        """`size` es la altura de la mayúscula; `y`, la línea de base."""
        k, out = size / self.cap, []
        x -= self.width(text, size, track) * anchor
        for c in text:
            g = self.glyphs[self.cmap[ord(c)]]
            pen = SVGPathPen(self.glyphs)
            g.draw(pen)
            out.append(f'<path transform="translate({x:.4f} {y:.4f}) scale({k:.6f} {-k:.6f})" d="{pen.getCommands()}"/>')
            x += g.width * k + track
        return f'<g fill="{fill}">{"".join(out)}</g>'


ES = Letters(ROOT / 'tools' / 'fuentes' / 'CCRIGE.otf')


def poly(pts, fill):
    return f'<polygon points="{" ".join(f"{x:.4f},{y:.4f}" for x, y in pts)}" fill="{fill}"/>'


def rect(x, y, w, h, r, fill):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}"/>'


def star(cx, cy, r, fill):
    return poly([(cx + (r if i % 2 == 0 else r * 0.382) * math.sin(i * math.pi / 5),
                  cy - (r if i % 2 == 0 else r * 0.382) * math.cos(i * math.pi / 5)) for i in range(10)], fill)


def country(name, letters, size, track, side=1.3):
    """Entrada en un estado de la Unión: doce estrellas y el nombre (E39 en Francia, S-920 en España)."""
    c, r = side / 2, side * 0.372
    s = rect(0, 0, side, side, 0.07, '#ffffff') + rect(0.035, 0.035, side - 0.07, side - 0.07, 0.045, EU_BLUE)
    s += ''.join(star(c + r * math.sin(k * math.pi / 6), c - r * math.cos(k * math.pi / 6), side * 0.05, YELLOW) for k in range(12))
    return side, side, s + letters.draw(name, c, c + size / 2, size, '#ffffff', track)


def triangle(picture, side=0.9):
    """Peligro: triángulo equilátero de 900 mm, con las puntas redondeadas."""
    h = side * math.sqrt(3) / 2
    def tri(inset, r, fill):
        d = inset + r
        p = [(side / 2, 2 * d), (side - d * math.sqrt(3), h - d), (d * math.sqrt(3), h - d)]
        return (f'<polygon points="{" ".join(f"{x:.4f},{y:.4f}" for x, y in p)}" fill="{fill}" stroke="{fill}" '
                f'stroke-width="{2 * r}" stroke-linejoin="round"/>')
    return side, h, tri(0, 0.04, '#ffffff') + tri(0.012, 0.032, RED) + tri(0.085, 0.012, '#ffffff') + picture


def line(d, w, color='#111111'):
    return f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round"/>'


# Ciervo saltando (P-24) y ciclista (P-22), en metros dentro del triángulo de 900 mm.
DEER = ('<g fill="#111111"><path d="M.300 .498 C.330 .462 .385 .470 .430 .468 C.480 .462 .515 .440 .535 .405 L.552 .372 L.545 .352 '
        'L.566 .350 L.580 .338 L.592 .348 L.630 .372 L.626 .388 L.596 .392 L.584 .430 C.574 .480 .556 .512 .530 .528 '
        'L.560 .548 L.622 .556 L.655 .585 L.644 .596 L.612 .575 L.552 .572 L.500 .545 C.460 .556 .410 .548 .372 .552 '
        'L.345 .600 L.300 .640 L.262 .700 L.246 .694 L.276 .630 L.308 .588 L.305 .556 L.272 .600 L.222 .640 L.212 .628 L.252 .588 L.282 .540 Z"/></g>'
        + line('M.566 .350 C.545 .330 .520 .325 .505 .300 M.535 .327 L.538 .296 M.580 .340 C.572 .310 .566 .290 .575 .262 M.571 .300 L.596 .276', 0.011))
BIKE = (line('M.345 .612 m-.068 0 a.068 .068 0 1 0 .136 0 a.068 .068 0 1 0 -.136 0 M.560 .612 m-.068 0 a.068 .068 0 1 0 .136 0 a.068 .068 0 1 0 -.136 0', 0.015)
        + line('M.345 .612 L.392 .520 L.520 .520 L.450 .612 L.345 .612 M.392 .520 L.450 .612 M.560 .612 L.512 .488 L.540 .478', 0.014)
        + line('M.388 .470 L.470 .410', 0.05) + line('M.470 .412 L.500 .462 L.545 .472', 0.02)
        + line('M.392 .478 L.455 .528 L.446 .606 L.470 .610', 0.026) + '<circle cx=".508" cy=".365" r=".032" fill="#111111"/>')


def no_overtaking(d=0.6):
    """R-305: el coche que adelanta, a la izquierda y en rojo."""
    c = d / 2
    def car(x, color):
        return (f'<g fill="{color}"><path d="M{x-.072} .345 L{x-.072} .300 Q{x-.070} .280 {x-.056} .276 L{x-.040} .236 Q{x-.034} .224 {x-.020} .224 '
                f'L{x+.020} .224 Q{x+.034} .224 {x+.040} .236 L{x+.056} .276 Q{x+.070} .280 {x+.072} .300 L{x+.072} .345 Z"/>'
                f'<rect x="{x-.066}" y=".340" width=".026" height=".030" rx=".005"/><rect x="{x+.040}" y=".340" width=".026" height=".030" rx=".005"/></g>'
                f'<path d="M{x-.036} .272 L{x-.026} .240 L{x+.026} .240 L{x+.036} .272 Z" fill="#ffffff"/>'
                f'<circle cx="{x-.050}" cy=".306" r=".010" fill="#ffffff"/><circle cx="{x+.050}" cy=".306" r=".010" fill="#ffffff"/>')
    disc = lambda r, f: f'<circle cx="{c}" cy="{c}" r="{r}" fill="{f}"/>'
    return d, d, disc(c, '#ffffff') + disc(c - 0.008, RED) + disc(c - 0.068, '#ffffff') + car(c - 0.085, RED) + car(c + 0.085, '#111111')


def stop(d=0.6):
    oct_ = lambda k, f: poly([(d / 2 + k * d / 2 / math.cos(math.pi / 8) * math.cos((i + .5) * math.pi / 4),
                               d / 2 + k * d / 2 / math.cos(math.pi / 8) * math.sin((i + .5) * math.pi / 4)) for i in range(8)], f)
    size = d / 3
    fit = min(1, d * 0.80 / ES.width('STOP', size))
    word = f'<g transform="translate({d/2} 0) scale({fit:.4f} 1) translate({-d/2} 0)">{ES.draw("STOP", d/2, d/2 + size/2, size, "#ffffff")}</g>'
    return d, d, oct_(1, '#ffffff') + oct_(0.95, RED) + word


def bus(d=0.6):
    s = rect(0, 0, d, d, 0.04, '#ffffff') + rect(0.012, 0.012, d - 0.024, d - 0.024, 0.032, BLUE) + rect(0.095, 0.095, 0.41, 0.41, 0.01, '#ffffff')
    s += rect(0.125, 0.205, 0.35, 0.165, 0.022, '#111111')
    s += ''.join(rect(round(0.143 + k * 0.054, 3), 0.225, 0.043, 0.058, 0.005, '#ffffff') for k in range(6))
    s += ''.join(f'<circle cx="{x}" cy=".372" r=".030" fill="#ffffff"/><circle cx="{x}" cy=".372" r=".023" fill="#111111"/>' for x in (.205, .395))
    return d, d, s


def river(name):
    """Curso de agua: fondo marrón y letra blanca, como lo describe OpenStreetMap."""
    size = 0.15
    w, h = round(ES.width(name, size) + size * 1.6, 2), 0.4
    return w, h, rect(0, 0, w, h, 0.045, '#ffffff') + rect(0.014, 0.014, w - 0.028, h - 0.028, 0.035, BROWN) + ES.draw(name, w / 2, h / 2 + size / 2, size, '#ffffff')


def milestone(road, km):
    w, h = 0.4, 0.6
    return w, h, (rect(0, 0, w, h, 0.03, '#ffffff') + rect(0.01, 0.01, w - 0.02, 0.2, 0.022, RED) + rect(0.01, 0.12, w - 0.02, 0.1, 0, RED)
                  + ES.draw(road, w / 2, 0.152, 0.074, '#ffffff') + ES.draw('km', w / 2, 0.325, 0.06, '#111111') + ES.draw(km, w / 2, 0.52, 0.14, '#111111'))


def plate(text, w=0.6, arrows=False):
    h, size = 0.25, 0.1
    s = rect(0, 0, w, h, 0.025, '#111111') + rect(0.01, 0.01, w - 0.02, h - 0.02, 0.018, '#ffffff') + ES.draw(text, w / 2, h / 2 + size / 2, size, '#111111')
    if arrows:
        s += ''.join(line(f'M{x} .185 L{x} .085', 0.016) + poly([(x - .025, .095), (x + .025, .095), (x, .05)], '#111111') for x in (.06, w - .06))
    return w, h, s


def find_osm(ids):
    axis = np.load(WORK / 'eje.npz')
    out = {}
    for n in ET.parse(RAW / 'osm' / 'mapa.osm').getroot().iter('node'):
        if n.get('id') in ids:
            x, z = to_local(*TO_UTM.transform(float(n.get('lon')), float(n.get('lat'))))
            i = int(np.hypot(axis['x'] - x, axis['z'] - z).argmin())
            h = axis['heading'][i]
            out[n.get('id')] = i, float((x - axis['x'][i]) * np.sin(h) + (z - axis['z'][i]) * np.cos(h))
    return out


french = RAW / 'fuentes' / 'Caracteres L2.ttf'
if not french.exists():
    if (OUT / 'senales.png').exists():
        print('falta la letra francesa en data/raw/fuentes: se conservan las señales ya dibujadas')
        raise SystemExit
    raise SystemExit('Falta data/raw/fuentes/Caracteres L2.ttf')
FR = Letters(french)

# Cada señal: placas de arriba abajo; `osm`, su nodo, o `s`, si la posición es un supuesto.
# lado: 1 = derecha yendo a Aran. mira: a quién va dirigida ('aran', 'francia', 'acceso' o 'ambos').
pts = json.loads((OUT / 'vias.json').read_text())
bridge = pts['puente']
SIGNS = [
    dict(tipo='E39', placas=[country('FRANCE', FR, 0.125, 0.035)], s=bridge[0] - 4, lado=-1, mira='francia', altura=1.0),
    dict(tipo='S-920', placas=[country('ESPAÑA', ES, 0.1, 0.008)], s=bridge[1] + 2.5, lado=1, mira='aran', altura=1.5),
    dict(tipo='S-520', placas=[river('Arriu Garona')], osm='7819850028', lado=-1, mira='francia', altura=1.5),
    dict(tipo='R-305', placas=[no_overtaking()], osm='4914916645', lado=1, mira='aran', altura=1.5),
    dict(tipo='R-305', placas=[no_overtaking()], osm='4914916645', lado=-1, mira='aran', altura=1.5),
    dict(tipo='S-572', placas=[milestone('N-230', '187')], osm='4914916641', lado=-1, mira='ambos', altura=0.5),
    dict(tipo='R-2', placas=[stop()], osm='11371727297', lado=-1, mira='acceso', altura=1.5, corre=-3.5),
    dict(tipo='P-24', placas=[triangle(f'<g transform="translate(.455 .54) scale(.8) translate(-.44 -.50)">{DEER}</g>'), plate('2 km', arrows=True)], osm='4914916640', lado=1, mira='aran', altura=1.5),
    dict(tipo='P-22', placas=[triangle(BIKE), plate('1,5 m')], osm='1991365943', lado=1, mira='aran', altura=1.5),
    dict(tipo='S-19', placas=[bus()], osm='12057901913', lado=-1, mira='francia', altura=2.2, real=True),
]

found = find_osm({q['osm'] for q in SIGNS if 'osm' in q})
tiles, signs = [], []
for q in SIGNS:
    s, off = found[q['osm']] if 'osm' in q else (q['s'], None)
    s += q.get('corre', 0)
    plates, y = [], 0.0
    for w, h, svg in reversed(q['placas']):
        key = next((i for i, t in enumerate(tiles) if t[2] == svg), None)
        if key is None:
            key = len(tiles)
            tiles.append((w, h, svg))
        plates.append([round(w, 3), round(h, 3), round(y, 3), key])
        y += h + 0.03
    half = max(p[0] for p in plates) / 2
    edge = pts['ancho'][round(s)] / 2
    # OpenStreetMap suele poner la señal sobre el eje: el lado es suyo; la distancia, la mínima del borde.
    right = off if q.get('real') else q['lado'] * (edge + 0.7 + half)
    signs.append(dict(tipo=q['tipo'], s=round(float(s), 1), d=round(float(right), 2), mira=q['mira'], altura=q['altura'], placas=plates,
                      fuente=f"n{q['osm']}" if 'osm' in q else 'supuesta'))

# Lámina: cada placa y su silueta gris para el dorso.
M, x, y, row, W = 6, 0, 0, 0, 1024
images = []
uv = [None] * len(tiles)
for key in sorted(range(len(tiles)), key=lambda k: -tiles[k][1]):
    w, h, svg = tiles[key]
    wp, hp = round(w * PX), round(h * PX)
    png = resvg_py.svg_to_bytes(svg_string=f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{wp}" height="{hp}">{svg}</svg>')
    front = Image.open(io.BytesIO(bytes(png))).convert('RGBA')
    back = Image.new('RGBA', front.size, '#8b9094')
    back.putalpha(front.getchannel('A'))
    boxes = []
    for im in (front, back):
        if x + wp + M > W:
            x, y, row = 0, y + row + M, 0
        images.append((im, x, y))
        boxes.append([x, y, wp, hp])
        x, row = x + wp + M, max(row, hp)
    uv[key] = boxes
H = 2 ** math.ceil(math.log2(y + row))
sheet = Image.new('RGBA', (W, H), (139, 144, 148, 0))
for im, a, b in images:
    sheet.paste(im, (a, b))
sheet.quantize(128, method=Image.Quantize.FASTOCTREE).save(OUT / 'senales.png', optimize=True)
write_json(OUT / 'senales.json', dict(
    lamina=[W, H], recuadros=uv, senales=signs,
    radares=[dict(s=i, d=round(o, 2), fuente=f'n{k}') for k, (i, o) in find_osm({'2378267190'}).items()]))
print(len(signs), 'señales;', f'lámina {W}x{H},', round((OUT / 'senales.png').stat().st_size / 1024), 'KB')
