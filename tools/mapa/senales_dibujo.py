"""Dibujo de las señales: formas del catálogo de cada país (IISR en Francia, Norma 8.1-IC en España) en SVG.

Cada señal se pide con una clave de texto, `PAÍS|tipo|dato|dato…`, y `dibuja` devuelve (ancho, alto, svg) en metros.
Los pictogramas son dibujos propios a partir del catálogo; los españoles comparten trazo con los franceses.
Las letras francesas L1, L2 y L4 se leen de data/raw/fuentes (fuera de git): de aquí solo sale el dibujo.
"""
import collections
import functools
import math
import unicodedata

from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

from zona import RAW, ROOT

RED, BLUE, GREEN, YELLOW, BROWN = '#c8141d', '#0b4fa3', '#00814a', '#ffd400', '#6b3a1f'
K, W, GREY = '#111111', '#ffffff', '#9b9b9b'
SIGNAL_Y = '#f7c600'


class Letters:
    def __init__(self, path):
        f = TTFont(path)
        self.g, self.cmap, self.hmtx = f.getGlyphSet(), f.getBestCmap(), f['hmtx']
        pen = BoundsPen(self.g)
        self.g[self.cmap[ord('E')]].draw(pen)
        self.cap = pen.bounds[3]
        # Las letras francesas traen un recuadro vacío donde no hay signo (Ò, Ó, Ñ…).
        seen = collections.Counter(self._path(n) for c, n in self.cmap.items() if c < 0x2100)
        self.hueco = {c for c, n in self.cmap.items() if seen[self._path(n)] > 9}

    def _path(self, n):
        pen = SVGPathPen(self.g, lambda v: f'{v:.0f}')
        self.g[n].draw(pen)
        return pen.getCommands()

    def _box(self, c):
        pen = BoundsPen(self.g)
        self.g[self.cmap[ord(c)]].draw(pen)
        return pen.bounds

    def glyph(self, c):
        """(letra base, trazos). Si falta una vocal con acento, se compone con el de la E de la misma letra."""
        if ord(c) not in self.hueco:
            return c, self._path(self.cmap[ord(c)])
        d = unicodedata.normalize('NFD', c)
        if len(d) != 2 or d[1] not in '\u0300\u0301' or ord(d[0]) in self.hueco:
            raise ValueError(f'la letra no tiene «{c}»')
        e = 'E' if c.isupper() else 'e'
        rec = RecordingPen()
        self.g[self.cmap[ord(unicodedata.normalize('NFC', e + d[1]))]].draw(rec)
        top, parts, now = self._box(e)[3], [], []
        for op, a in rec.value:
            now.append((op, a))
            if op in ('closePath', 'endPath'):
                parts.append(now); now = []
        mark = [q for q in parts if min(y for _, a in q for v in a if v for y in [v[1]]) > top * .9]
        if not mark:
            raise ValueError(f'no se separa el acento de «{e}»')
        a, b = self._box(e), self._box(d[0])
        dx, dy = (b[0] + b[2] - a[0] - a[2]) / 2, max(b[3] - a[3], 0)
        pen = SVGPathPen(self.g, lambda v: f'{v:.0f}')
        move = TransformPen(pen, (1, 0, 0, 1, dx, dy))
        for q in mark:
            for op, v in q:
                getattr(move, op)(*v)
        return d[0], self._path(self.cmap[ord(d[0])]) + pen.getCommands()

    def clean(self, text):
        text = text.replace('’', "'").replace('·', '.')
        for c in text:
            if ord(c) not in self.cmap:
                raise ValueError(f'la letra no tiene «{c}»: {text}')
        return text

    def width(self, text, size, track=0):
        t = self.clean(text)
        return sum(self.hmtx[self.cmap[ord(self.glyph(c)[0])]][0] for c in t) * size / self.cap + track * max(len(t) - 1, 0)

    def draw(self, text, x, y, size, fill, track=0, anchor=0.5, wide=1):
        """`size` es la altura de la mayúscula; `y`, la línea de base."""
        k, out = size / self.cap, []
        x -= self.width(text, size, track) * wide * anchor
        for c in self.clean(text):
            base, path = self.glyph(c)
            n = self.cmap[ord(base)]
            out.append(f'<path transform="translate({x:.4f} {y:.4f}) scale({k * wide:.6f} {-k:.6f})" d="{path}"/>')
            x += (self.hmtx[n][0] * k + track) * wide
        return f'<g fill="{fill}">{"".join(out)}</g>'


ES = Letters(ROOT / 'tools' / 'fuentes' / 'CCRIGE.otf')
_fr = RAW / 'fuentes'
L1, L2, L4 = (Letters(_fr / n) for n in ('Caracteres L1.ttf', 'Caracteres L2.ttf', 'Caracteres_L4.ttf'))
# Separación entre letras: las fuentes L vienen muy apretadas.
TR = 0.10


# ---------- piezas de dibujo ----------
def poly(pts, fill, extra=''):
    return f'<polygon points="{" ".join(f"{x:.4f},{y:.4f}" for x, y in pts)}" fill="{fill}" {extra}/>'


def rect(x, y, w, h, r, fill):
    return f'<rect x="{x:.4f}" y="{y:.4f}" width="{w:.4f}" height="{h:.4f}" rx="{r}" fill="{fill}"/>'


def line(d, w, color=K, cap='butt', join='miter'):
    return f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{w}" stroke-linecap="{cap}" stroke-linejoin="{join}"/>'


def rline(d, w, color=K):
    return line(d, w, color, 'round', 'round')


def shape(d, color=K):
    return f'<path d="{d}" fill="{color}"/>'


def circle(x, y, r, fill):
    return f'<circle cx="{x:.4f}" cy="{y:.4f}" r="{r:.4f}" fill="{fill}"/>'


def move(s, x, y, k=1.0, kx=None):
    return f'<g transform="translate({x:.4f} {y:.4f}) scale({k if kx is None else kx:.5f} {k:.5f})">{s}</g>'


def turn(s, a, x, y):
    return f'<g transform="rotate({a:.2f} {x} {y})">{s}</g>'


def head(x, y, a, r, color):
    """Punta de flecha: `a` en grados, 0 = derecha, 90 = arriba."""
    c, s = math.cos(math.radians(a)), -math.sin(math.radians(a))
    return poly([(x + c * r, y + s * r), (x - c * r * .35 - s * r * .95, y - s * r * .35 + c * r * .95), (x - c * r * .35 + s * r * .95, y - s * r * .35 - c * r * .95)], color)


# ---------- pictogramas, en una caja de 100 (lado del triángulo = 100) ----------
def person(x, y, k=1.0, flip=1, color=K, skirt=False):
    """Persona andando, 30 de alto, con los pies en (x, y)."""
    s = circle(1.5, -27, 3.1, color)
    s += rline('M0.6 -21 L-0.6 -11', 5.2, color)
    s += rline('M-0.6 -11 L4.6 -6 L6 0', 2.9, color) + rline('M-0.6 -11 L-2.6 -5 L-7 -1', 2.9, color)
    s += rline('M0.8 -21 L6 -15.5 L9 -16', 2.1, color) + rline('M0.4 -21 L-4.5 -16.5 L-5.5 -12', 2.1, color)
    if skirt:
        s += shape('M-2.6 -14 L3 -14 L5.4 -6 L-5.4 -6 Z', color)
    return move(s, x, y, k, k * flip)


def car_front(x, y, k, color, light=W):
    """Coche visto de frente, centrado en (x, y), unos 26 de ancho."""
    s = shape('M-12 8 L-12 0 Q-12 -3 -9.5 -3.6 L-7 -10 Q-6.2 -12 -4 -12 L4 -12 Q6.2 -12 7 -10 L9.5 -3.6 Q12 -3 12 0 L12 8 Z', color)
    s += rect(-11, 7, 4.4, 5, 1, color) + rect(6.6, 7, 4.4, 5, 1, color)
    s += shape('M-6.6 -4 L-4.8 -9.6 L4.8 -9.6 L6.6 -4 Z', light) + circle(-8.3, 1.4, 1.7, light) + circle(8.3, 1.4, 1.7, light)
    return move(s, x, y, k)


def car_side(x, y, k, color=K):
    s = shape('M-15 3 L-15 -2 Q-14.5 -4.5 -11 -5 L-7 -10.5 Q-6 -11.5 -4 -11.5 L5 -11.5 Q7 -11.5 8 -10 L11 -5 L14 -4.4 Q15.5 -4 15.5 -2 L15.5 3 Z', color)
    s += shape('M-7.5 -5.4 L-4.6 -9.6 L0 -9.6 L0 -5.4 Z M1.6 -5.4 L1.6 -9.6 L5.2 -9.6 L7.6 -5.4 Z', W)
    for q in (-8.5, 9):
        s += circle(q, 3, 4.2, W) + circle(q, 3, 3.2, color)
    return move(s, x, y, k)


def truck(x, y, k, color=K, flip=1):
    s = shape('M-17 3 L-17 -13 L5 -13 L5 3 Z M6.4 3 L6.4 -9 L12 -9 L17 -3 L17 3 Z', color) + shape('M8 -3 L8 -7.2 L11.3 -7.2 L14.6 -3 Z', W)
    for q in (-11, 11):
        s += circle(q, 3, 4, W) + circle(q, 3, 3, color)
    return move(s, x, y, k, k * flip)


DEER = ('<g fill="#111111"><path d="M.300 .498 C.330 .462 .385 .470 .430 .468 C.480 .462 .515 .440 .535 .405 L.552 .372 L.545 .352 '
        'L.566 .350 L.580 .338 L.592 .348 L.630 .372 L.626 .388 L.596 .392 L.584 .430 C.574 .480 .556 .512 .530 .528 '
        'L.560 .548 L.622 .556 L.655 .585 L.644 .596 L.612 .575 L.552 .572 L.500 .545 C.460 .556 .410 .548 .372 .552 '
        'L.345 .600 L.300 .640 L.262 .700 L.246 .694 L.276 .630 L.308 .588 L.305 .556 L.272 .600 L.222 .640 L.212 .628 L.252 .588 L.282 .540 Z"/></g>'
        + rline('M.566 .350 C.545 .330 .520 .325 .505 .300 M.535 .327 L.538 .296 M.580 .340 C.572 .310 .566 .290 .575 .262 M.571 .300 L.596 .276', 0.011))
BIKE = (rline('M.345 .612 m-.068 0 a.068 .068 0 1 0 .136 0 a.068 .068 0 1 0 -.136 0 M.560 .612 m-.068 0 a.068 .068 0 1 0 .136 0 a.068 .068 0 1 0 -.136 0', 0.015)
        + rline('M.345 .612 L.392 .520 L.520 .520 L.450 .612 L.345 .612 M.392 .520 L.450 .612 M.560 .612 L.512 .488 L.540 .478', 0.014)
        + rline('M.388 .470 L.470 .410', 0.05) + rline('M.470 .412 L.500 .462 L.545 .472', 0.02)
        + rline('M.392 .478 L.455 .528 L.446 .606 L.470 .610', 0.026) + '<circle cx=".508" cy=".365" r=".032" fill="#111111"/>')
COW = shape('M25 50 L29 47.5 L31 44 L32.6 46.6 L36 46 L37 48 L41 49.5 L66 48.5 Q70 49 71 53 L71.5 63 L70 63 L69.3 56 L69 62 L69.4 72 L66.4 72 '
            'L65.2 64 L62.5 61 L61.4 63.4 L58.6 63.4 L57.6 61 L47 62 L46.4 72 L43.4 72 L42.8 62.6 L41.6 62 L41.4 72 L38.4 72 L37.6 60 L35.4 55 L31 54.6 L27.6 55.4 L25.4 53.4 Z')
FLAKE = ''.join(turn(rline('M50 57 L50 41.5 M50 46 L46.4 43 M50 46 L53.6 43 M50 50.5 L46.8 48 M50 50.5 L53.2 48', 2.1), 60 * i, 50, 57) for i in range(6))
ROUND = ''.join(turn(line('M50 46.6 A12.4 12.4 0 0 1 59.6 51.2', 4.6) + head(60.6, 53.8, -62, 6, K), 120 * i, 50, 59) for i in range(3))


def slope(pct, up):
    """Pendiente (A16, P-16): cuña con el porcentaje."""
    s = shape('M26 72 L74 72 L74 48 Z' if up else 'M26 72 L74 72 L26 48 Z')
    return s + move(car_side(0, 0, .52), 45 if up else 55, 53.5 if up else 53.5).replace('<g ', f'<g ', 1) + ES.draw(f'{pct}%', 62 if up else 38, 70, 8.5, W)


PIC = {
    'curva_d': line('M41 74 L41 66 Q41 52 55 52', 7.5) + head(57, 52, 0, 8, K),
    'curva_i': line('M59 74 L59 66 Q59 52 45 52', 7.5) + head(43, 52, 180, 8, K),
    'curvas_d': line('M42 74 L42 64 L57 56 L57 47', 6.8, join='round') + head(57, 45, 90, 7, K),
    'curvas_i': line('M58 74 L58 64 L43 56 L43 47', 6.8, join='round') + head(43, 45, 90, 7, K),
    'badenes': shape('M25 72 L25 69 C31 69 33 60 39 60 C45 60 46 67 50 67 C54 67 55 60 61 60 C67 60 69 69 75 69 L75 72 Z'),
    'resalto': shape('M25 72 L25 69 C36 69 40 58 50 58 C60 58 64 69 75 69 L75 72 Z'),
    'estrecha': line('M37 74 L37 65 L44.5 56 L44.5 43', 5.5) + line('M63 74 L63 65 L55.5 56 L55.5 43', 5.5),
    'estrecha_d': line('M42 74 L42 43', 5.5) + line('M62 74 L62 65 L54.5 56 L54.5 43', 5.5),
    'estrecha_i': line('M58 74 L58 43', 5.5) + line('M38 74 L38 65 L45.5 56 L45.5 43', 5.5),
    'desliza': turn(car_front(50, 49, .62, K), 18, 50, 49) + rline('M42 60 C36 64 48 67 42 73 M55 62 C49 66 61 68 55 74', 2.6),
    'barrera': ''.join(shape(f'M{x} 73 L{x} 53.5 L{x + 2.2} 50.5 L{x + 4.4} 53.5 L{x + 4.4} 73 Z') for x in (33.5, 40.7, 47.9, 55.1, 62.3)) + rect(31, 56.5, 38.5, 2.6, 0, K) + rect(31, 66, 38.5, 2.6, 0, K),
    'tren': shape('M34 67 L34 50 L45 50 L45 57 L57 57 L57 52.5 L55.8 50 L62.4 50 L61.2 52.5 L61.2 57 L64 57 L64 67 Z') + rect(36.6, 52.4, 5.6, 5, 0, W)
            + ''.join(circle(x, 69.5, 3.8, K) for x in (39, 48.4, 57.8)) + circle(53, 45.5, 3.4, K) + circle(48, 42, 2.6, K) + shape('M64 67 L69.5 72.6 L63 72.6 Z'),
    'ninos': person(42, 73, .92) + person(58.5, 73, .72, skirt=True),
    'peaton': person(51, 69, .92) + ''.join(shape(f'M{x} 74.5 L{x + 2.8} 66 L{x + 6.3} 66 L{x + 4.8} 74.5 Z') for x in (30, 38.5, 55.5, 64)),
    'peligro': shape('M45.6 41.5 Q50 37.5 54.4 41.5 L52 61 L48 61 Z') + circle(50, 67.8, 4, K),
    'vaca': COW, 'ciervo': move(DEER, 5.5, 8.2, 96), 'bici': move(BIKE, 5.5, 10, 98),
    'semaforo': rect(41.5, 39, 17, 34, 5, K) + circle(50, 46, 4.4, '#e0202a') + circle(50, 56, 4.4, '#ffc400') + circle(50, 66, 4.4, '#00a050'),
    'doble': line('M43 73 L43 52', 5) + head(43, 72 - 1, -90, 7.5, K) + line('M57 52 L57 73', 5) + head(57, 50, 90, 7.5, K),
    'rocas': shape('M28 73 L41 46 L45.5 50 L47 57 L52 61 L52.6 68 L57 73 Z') + poly([(53, 51), (57, 49.5), (59, 53), (55.5, 56)], K) + poly([(58, 60), (62, 58.6), (64.4, 62.5), (61, 65.6), (57.6, 63.6)], K)
             + poly([(62.5, 68.5), (67, 67.5), (70.5, 71), (69.5, 73), (62, 73)], K) + poly([(50.5, 45.5), (53, 44.8), (54, 47.4), (51.4, 48.6)], K),
    'hielo': FLAKE,
    'cruce_aspa': line('M40.5 50.5 L59.5 69.5 M59.5 50.5 L40.5 69.5', 6.4),
    'cruce_prioridad': shape('M46 73 L46 50 L42 50 L50 39 L58 50 L54 50 L54 73 Z') + rect(37.5, 58.5, 25, 5, 0, K),
    'rotonda': move(ROUND, 100, 0, 1, -1),
}


# ---------- formas ----------
def triangle(c, pic, up=True):
    """Peligro. Francia: banda ancha; España: algo más fina. Lado 1."""
    side, h = 1.0, math.sqrt(3) / 2
    def tri(inset, r, fill):
        d = inset + r
        p = [(side / 2, 2 * d), (side - d * math.sqrt(3), h - d), (d * math.sqrt(3), h - d)]
        if not up:
            p = [(x, h - y) for x, y in p]
        return poly(p, fill, f'stroke="{fill}" stroke-width="{2 * r}" stroke-linejoin="round"')
    band = .092 if up else .128
    return side, round(h, 4), tri(0, .045, W) + tri(.012, .037, RED) + tri(band, .012, W) + move(pic, 0, 0, .01)


def disc(c, fill, inner, band=None, color=RED):
    s = circle(.5, .5, .5, W) + circle(.5, .5, .487, color)
    if band:
        s += circle(.5, .5, .487 - band, fill)
    return 1.0, 1.0, s + inner


def square(fill, inner, w=1.0, h=1.0, edge=W):
    return w, h, rect(0, 0, w, h, .06, edge) + rect(.02, .02, w - .04, h - .04, .045, fill) + inner


def bar(a=45, w=.085, color=K, r=.47):
    return turn(rect(.5 - r, .5 - w / 2, 2 * r, w, 0, color), -a, .5, .5)


def arrow(path, tip, a, color=W, w=.13, r=.17):
    return line(path, w, color) + head(*tip, a, r, color)


def oct_(k, f):
    R = k * .5 / math.cos(math.pi / 8)
    return poly([(.5 + R * math.cos((i + .5) * math.pi / 4), .5 + R * math.sin((i + .5) * math.pi / 4)) for i in range(8)], f)


def letter(c, dark=False):
    return ES if c == 'ES' else L2 if dark else L1


def fit(font, text, x, y, size, fill, width, track=0):
    """Texto centrado que se estrecha si no cabe."""
    w = font.width(text, size, track)
    return font.draw(text, x, y, size, fill, track, wide=min(1, width / w))


def pbus(x, y, k, color=K, light=W):
    s = rect(-.19, -.11, .38, .18, .025, color) + ''.join(rect(-.172 + i * .058, -.088, .046, .062, .005, light) for i in range(6))
    return move(s + ''.join(circle(q, .07, .034, light) + circle(q, .07, .025, color) for q in (-.11, .11)), x, y, k)


def crossing_square():
    return square(BLUE, poly([(.5, .1), (.93, .86), (.07, .86)], W) + move(PIC['peaton'], .045, .06, .0091))


def chevrons(n, flip):
    """J4 y paneles direccionales: galones blancos sobre azul."""
    s = rect(0, 0, n, 1, .05, W) + rect(.025, .025, n - .05, .95, .035, BLUE)
    for i in range(n):
        q = [(.16, .1), (.5, .1), (.84, .5), (.5, .9), (.16, .9), (.5, .5)]
        s += poly([((i + x) if not flip else n - i - x, y) for x, y in q], W)
    return float(n), 1.0, s


def units(c, text, x, y, size, color, width=9):
    """Cifra con unidad. La L1 no tiene minúsculas: las unidades francesas van con la otra letra, más pequeñas."""
    i = len(text.rstrip('kmth'))
    a, b = text[:i], text[i:]
    if c != 'FR' or not b or not a or not a[0].isdigit():
        return fit(letter(c), text, x, y, size, color, width, .01)
    a = a.rstrip()
    wa, wb = L1.width(a, size, .01) + size * .25, ES.width(b, size * .8)
    k = min(1, width / (wa + wb))
    x -= (wa + wb) * k / 2
    return L1.draw(a, x, y, size, color, .01, 0, k) + ES.draw(b, x + wa * k, y, size * .8, color, 0, 0, k)


def roundel_text(c, t, color=K, size=.42):
    f = letter(c)
    return fit(f, t, .5, .5 + size / 2, size, color, .66 if len(t) < 3 else .7, .02 if c == 'FR' else 0)


SEM = lambda: (.34, .98, rect(0, 0, .34, .98, .06, K) + circle(.17, .18, .115, '#5a1216') + circle(.17, .49, .115, '#5a4708') + circle(.17, .80, .115, '#19d17a'))


# ---------- textos ----------
def cartouche(c, ref):
    """Número de la carretera: rojo nacional, amarillo departamental, blanco local; en España, naranja, verde y amarillo los autonómicos."""
    ink, bg = W, RED
    if c == 'FR' and ref[0] == 'D':
        ink, bg = K, YELLOW
    elif c == 'FR' and ref[0] not in 'NA':
        ink, bg = K, W
    elif c == 'ES' and ref.startswith('LV'):
        ink, bg = K, YELLOW
    elif c == 'ES' and ref.startswith('C-1'):
        bg = GREEN
    return ink, bg


def cartouche_plate(c, ref, size=.1):
    ink, bg = cartouche(c, ref)
    f = letter(c, ink == W)
    w, h = round(f.width(ref, size, size * TR * (c == 'FR')) + size * 1.1, 3), round(size * 1.7, 3)
    return w, h, rect(0, 0, w, h, .02, W if bg != W else K) + rect(.008, .008, w - .016, h - .016, .014, bg) + f.draw(ref, w / 2, h / 2 + size / 2, size, ink, size * TR * (c == 'FR'))


def town(c, name, end, road=None):
    """EB10/EB20 (negro sobre blanco, listel rojo; negro al salir) y S-500/S-510."""
    if c == 'FR':
        size, track, f, text = .125, .125 * TR * 1.2, L1, name.upper().replace('SAINTE-', 'STE-').replace('SAINT-', 'ST-')
        text = name.upper() if len(name) < 18 else text
        w, h = round(f.width(text, size, track) + size * 2.3, 3), round(size * 2.9, 3)
        edge, b = (K, .012) if end else (RED, .034)
    else:
        size, track, f, text = .15, 0, ES, name
        w, h = round(f.width(text, size) + size * 2.0, 3), round(size * 2.7, 3)
        edge, b = K, .014
    w = max(w, h * 1.5)
    s = rect(0, 0, w, h, .05, W) + rect(.01, .01, w - .02, h - .02, .042, edge) + rect(.01 + b, .01 + b, w - .02 - 2 * b, h - .02 - 2 * b, .03, W)
    s += f.draw(text, w / 2, h / 2 + size / 2, size, K, track)
    if end:
        s += line(f'M{h * .32:.3f} {h * .86:.3f} L{w - h * .32:.3f} {h * .14:.3f}', .045, RED)
    return w, h, s


def italic(name, size=.1, sub=None, water=False):
    """E31 y E32: lugares y ríos, blanco en cursiva sobre negro."""
    t = size * TR
    w = L4.width(name, size, t)
    if sub:
        w = max(w, L4.width(sub, size * .7, t * .7))
    extra = size * 2.0 if water else 0
    w, h = round(w + extra + size * 1.4, 3), round(size * (2.1 if not sub else 3.3), 3)
    s = rect(0, 0, w, h, .035, W) + rect(.008, .008, w - .016, h - .016, .03, K)
    x = (w + extra) / 2
    s += L4.draw(name, x, (h / 2 + size / 2) if not sub else size * 1.55, size, W, t)
    if sub:
        s += L4.draw(sub, x, size * 2.75, size * .7, W, t * .7)
    if water:
        for k in range(3):
            y = h * (.3 + .2 * k)
            s += rline(f'M{size * .6:.3f} {y:.3f} q{size * .2:.3f} {-size * .28:.3f} {size * .4:.3f} 0 t{size * .4:.3f} 0 t{size * .4:.3f} 0 t{size * .4:.3f} 0', size * .1, W)
    return w, h, s


def es_brown(name, sub=None, size=.15):
    """Río o puerto en España, como el que describe OpenStreetMap en Arriu Garona: blanco sobre marrón."""
    w = max(ES.width(name, size), ES.width(sub, size * .8) if sub else 0)
    w, h = round(w + size * 1.6, 3), round(.4 if not sub else .6, 3)
    s = rect(0, 0, w, h, .045, W) + rect(.014, .014, w - .028, h - .028, .035, BROWN)
    if sub:
        return w, h, s + ES.draw(name, w / 2, .25, size, W) + ES.draw(sub, w / 2, .47, size * .8, W)
    return w, h, s + ES.draw(name, w / 2, h / 2 + size / 2, size, W)


def milestone(c, road, km):
    """S-572: cabeza del color de la carretera."""
    ink, bg = cartouche(c, road) if road else (W, RED)
    w, h = .4, .6
    s = rect(0, 0, w, h, .03, W) + rect(.01, .01, w - .02, .2, .022, bg) + rect(.01, .12, w - .02, .1, 0, bg)
    return w, h, s + fit(ES, road, w / 2, .152, .074, ink, .34) + ES.draw('km', w / 2, .325, .06, K) + ES.draw(km, w / 2, .52, .14, K)


def borne(ref, pr):
    """Cara de la borne E52/E53/E54: cabeza redonda de color con la carretera, y el punto kilométrico."""
    ink, bg = cartouche('FR', ref)
    w, h = .34, .6
    d = f'M0 {h} L0 .17 A.17 .17 0 0 1 .34 .17 L.34 {h} Z'
    s = shape(d, '#eceae2') + f'<clipPath id="a"><path d="{d}"/></clipPath><g clip-path="url(#a)">{rect(0, 0, w, .22, 0, bg)}</g>'
    return w, h, s + fit(letter('FR', ink == W), ref, w / 2, .18, .075, ink, .27, .006) + L1.draw(pr, w / 2, .44, .13, K, .012)





def dest_text(c, t):
    return t.upper() if c == 'FR' else t


def kind_color(c, kind):
    """Fondo y tinta de una dirección: v = itinerario verde (FR), a = autopista, b = blanco, l = lugar en cursiva."""
    return {'v': (GREEN, W), 'a': (BLUE, W)}.get(kind, (W, K))


def flag(c, name, dist, side, kind, width):
    """Flecha D21a o S-300. `side`: d o i. Ancho común a todo el grupo; la distancia va junto a la punta."""
    bg, ink = kind_color(c, kind)
    if c == 'FR':
        size = .125 if ink == W else .1
        f, text = (L4, name) if kind == 'l' else (letter('FR', ink == W), name.upper())
        t = size * TR
    else:
        size, f, text, t = .13, ES, name, 0
    h = .29 if c == 'FR' and ink == W else .25 if c == 'FR' else .32
    tip = h * .42
    w = width
    def sil(i, fill):
        p = [(i, i), (w - tip - i * .4, i), (w - i * 1.3, h / 2), (w - tip - i * .4, h - i), (i, h - i)]
        if side == 'i':
            p = [(w - x, y) for x, y in p]
        return poly(p, fill, f'stroke="{fill}" stroke-width=".02" stroke-linejoin="round"')
    s = sil(.011, W if ink == W else K) + sil(.026 if ink == W else .024, bg)
    y = h / 2 + size / 2
    pad = size * .75
    s += f.draw(text, pad if side == 'd' else w - pad, y, size, ink, t, 0 if side == 'd' else 1)
    if dist:
        n = L1 if c == 'FR' and ink != W else f
        s += (n if kind != 'l' else L4).draw(dist, w - tip - size * .15 if side == 'd' else tip + size * .15, y, size, ink, t, 1 if side == 'd' else 0)
    return w, h, s


def flag_width(c, name, dist, kind):
    size = (.125 if kind in 'va' else .1) if c == 'FR' else .13
    f = ES if c == 'ES' else L4 if kind == 'l' else letter('FR', kind in 'va')
    text = name.upper() if c == 'FR' and kind != 'l' else name
    t = size * TR if c == 'FR' else 0
    h = .29 if c == 'FR' and kind in 'va' else .25 if c == 'FR' else .32
    return f.width(text, size, t) + (f.width(dist, size, t) + size * 1.1 if dist else 0) + size * .9 + h * .42 + size * .3


def diagram(c, arms, note):
    """Croquis de la glorieta (D42b, S-200): brazos con su ángulo real y su destino. `arms`: [(ángulo, clase, nombre)], 0 = de frente."""
    size, tr = (.1, .1 * TR) if c == 'FR' else (.115, 0)
    R, todo, left, right, top = .42, [], .5, .5, .30
    for a, kind, name in arms:
        q = math.radians(90 - a)
        u, v = math.cos(q), -math.sin(q)
        ink = kind_color(c, kind)[1]
        text = dest_text(c, name)
        tw = letter(c, ink == W).width(text, size, tr)
        over = abs(u) < .4 and v < 0
        if over:
            x, y, top = u * R - tw / 2, v * (R + .1), top
        else:
            x, y = (u * R + .11 if u > 0 else u * R - .11 - tw), v * R + size / 2
        left, right = max(left, -x + .12), max(right, x + tw + .12)
        todo.append([u, v, kind, ink, text, tw, x, y])
    w, cx = round(left + right, 3), left
    h, cy = 1.55, .78
    s = rect(0, 0, w, h, .07, W) + rect(.014, .014, w - .028, h - .028, .058, K) + rect(.036, .036, w - .072, h - .072, .045, W)
    s += line(f'M{cx:.3f} {h - .09} L{cx:.3f} {cy + .17}', .085) + f'<circle cx="{cx:.3f}" cy="{cy}" r=".17" fill="none" stroke="{K}" stroke-width=".06"/>'
    for u, v, kind, ink, text, tw, x, y in todo:
        s += line(f'M{cx + u * .17:.3f} {cy + v * .17:.3f} L{cx + u * (R - .09):.3f} {cy + v * (R - .09):.3f}', .06) + head(cx + u * (R - .07), cy + v * (R - .07), math.degrees(math.atan2(-v, u)), .09, K)
        if ink == W:
            s += rect(cx + x - .035, cy + y - size - .035, tw + .07, size + .07, .02, kind_color(c, kind)[0])
        s += letter(c, ink == W).draw(text, cx + x, cy + y, size, ink, tr, 0)
    if note:
        s += rect(.06, h - .2, .46, .14, 0, K) + rect(.068, h - .192, .444, .124, 0, W) + units(c, note, .29, h - .095, .07, K)
    return w, h, s


def rows(c, lines, ref=None):
    """Preseñalización por renglones (D43, S-220): flecha y destino."""
    size = .1 if c == 'FR' else .125
    tr = size * TR if c == 'FR' else 0
    wid = lambda t, kind: letter(c, kind in 'va').width(dest_text(c, t), size, tr)
    w = round(max(wid(t, k) for _, k, t in lines) + size * 4.1, 3)
    rh = round(size * 2.1, 3)
    h = round(rh * len(lines) + .02 * (len(lines) - 1), 3)
    s = ''
    for i, (a, kind, t) in enumerate(lines):
        bg, ink = kind_color(c, kind)
        y = i * (rh + .02)
        s += rect(0, y, w, rh, .03, W) + rect(.008, y + .008, w - .016, rh - .016, .024, W if ink == W else K) + rect(.018, y + .018, w - .036, rh - .036, .018, bg)
        left = a == 180 or a == 135
        ax = size * 1.5 if left else w - size * 1.5
        m = y + rh / 2
        q = math.radians(a)
        dx, dy = math.cos(q) * size * .62, -math.sin(q) * size * .62
        s += line(f'M{ax - dx:.3f} {m - dy:.3f} L{ax + dx * .5:.3f} {m + dy * .5:.3f}', size * .28, ink) + head(ax + dx * .55, m + dy * .55, a, size * .5, ink)
        f = letter(c, ink == W)
        s += f.draw(dest_text(c, t), (w + (size * 2 if left else -size * 2)) / 2, m + size / 2, size, ink, tr)
    return w, h, s


def plate(c, text, arrows=False):
    f = letter(c)
    size = .1
    w = round(max(f.width(text, size, .006) + .14 + (.18 if arrows else 0), .5), 3)
    h = .2 if c == 'FR' else .25
    s = rect(0, 0, w, h, .03, K) + rect(.01, .01, w - .02, h - .02, .022, W) + units(c, text, w / 2, h / 2 + size / 2, size, K)
    if arrows:
        s += ''.join(line(f'M{x:.3f} {h * .78} L{x:.3f} {h * .4}', .018) + head(x, h * .36, 90, .042, K) for x in (.065, w - .065))
    return w, h, s


def country(c, name):
    def star(cx, cy, r):
        return poly([(cx + (r if i % 2 == 0 else r * .382) * math.sin(i * math.pi / 5), cy - (r if i % 2 == 0 else r * .382) * math.cos(i * math.pi / 5)) for i in range(10)], '#fbe81f')
    side, q, r = 1.3, .65, 1.3 * .372
    s = rect(0, 0, side, side, .07, W) + rect(.035, .035, side - .07, side - .07, .045, '#2f4d97') + ''.join(star(q + r * math.sin(k * math.pi / 6), q - r * math.cos(k * math.pi / 6), side * .05) for k in range(12))
    size = .125 if c == 'FR' else .1
    return side, side, s + letter(c, True).draw(name, q, q + size / 2, size, W, .03 if c == 'FR' else .008)


def no_trucks():
    return truck(.5, .53, .0205)


def zone_sign(c, title, value, end):
    """B30/B51 y S-30/S-31: círculo de 30 sobre placa blanca."""
    w, h = .78, 1.0
    s = rect(0, 0, w, h, .06, K) + rect(.012, .012, w - .024, h - .024, .05, W)
    f = letter(c)
    g = lambda col: circle(.39, .62, .30, col) + circle(.39, .62, .222, W)
    s += f.draw(title, w / 2, .21, .12, GREY if end else K, .012)
    s += g(GREY if end else RED) + f.draw(value, .39, .62 + .12, .24, GREY if end else K, .01)
    if end:
        s += line(f'M.1 {h - .08} L{w - .1} .08', .06, K)
    return w, h, s


def meeting(end):
    """B52/B53 y S-28/S-29: zona de encuentro o calle residencial."""
    w, h = .9, 1.0
    s = rect(0, 0, w, h, .06, W) + rect(.018, .018, w - .036, h - .036, .045, BLUE)
    s += shape('M.52 .52 L.52 .28 L.67 .15 L.82 .28 L.82 .52 Z', W) + rect(.60, .36, .08, .16, 0, BLUE)
    s += person(.25, .60, .0148, color=W) + person(.44, .58, .0095, -1, W) + move(car_side(0, 0, .0135, W).replace(W + '"/><g', W + '"/><g'), .62, .80)
    s += rect(.06, .885, w - .12, .018, 0, W)
    if end:
        s += line(f'M.06 {h - .06} L{w - .06} .06', .07, RED)
    return w, h, s






# ---------- catálogo ----------
TRI = dict(A1a='curva_d', A1b='curva_i', A1c='curvas_d', A1d='curvas_i', A2a='badenes', A2b='resalto', A3='estrecha', A3a='estrecha_d', A3b='estrecha_i', A4='desliza',
           A7='barrera', A8='tren', A13a='ninos', A13b='peaton', A14='peligro', A15a='vaca', A15b='ciervo', A17='semaforo', A18='doble', A19='rocas', A21='bici',
           AB1='cruce_aspa', AB2='cruce_prioridad', AB25='rotonda', hielo='hielo')
# Equivalencia española de cada señal; el dibujo es el mismo con su tamaño y su letra.
ES_CODE = dict(A1a='P-13a', A1b='P-13b', A1c='P-14a', A1d='P-14b', A2a='P-15', A2b='P-15a', A3='P-17', A3a='P-17a', A3b='P-17b', A4='P-19', A7='P-7', A8='P-8', A13a='P-21', A13b='P-20',
               A14='P-50', A15a='P-23', A15b='P-24', A17='P-3', A18='P-25', A19='P-26', A21='P-22', AB1='P-2', AB2='P-1', AB25='P-4', hielo='P-34', A16='P-16', AB4='R-2', AB3a='R-1', AB6='R-3',
               AB7='R-4', B14='R-301', B33='R-501', B31='R-500', B3='R-305', B34='R-502', B1='R-101', B0='R-100', B13='R-201', B12='R-205', B11='R-204', B8='R-106', C12='S-11', B21='R-402', B21a='R-401',
               B15='R-5', C18='R-6', B26='R-412', B6d='R-307', C1a='S-17', C6='S-19', C13a='S-15a', C20a='S-13', C27='P-15a', C111='S-5', C4a='S-7', B30='S-30', B51='S-31', B52='S-28', B53='S-29',
               CE15='S-105', CE2='S-100', J4='panel direccional', EB10='S-500', EB20='S-510', E32='S-520', col='S-520', hito='S-572', D21='S-300', D42='S-200', D43='S-220', M='S-800', E39='S-920', ceda_a='R-1', stop_a='R-1')
CODE = dict(B21='B21-1', B21a='B21a1', hito='E52-E54', col='E31', hielo='A4', CE2='CE1', M='M', D42='D42b', ceda_a='AB3b', stop_a='AB5', vel='SI', pmv='PMV', occ='EB10 (occitano)', fin_occ='EB20 (occitano)', cart='E42-E44', sem='R11', camara='SR3', E36='E36a')


@functools.lru_cache(None)
def dibuja(key):
    c, t, *d = key.split('|')
    fr = c == 'FR'
    if t in TRI:
        return triangle(c, PIC[TRI[t]])
    if t == 'A16':
        return triangle(c, slope(d[0], d[1] == 's'))
    if t in ('AB3a', 'AB3b', 'AB5', 'ceda_a', 'stop_a'):
        return triangle(c, '', up=False)
    if t == 'AB4':
        f = L2 if fr else ES
        return 1.0, 1.0, oct_(1, W) + oct_(.955, RED) + fit(f, 'STOP', .5, .5 + .165, .33, W, .80, .02)
    if t in ('AB6', 'AB7'):
        r = lambda k, col, q: turn(rect(.5 - k, .5 - k, 2 * k, 2 * k, q, col), 45, .5, .5)
        s = r(.35, K, .05) + r(.34, W, .045) + r(.225, K, .02) + r(.217, SIGNAL_Y, .015)
        return 1.0, 1.0, s + (bar(45, .13) if t == 'AB7' else '')
    if t == 'B14':
        return disc(c, W, roundel_text(c, d[0]), .1)
    if t == 'B33':
        return 1.0, 1.0, circle(.5, .5, .5, W) + circle(.5, .5, .487, K) + circle(.5, .5, .472, W) + roundel_text(c, d[0], GREY) + (bar(45, .1) if fr else ''.join(move(bar(45, .02), q, q) for q in (-.06, -.03, 0, .03, .06)))
    if t == 'B31':
        return 1.0, 1.0, circle(.5, .5, .5, W) + circle(.5, .5, .487, K) + circle(.5, .5, .472, W) + (bar(45, .14) if fr else ''.join(move(bar(45, .02), q, q) for q in (-.06, -.03, 0, .03, .06)))
    if t == 'B3':
        return disc(c, W, car_front(.345, .5, .0115, RED) + car_front(.655, .5, .0115, K), .1)
    if t == 'B34':
        return 1.0, 1.0, circle(.5, .5, .5, W) + circle(.5, .5, .487, K) + circle(.5, .5, .472, W) + car_front(.345, .5, .0115, GREY) + car_front(.655, .5, .0115, GREY) + bar(45, .1 if fr else .07)
    if t == 'B1':
        return disc(c, W, rect(.15, .41, .70, .18, 0, W))
    if t == 'B0':
        return disc(c, W, '', .1)
    if t == 'B13':
        return disc(c, W, units(c, d[0], .5, .5 + .14, .28, K, .68), .1)
    if t == 'B12':
        return disc(c, W, units(c, d[0], .5, .5 + .125, .25, K, .6) + poly([(.42, .15), (.58, .15), (.5, .28)], K) + poly([(.42, .85), (.58, .85), (.5, .72)], K), .1)
    if t == 'B11':
        return disc(c, W, units(c, d[0], .5, .5 + .115, .23, K, .42) + poly([(.14, .42), (.14, .58), (.26, .5)], K) + poly([(.86, .42), (.86, .58), (.74, .5)], K), .1)
    if t == 'B8':
        return disc(c, W, no_trucks(), .1)
    if t == 'B6d':
        return disc(c, BLUE, bar(45, .09, RED, .42) + bar(-45, .09, RED, .42), .09)
    if t == 'B15':
        return disc(c, W, line('M.37 .78 L.37 .40', .09, RED) + head(.37, .36, 90, .14, RED) + line('M.63 .22 L.63 .60', .09, K) + head(.63, .64, -90, .14, K), .1)
    if t == 'C18':
        return square(BLUE, line('M.66 .85 L.66 .40', .12, W) + head(.66, .33, 90, .17, W) + line('M.32 .18 L.32 .62', .08, RED) + head(.32, .67, -90, .12, RED))
    if t == 'B21':
        return disc(c, W, arrow('M.17 .5 L.62 .5', (.66, .5), 0) if fr else ''.join(turn(line('M.5 .22 A.28 .28 0 0 0 .258 .36', .085, W) + head(.235, .40, -118, .12, W), 120 * i, .5, .5) for i in range(3)), None, BLUE)
    if t == 'B21a':
        return disc(c, W, turn(arrow('M.17 .5 L.62 .5', (.66, .5), 0), 45, .5, .5), None, BLUE)
    if t == 'B26':
        return disc(c, W, f'<circle cx=".5" cy=".5" r=".27" fill="none" stroke="{W}" stroke-width=".12"/>' + ''.join(turn(line('M.5 .14 L.5 .33 M.45 .18 L.55 .28', .03, K), 45 * i, .5, .5) for i in range(8)), None, BLUE)
    if t == 'C12':
        return square(BLUE, line('M.5 .88 L.5 .40', .17, W) + head(.5, .34, 90, .23, W)) 
    if t == 'C13a':
        return square(BLUE, rect(.43, .36, .14, .52, 0, W) + rect(.26, .17, .48, .19, 0, RED) + rect(.25, .16, .5, .01, 0, W) + rect(.25, .355, .5, .01, 0, W))
    if t == 'C1a':
        return square(BLUE, letter(c, True).draw('P', .5, .5 + .32, .64, W))
    if t == 'C6':
        return square(BLUE, rect(.15, .15, .7, .7, .02, W) + pbus(.5, .52, 1.55))
    if t == 'C20a':
        return crossing_square()
    if t == 'C27':
        return square(BLUE, shape('M.1 .80 L.1 .74 C.3 .74 .36 .5 .5 .5 C.64 .5 .7 .74 .9 .74 L.9 .80 Z', W) + move(car_side(0, 0, .0135, W), .5, .42))
    if t == 'C111':
        return square(BLUE, shape('M.12 .84 L.12 .46 A.38 .36 0 0 1 .88 .46 L.88 .84 Z', W) + shape('M.2 .84 L.2 .47 A.3 .28 0 0 1 .8 .47 L.8 .84 Z', K) + shape('M.40 .84 L.47 .55 L.53 .55 L.60 .84 Z', W))
    if t == 'C4a':
        return square(BLUE, fit(letter(c, True), d[0], .5, .5 + .2, .4, W, .74, .02))
    if t == 'CE15':
        s = rect(.15, .15, .7, .7, .02, W) + rect(.28, .24, .28, .5, .03, K) + rect(.325, .29, .19, .14, .01, W) + rect(.24, .72, .36, .05, 0, K)
        return square(BLUE, s + rline('M.56 .44 L.62 .44 L.62 .64 Q.66 .70 .70 .64 L.70 .40 L.64 .32', .035))
    if t == 'CE2':
        return square(BLUE, rect(.15, .15, .7, .7, .02, W) + (rect(.43, .26, .14, .48, 0, RED) + rect(.26, .43, .48, .14, 0, RED) if d[:1] != ['H'] else letter(c, True).draw('H', .5, .5 + .24, .48, K)))
    if t == 'B30':
        return zone_sign(c, 'ZONE' if fr else 'ZONA', d[0], False)
    if t == 'B51':
        return zone_sign(c, 'ZONE' if fr else 'ZONA', d[0], True)
    if t in ('B52', 'B53'):
        return meeting(t == 'B53')
    if t == 'J4':
        return chevrons(int(d[0]), d[1] == 'i')
    if t == 'J10':
        # Bandas que bajan hacia la calzada: a la izquierda si la baliza está en el lado derecho.
        s = rect(0, 0, .2, 1, .01, W)
        for i in range(int(d[0])):
            a, b = (.1, 0) if d[1] == 'd' else (0, .1)
            y = .08 + i * .15
            s += poly([(0, y + a), (.2, y + b), (.2, y + b + .08), (0, y + a + .08)], RED)
        return .2, 1.0, s
    if t == 'J5':
        return square(BLUE, turn(arrow('M.17 .5 L.62 .5', (.66, .5), 0), 45, .5, .5))
    if t in ('EB10', 'EB20'):
        return town(c, d[0], t == 'EB20')
    if t in ('occ', 'fin_occ'):
        return town(c, d[0], t == 'fin_occ')
    if t == 'cart':
        return cartouche_plate(c, d[0])
    if t == 'E31':
        return italic(d[0])
    if t == 'E32':
        return italic(d[0], water=True) if fr else es_brown(d[0])
    if t == 'col':
        return italic(d[0], sub=f'altitude {d[1]} m' if d[1] else None) if fr else es_brown(d[0], f'{d[1]} m' if d[1] else None)
    if t == 'hito':
        return borne(d[0], d[1]) if fr else milestone(c, d[0], d[1])
    if t == 'D21':
        return flag(c, d[0], d[1], d[2], d[3], float(d[4]))
    if t == 'D42':
        return diagram(c, [(float(a), k, n) for a, k, n in (q.split('~') for q in d[1].split('^'))], d[0])
    if t == 'D43':
        return rows(c, [(int(a), k, n) for a, k, n in (q.split('~') for q in d[0].split('^'))])
    if t == 'M':
        return plate(c, d[0], len(d) > 1 and d[1] == 'f')
    if t == 'E39':
        return country(c, d[0])
    if t == 'E36':
        size = .125
        w = round(L4.width(d[0], size, size * TR) + .3, 3)
        return w, .34, rect(0, 0, w, .34, .05, '#f2e500') + rect(.014, .014, w - .028, .312, .04, BLUE) + L4.draw(d[0], w / 2, .17 + size / 2, size, '#f2e500', size * TR)
    if t == 'sem':
        return SEM()
    if t == 'pmv':
        return 2.4, 1.0, rect(0, 0, 2.4, 1.0, .05, '#3a3d40') + rect(.06, .06, 2.28, .88, .02, '#0c0d0e')
    if t == 'vel':
        return .8, 1.0, rect(0, 0, .8, 1, .05, W) + rect(.014, .014, .772, .972, .04, '#e9e9e6') + rect(.09, .34, .62, .5, .03, '#0c0d0e') + fit(letter(c), 'VOTRE VITESSE' if fr else 'LA SEVA VELOCITAT', .4, .22, .085, K, .66, .004)
    raise KeyError(key)


# Tamaño real: lado, diámetro o ancho en metros según el entorno (campo, poblado).
SIZE_FR = dict(tri=(1.0, .7), disc=(.85, .65), oct=(.8, .6), sq=(.7, .5), zone=(.7 / .78, .5 / .78))
SIZE_ES = dict(tri=(.9, .7), disc=(.6, .6), oct=(.6, .6), sq=(.6, .6), zone=(.77, .77))


def family(key):
    t = key.split('|')[1]
    if t in TRI or t in ('A16', 'AB3a', 'ceda_a', 'stop_a'):
        return 'tri'
    if t == 'AB4':
        return 'oct'
    if t in ('B30', 'B51', 'B52', 'B53'):
        return 'zone'
    if t in ('B14', 'B33', 'B31', 'B3', 'B34', 'B1', 'B0', 'B13', 'B12', 'B11', 'B8', 'B6d', 'B15', 'B21', 'B21a', 'B26'):
        return 'disc'
    if t in ('AB6', 'AB7', 'C18', 'C12', 'C13a', 'C1a', 'C6', 'C20a', 'C27', 'C111', 'C4a', 'CE15', 'CE2', 'J5'):
        return 'sq'
    return None


def tamano(key, urban):
    """Ancho y alto en la calle."""
    w, h, _ = dibuja(key)
    c, t, *_ = key.split('|')
    f = family(key)
    k = (SIZE_FR if c == 'FR' else SIZE_ES)[f][urban] if f else 1
    if t in ('AB6', 'AB7'):
        k *= 1.3  # el cuadrado va de punta: su lado es el del cuadro
    if t == 'J4':
        k = .6 if not urban else .4
    return w * k, h * k


def codigo(key):
    c, t, *_ = key.split('|')
    return ES_CODE.get(t, t) if c == 'ES' else CODE.get(t, t)
