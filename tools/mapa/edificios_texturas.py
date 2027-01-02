"""Dibuja las texturas de los edificios: public/mundo/mapa/edificios.webp (color), edificios-a.webp (relieve o recorte) y edificios.json.

Todo está dibujado por este código: no hay fotos. Materiales: 4 x 4 m que se repiten, con el relieve en el segundo archivo.
Huecos: 2,6 x 2,6 m desde la línea de suelo; en el segundo archivo 0 es nada, 200 cristal y 255 macizo.
"""
import json
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy.spatial import cKDTree

from zona import OUT

N, SPAN, M = 512, 4.0, 2.6
rng = np.random.default_rng(7)
Y, X = np.mgrid[0:N, 0:N] / N * SPAN  # metros; la fila 0 es lo alto


def noise(lo, hi, seed, aniso=1.0):
    """Ruido que se repite, con ondas de `lo` a `hi` metros. Media 0, desviación 1."""
    r = np.random.default_rng(seed)
    f = np.fft.fftfreq(N, SPAN / N)
    fx, fy = np.meshgrid(f, f * aniso)
    k = np.hypot(fx, fy)
    w = np.where((k > 1 / hi) & (k < 1 / lo), 1 / np.maximum(k, 1e-6), 0)
    v = np.fft.ifft2(np.fft.fft2(r.normal(size=(N, N))) * w).real
    return (v - v.mean()) / v.std()


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def courses(heights, width, warp, joint, seed, offset=None):
    """Hiladas de piezas de ancho variable: número de pieza, distancia a la junta (m) y fracción dentro de la pieza."""
    r = np.random.default_rng(seed)
    wx, wy = warp * noise(.22, .9, seed + 1), warp * noise(.22, .9, seed + 2)
    x, y = (X + wx) % SPAN, (Y + wy) % SPAN
    h = np.array(heights, float)
    top = np.concatenate([[0], np.cumsum(h / h.sum() * SPAN)])
    row = np.clip(np.searchsorted(top, y, 'right') - 1, 0, len(h) - 1)
    ident, dist, fx, fy = np.zeros((N, N), int), np.zeros((N, N)), np.zeros((N, N)), np.zeros((N, N))
    base = 0
    for k in range(len(h)):
        m = row == k
        n = max(3, round(SPAN / (width(r) if callable(width) else width)))
        w = r.uniform(.6, 1.4, n) if callable(width) else np.ones(n)
        e = np.concatenate([[0], np.cumsum(w / w.sum() * SPAN)])
        sh = r.uniform(0, SPAN) if offset is None else offset * (k % 2)
        q = (x[m] + sh) % SPAN
        c = np.clip(np.searchsorted(e, q, 'right') - 1, 0, n - 1)
        a, b = e[c], e[c + 1]
        ident[m] = base + c
        dx, dy = np.minimum(q - a, b - q), np.minimum(y[m] - top[k], top[k + 1] - y[m])
        rad = .035 if callable(width) else .02
        gx, gy = np.maximum(rad - dx, 0), np.maximum(rad - dy, 0)
        dist[m] = np.minimum(np.minimum(dx, dy), rad - np.hypot(gx, gy))
        fx[m], fy[m] = (q - a) / (b - a), (y[m] - top[k]) / (top[k + 1] - top[k])
        base += n
    return ident, dist - joint / 2, fx, fy, base


def palette(ident, n, colours, weights, spread, seed):
    r = np.random.default_rng(seed)
    c = np.array(colours, float)[r.choice(len(colours), n, p=np.array(weights) / sum(weights))]
    c = c * (1 + spread * r.normal(size=(n, 1))) + r.normal(size=(n, 3)) * 1.6
    return c[ident % n]


def mix(a, b, t):
    return a * (1 - t[..., None]) + np.asarray(b, float) * t[..., None]


def masonry(heights, width, warp, joint, colours, weights, mortar, seed, spread=.1, depth=1.0):
    ident, d, fx, fy, n = courses(heights, width, warp, joint, seed)
    stone = palette(ident, n, colours, weights, spread, seed + 5)
    g, f = noise(.02, .2, seed + 6), noise(.008, .04, seed + 7)
    stone = stone * (1 + .07 * g + .05 * f)[..., None]
    lift = np.random.default_rng(seed + 8).uniform(.55, 1, n)[ident % n]
    edge = smooth(-.004, .012, d)
    h = edge * (.55 + .35 * lift * smooth(0, .05, d)) + .05 * g * edge + .15 * (1 - edge) + .03 * f
    # Luz desde arriba ya horneada: junta oscura bajo cada piedra.
    col = mix(np.asarray(mortar) * (1 + .06 * g + .04 * f)[..., None], stone, edge)
    lit = np.clip(1 + depth * 2.2 * (np.roll(h, -2, 0) - np.roll(h, 2, 0)) * -.25, .72, 1.18)
    return col * lit[..., None] * (.82 + .18 * smooth(-.012, .02, d))[..., None], h


def galets(seed):
    """Canto rodado y caliza tomados con mucho mortero, como en el Comminges."""
    r = np.random.default_rng(seed)
    pts = (np.stack(np.meshgrid(np.arange(26), np.arange(36)), -1).reshape(-1, 2) + r.uniform(-.38, .38, (936, 2)))
    pts[:, 0] += .5 * (np.round(pts[:, 1]) % 2)
    pts = pts / [26, 36] * SPAN
    al = np.array([1, 1.45])
    every = np.concatenate([pts + [i * SPAN, j * SPAN] for i in (-1, 0, 1) for j in (-1, 0, 1)]) * al
    q = np.stack([X + .012 * noise(.1, .6, seed), Y + .012 * noise(.1, .6, seed + 1)], -1) * al
    d, i = cKDTree(every).query(q.reshape(-1, 2), k=2)
    gap = ((d[:, 1] - d[:, 0]) / 2).reshape(N, N)
    ident = (i[:, 0] % 936).reshape(N, N)
    stone = palette(ident, 936, [(176, 164, 140), (150, 142, 128), (196, 182, 152), (128, 122, 114), (182, 150, 118)], [4, 3, 3, 2, 1], .08, seed)
    g, f = noise(.02, .2, seed + 2), noise(.008, .04, seed + 3)
    e = smooth(.006, .02, gap)
    h = .2 + e * (.35 + .4 * smooth(.01, .06, gap)) + .03 * f
    c = mix(np.array((192, 178, 150)) * (1 + .05 * g + .05 * f)[..., None], stone * (1 + .07 * g + .04 * f)[..., None], e)
    return c * (.84 + .16 * smooth(0, .05, np.abs(gap - .012)))[..., None], h


def plaster(seed, rough, stain):
    g, f, s = noise(.3, 3.9, seed), noise(.008, .05, seed + 1), noise(.1, 3, seed + 2, .25)
    v = 232 * (1 + .012 * g + .012 * rough * f - stain * np.maximum(s - .4, 0))
    c = np.stack([v, v * .995, v * .985], -1)
    return c, .5 + .1 * rough * f + .05 * g


def planks(width, seed, base, horizontal=False, spread=.14):
    x = (Y if horizontal else X)
    y = (X if horizontal else Y)
    n = round(SPAN / width)
    k = np.floor(x / SPAN * n).astype(int) % n
    d = np.minimum(x / SPAN * n % 1, 1 - x / SPAN * n % 1) * SPAN / n
    r = np.random.default_rng(seed)
    tone = 1 + spread * r.normal(size=n)[k]
    grain = noise(.006, .5, seed, .04 if not horizontal else 1)
    if horizontal:
        grain = noise(.006, .5, seed, .04).T
    knots = np.maximum(noise(.05, .25, seed + 1) - 1.7, 0)
    e = smooth(.001, .007, d)
    c = np.array(base, float) * (tone * (1 + .1 * grain - .2 * knots))[..., None] * (.4 + .6 * e)[..., None]
    return c, .2 + .6 * e + .05 * grain


def slate(seed):
    row, wide = .2, .26
    rows = round(SPAN / row)
    y = (Y + .005 * noise(.08, .5, seed)) % SPAN
    k = np.floor(y / row).astype(int) % rows
    fy = y / row % 1  # 0 arriba, 1 borde inferior visto
    r = np.random.default_rng(seed)
    n = round(SPAN / wide)
    sh = r.uniform(0, 1, rows)[k]
    q = (X / SPAN * n + sh + .03 * noise(.1, .6, seed + 1)) % n
    c = np.floor(q).astype(int)
    fx = q % 1
    ident = k * n + c
    drop = r.uniform(-.12, .1, rows * n)[ident]
    fy2 = fy - drop
    e = smooth(.0, .03, np.minimum(fx, 1 - fx))
    col = palette(ident, rows * n, [(104, 107, 111), (92, 95, 100), (122, 124, 125), (110, 107, 102), (80, 84, 89)], [5, 4, 3, 2, 2], .1, seed + 2)
    col = col * (1 + .05 * noise(.01, .2, seed + 3) + .04 * noise(.3, 3, seed + 4))[..., None]
    shade = (.52 + .48 * smooth(.0, .24, fy2)) * (.72 + .28 * e) * (1 + .18 * smooth(.9, 1, fy2))
    lichen = smooth(1.5, 2.3, noise(.02, .5, seed + 9))
    col = mix(col, (150, 150, 122), .45 * lichen)
    return col * shade[..., None], np.clip(.15 + .7 * fy2, 0, 1) * (.6 + .4 * e)


def canal(seed):
    """Teja curva: canales de 20 cm."""
    n, rows = 20, 11
    u = X / SPAN * n
    c = np.floor(u).astype(int) % n
    a = (u % 1 - .5) * 2
    r = np.random.default_rng(seed)
    y = Y / SPAN * rows + .12 * r.uniform(-1, 1, n)[c]
    k, fy = np.floor(y).astype(int) % rows, y % 1
    h = np.sqrt(np.clip(1 - (a / .78) ** 2, 0, 1))
    col = palette(k * n + c, n * rows, [(184, 118, 86), (168, 102, 74), (198, 140, 104), (150, 100, 80), (176, 130, 104)], [5, 4, 3, 2, 2], .1, seed)
    dark = smooth(.9, 2.2, noise(.1, 2, seed + 4))
    col = mix(col * (1 + .06 * noise(.01, .2, seed + 2))[..., None], (96, 84, 74), .5 * dark)
    return col * ((.42 + .58 * h ** .7) * (.62 + .38 * smooth(0, .14, fy)))[..., None], .1 + .7 * h + .15 * fy


def flat_tile(seed):
    """Teja mecánica: piezas de 22 x 34 cm con su nervio."""
    n, rows = 18, 12
    u, y = X / SPAN * n, Y / SPAN * rows
    c, k = np.floor(u).astype(int) % n, np.floor(y).astype(int) % rows
    a, fy = u % 1, y % 1
    rib = np.exp(-((a - .12) / .09) ** 2) + .5 * np.exp(-((a - .56) / .07) ** 2)
    col = palette(k * n + c, n * rows, [(172, 104, 78), (160, 94, 70), (184, 118, 90), (146, 92, 74)], [5, 4, 3, 2], .07, seed)
    col = mix(col * (1 + .05 * noise(.01, .2, seed + 2))[..., None], (98, 86, 78), .5 * smooth(.9, 2.3, noise(.1, 2, seed + 4)))
    return col * ((.72 + .3 * np.minimum(rib, 1)) * (.55 + .45 * smooth(0, .13, fy)) * (.7 + .3 * smooth(0, .05, a)))[..., None], .2 + .4 * rib + .35 * fy


def sheet(seed, pitch):
    a = X / SPAN * round(SPAN / pitch) % 1
    rib = smooth(.0, .1, a) * (1 - smooth(.28, .38, a))
    v = 205 * (.86 + .14 * rib) * (1 - .28 * np.exp(-((a - .42) / .035) ** 2)) * (1 + .02 * noise(.05, 3, seed, .1))
    return np.repeat(v[..., None], 3, 2), .2 + .6 * rib


def concrete(seed):
    g, f = noise(.05, 3, seed), noise(.008, .06, seed + 1)
    line = np.minimum(Y % 1.0, 1 - Y % 1.0) < .006
    v = 168 * (1 + .035 * g + .03 * f) * (1 - .25 * line)
    return np.stack([v, v * .985, v * .955], -1), .5 + .08 * f - .2 * line


def gravel(seed):
    f, g = noise(.008, .05, seed), noise(.1, 3, seed + 1)
    v = 150 * (1 + .16 * f + .05 * g)
    return np.stack([v, v * .98, v * .94], -1), .5 + .2 * f


def materials():
    r = np.random.default_rng(3)
    rub = lambda n, lo, hi: r.uniform(lo, hi, n)
    w = lambda a, b: (lambda q: q.uniform(a, b))
    yield 'enlucido', plaster(11, .5, .006)
    yield 'enlucido_viejo', plaster(21, 1, .05)
    yield 'piedra_clara', masonry(rub(31, .5, 1.6), w(.15, .42), .011, .016, [(184, 174, 154), (158, 150, 134), (202, 190, 166), (134, 127, 116), (176, 152, 122)], [5, 4, 3, 2, 1], (184, 172, 148), 31)
    yield 'piedra_oscura', masonry(rub(38, .45, 1.7), w(.14, .46), .008, .009, [(140, 132, 118), (162, 148, 126), (118, 113, 105), (176, 158, 128), (146, 122, 96), (104, 101, 97)], [5, 4, 4, 2, 2, 2], (104, 97, 88), 41, .1, 1.3)
    yield 'canto', galets(51)
    yield 'silleria', masonry([1] * 10, .8, .002, .008, [(206, 194, 170), (196, 184, 160), (214, 204, 182), (186, 176, 156)], [4, 4, 2, 2], (160, 148, 126), 61, .03, .5)
    yield 'ladrillo', masonry([1] * 56, .235, .001, .012, [(168, 96, 72), (152, 84, 64), (182, 112, 84), (136, 80, 66)], [4, 3, 2, 1], (178, 166, 148), 71, .07, .6)
    yield 'tabla_oscura', planks(.16, 81, (84, 64, 50))
    yield 'tabla_clara', planks(.13, 91, (146, 108, 74), spread=.08)
    yield 'tabla_gris', planks(.19, 95, (132, 118, 102), spread=.18)
    yield 'chapa', sheet(101, .25)
    yield 'hormigon', concrete(111)
    yield 'pizarra', slate(121)
    yield 'teja_curva', canal(131)
    yield 'teja_plana', flat_tile(141)
    yield 'chapa_cubierta', sheet(151, .333)
    yield 'grava', gravel(161)


# --- huecos --------------------------------------------------------------------------------------

B = 1024
PX = B / M
GLASS, SOLID = 200, 255


class Sheet:
    """Lienzo en metros: x desde el centro, y desde el suelo."""

    def __init__(self, seed=0):
        self.rgb, self.a = Image.new('RGB', (B, B), (120, 110, 98)), Image.new('L', (B, B), 0)
        self.d, self.m = ImageDraw.Draw(self.rgb), ImageDraw.Draw(self.a)
        self.r = np.random.default_rng(seed)

    def p(self, x, y):
        return (x + M / 2) * PX, (M - y) * PX

    def box(self, x0, y0, x1, y1, c, a=SOLID):
        q = [*self.p(x0, y1), *self.p(x1, y0)]
        q = [q[0], q[1], max(q[0], q[2] - 1), max(q[1], q[3] - 1)]
        self.d.rectangle(q, fill=tuple(int(np.clip(v, 0, 255)) for v in c))
        self.m.rectangle(q, fill=a)

    def poly(self, pts, c, a=SOLID):
        q = [self.p(*v) for v in pts]
        self.d.polygon(q, fill=tuple(int(np.clip(v, 0, 255)) for v in c))
        self.m.polygon(q, fill=a)

    def arch(self, x, y0, y1, w, c, a=SOLID):
        """Vano de medio punto."""
        t = np.linspace(0, np.pi, 24)
        self.poly([(x - w / 2, y0), (x + w / 2, y0), *zip(x + w / 2 * np.cos(t), y1 - w / 2 + w / 2 * np.sin(t))], c, a)

    def bevel(self, x0, y0, x1, y1, c, t=.02):
        """Panel rehundido con luz arriba a la izquierda."""
        k = np.array(c, float)
        self.box(x0, y0, x1, y1, k * .55)
        self.box(x0 + t, y0, x1, y1 - t, k * 1.18)
        self.box(x0 + t, y0 + t, x1 - t, y1 - t, k)

    def glass(self, x0, y0, x1, y1, curtain=0.):
        n = 14
        for i in range(n):
            t = i / n
            self.box(x0, y0 + (y1 - y0) * t, x1, y0 + (y1 - y0) * (t + 1 / n) + .002, (34 + 22 * t, 40 + 26 * t, 46 + 32 * t), GLASS)
        if curtain:
            w = (x1 - x0) * curtain
            for s in (0, 1):
                for k in range(6):
                    a = x0 + w * k / 6 if s == 0 else x1 - w * (k + 1) / 6
                    v = 112 + 26 * (k % 2)
                    self.box(a, y0, a + w / 6, y1, (v, v * .98, v * .93), GLASS)

    def sash(self, x0, y0, x1, y1, c, leaves=2, bars=2, t=.05, curtain=.3):
        """Ventana de madera: hojas con sus cuarterones."""
        k = np.array(c, float)
        self.box(x0, y0, x1, y1, k * .8)
        w = (x1 - x0) / leaves
        for i in range(leaves):
            a, b = x0 + i * w + t * .7, x0 + (i + 1) * w - t * .7
            self.box(a - t * .4, y0 + t * .5, b + t * .4, y1 - t * .5, k)
            self.glass(a + t * .5, y0 + t * 1.5, b - t * .5, y1 - t * 1.3)
            if curtain:
                q = (b - a) * .55
                side = a + t * .5 if i == 0 else b - t * .5 - q
                for j in range(5):
                    v = 118 + 24 * (j % 2)
                    self.box(side + q * j / 5, y0 + t * 1.5, side + q * (j + 1) / 5, y1 - t * 1.3, (v, v * .98, v * .93), GLASS)
            for j in range(1, bars + 1):
                y = y0 + (y1 - y0) * j / (bars + 1)
                self.box(a, y - .014, b, y + .014, k * .96)

    def shutter(self, x0, y0, x1, y1, kind, c=(214, 214, 214)):
        """Hoja de contraventana en gris claro: el color lo pone cada casa."""
        k = np.array(c, float)
        self.box(x0 + .03, y0 - .035, x1 + .035, y1 - .03, (52, 48, 44), 90)  # sombra en la pared
        self.box(x0, y0, x1, y1, k)
        if kind == 'lamas':
            t = .055
            mid = (y0 + y1) / 2
            for a, b in ((y0 + t, mid - t / 2), (mid + t / 2, y1 - t)):
                self.box(x0 + t, a, x1 - t, b, k * .5)
                y = a
                while y < b - .02:
                    self.box(x0 + t, y + .012, x1 - t, min(y + .036, b), k * .98)
                    y += .042
        elif kind == 'tablas':
            n = 4
            for i in range(1, n):
                x = x0 + (x1 - x0) * i / n
                self.box(x - .005, y0, x + .005, y1, k * .55)
            for y in (y0 + .18 * (y1 - y0), y0 + .82 * (y1 - y0)):
                self.box(x0 + .02, y - .05, x1 - .02, y + .04, k * 1.1)
                self.box(x0 + .02, y - .058, x1 - .02, y - .05, k * .45)
        else:
            self.bevel(x0 + .06, y0 + .06, x1 - .06, (y0 + y1) / 2 - .03, k * .97)
            self.bevel(x0 + .06, (y0 + y1) / 2 + .03, x1 - .06, y1 - .06, k * .97)
        self.box(x0, y0, x0 + .008, y1, k * .6); self.box(x1 - .008, y0, x1, y1, k * .6)

    def surround(self, x0, y0, x1, y1, c, t=.13, sill=.08, blocks=True):
        """Cerco de piedra con su alféizar volado."""
        k = np.array(c, float)
        self.box(x0 - t, y0, x1 + t, y1 + t, k)
        if blocks:
            for s in (x0 - t, x1):
                y, j = y0, 0
                while y < y1:
                    e = min(y + .28 + .08 * self.r.random(), y1)
                    self.box(s, y, s + t, e - .008, k * self.r.uniform(.9, 1.07))
                    y = e
            self.box(x0 - t, y1, x1 + t, y1 + t, k * .98)
            self.box(x0 - t, y1 - .006, x1 + t, y1 + .004, k * .6)
        if sill:
            self.box(x0 - t - .04, y0 - sill - .045, x1 + t + .04, y0 - sill, (70, 64, 56), 110)
            self.box(x0 - t - .04, y0 - sill, x1 + t + .04, y0 + .01, k * 1.08)

    def lintel(self, x0, x1, y, h=.2, c=(104, 74, 50)):
        k = np.array(c, float)
        self.box(x0 - .18, y, x1 + .18, y + h, k)
        for i in range(5):
            yy = y + h * self.r.random()
            self.box(x0 - .18, yy, x1 + .18, yy + .006, k * .78)

    def wood(self, x0, y0, x1, y1, c, n, vertical=True):
        k = np.array(c, float)
        for i in range(n):
            q = k * self.r.uniform(.88, 1.1)
            if vertical:
                a, b = x0 + (x1 - x0) * i / n, x0 + (x1 - x0) * (i + 1) / n
                self.box(a, y0, b, y1, q); self.box(b - .007, y0, b, y1, k * .45)
            else:
                a, b = y0 + (y1 - y0) * i / n, y0 + (y1 - y0) * (i + 1) / n
                self.box(x0, a, x1, b, q); self.box(x0, a, x1, a + .007, k * .45)

    def done(self):
        im = self.rgb.resize((N, N), Image.LANCZOS)
        v = np.asarray(im).astype(float)
        v *= (1 + .025 * noise(.01, .4, int(self.r.integers(1e6))))[..., None]
        return v, np.asarray(self.a.resize((N, N), Image.BOX)).astype(float) / 255


WOOD, DARK, WHITE, STONE, CREAM = (112, 78, 52), (80, 58, 44), (226, 224, 216), (196, 184, 160), (222, 212, 190)


def openings():
    """Nombre, (x0, y0, x1, y1) del vano rehundido, fondo del rehundido y zona (|x| mínima, y0, |x| máxima, y1) que toma el color de la contraventana."""
    s = Sheet(1)  # 0. ventana francesa con lamas abiertas
    s.surround(-.5, .9, .5, 2.3, CREAM, .1)
    s.sash(-.5, .9, .5, 2.3, WHITE)
    s.shutter(-1.06, .88, -.53, 2.32, 'lamas'); s.shutter(.53, .88, 1.06, 2.32, 'lamas')
    yield 'lamas_abierta', s, (-.5, .9, .5, 2.3), .2, (.525, .88, 1.06, 2.32)
    s = Sheet(2)
    s.surround(-.5, .9, .5, 2.3, CREAM, .1)
    s.box(-.5, .9, .5, 2.3, (40, 36, 32))
    s.shutter(-.495, .91, -.005, 2.29, 'lamas'); s.shutter(.005, .91, .495, 2.29, 'lamas')
    yield 'lamas_cerrada', s, (-.5, .9, .5, 2.3), .07, (0, .9, .5, 2.3)
    s = Sheet(3)
    s.surround(-.5, .9, .5, 2.25, STONE, .14)
    s.sash(-.5, .9, .5, 2.25, WHITE)
    s.shutter(-1.08, .88, -.56, 2.27, 'tablas'); s.shutter(.56, .88, 1.08, 2.27, 'tablas')
    yield 'tablas_abierta', s, (-.5, .9, .5, 2.25), .2, (.555, .88, 1.08, 2.27)
    s = Sheet(4)
    s.surround(-.5, .9, .5, 2.25, STONE, .14)
    s.shutter(-.495, .91, -.005, 2.24, 'tablas'); s.shutter(.005, .91, .495, 2.24, 'tablas')
    yield 'tablas_cerrada', s, (-.5, .9, .5, 2.25), .07, (0, .9, .5, 2.25)
    s = Sheet(5)  # Aran: hueco pequeño, dintel de madera, carpintería oscura
    s.lintel(-.45, .45, 2.05)
    s.box(-.55, .87, .55, .95, np.array(STONE) * .8)
    s.sash(-.45, .95, .45, 2.05, WOOD, 2, 1)
    yield 'aran_madera', s, (-.45, .95, .45, 2.05), .28, None
    s = Sheet(6)  # Aran: cerco de piedra y contraventana de madera a los lados
    s.lintel(-.5, .5, 2.15, .18)
    s.box(-.6, .87, .6, .95, np.array(STONE) * .82)
    s.sash(-.5, .95, .5, 2.15, WOOD, 2, 1)
    s.shutter(-1.05, .93, -.53, 2.17, 'tablas', (128, 88, 58)); s.shutter(.53, .93, 1.05, 2.17, 'tablas', (128, 88, 58))
    yield 'aran_contra', s, (-.5, .95, .5, 2.15), .22, None
    s = Sheet(7)
    s.lintel(-.5, .5, 2.15, .18)
    s.shutter(-.495, .96, -.005, 2.14, 'tablas', (116, 80, 54)); s.shutter(.005, .96, .495, 2.14, 'tablas', (116, 80, 54))
    yield 'aran_cerrada', s, (-.5, .95, .5, 2.15), .1, None
    s = Sheet(8)  # balconera de madera
    s.lintel(-.65, .65, 2.2, .16)
    s.sash(-.65, .03, .65, 2.2, WOOD, 2, 3, .07)
    for a in (-1, 1):
        s.bevel(min(a * .08, a * .57), .1, max(a * .08, a * .57), .62, WOOD)
    yield 'balconera', s, (-.65, .0, .65, 2.2), .22, None
    s = Sheet(9)  # puerta de casa con cuarterones y montante
    s.surround(-.5, 0, .5, 2.35, STONE, .16, 0)
    s.box(-.5, 0, .5, 2.35, np.array(WOOD) * .7)
    s.glass(-.44, 2.08, .44, 2.3)
    s.box(-.46, .02, .46, 2.03, WOOD)
    for y0, y1 in ((.12, .72), (.82, 1.3), (1.4, 1.93)):
        s.bevel(-.4, y0, -.04, y1, np.array(WOOD) * .98); s.bevel(.04, y0, .4, y1, np.array(WOOD) * .98)
    s.box(.38, 1.02, .42, 1.1, (196, 170, 96))
    yield 'puerta', s, (-.5, 0, .5, 2.35), .25, None
    s = Sheet(10)  # puerta pintada
    s.surround(-.5, 0, .5, 2.3, CREAM, .12, 0)
    s.box(-.5, 0, .5, 2.3, (150, 150, 150))
    s.box(-.46, .02, .46, 2.25, (206, 206, 206))
    for y0, y1 in ((.12, .9),):
        s.bevel(-.38, y0, .38, y1, (200, 200, 200))
    s.glass(-.3, 1.1, -.03, 2.1); s.glass(.03, 1.1, .3, 2.1)
    s.box(.36, 1.0, .41, 1.08, (150, 140, 110))
    yield 'puerta_pintada', s, (-.5, 0, .5, 2.3), .2, (0, 0, .5, 2.3)
    s = Sheet(11)  # portón de garaje o cochera
    s.lintel(-1.1, 1.1, 2.25, .22)
    s.wood(-1.1, 0, 1.1, 2.25, WOOD, 16)
    s.box(-.008, 0, .008, 2.25, (40, 28, 20))
    for y in (.45, 1.8):
        for a in (-1, 1):
            s.box(min(a * .25, a * 1.06), y, max(a * .25, a * 1.06), y + .045, (48, 44, 42))
    yield 'porton', s, (-1.1, 0, 1.1, 2.25), .22, None
    s = Sheet(12)  # garaje seccional claro
    s.box(-1.2, 0, 1.2, 2.2, (214, 212, 206))
    for i in range(1, 5):
        s.box(-1.2, i * .44 - .008, 1.2, i * .44, (120, 118, 112))
        s.box(-1.2, i * .44, 1.2, i * .44 + .012, (232, 230, 226))
    yield 'garaje', s, (-1.2, 0, 1.2, 2.2), .16, (0, 0, 1.2, 2.2)
    for n, frame in (('escaparate', np.array((196, 196, 196))), ('escaparate_puerta', np.array((196, 196, 196)))):
        s = Sheet(13)
        s.box(-1.28, 0, 1.28, 2.55, frame)
        s.bevel(-1.24, 2.2, 1.24, 2.5, frame * .97)
        if n == 'escaparate':
            s.bevel(-1.16, .08, 1.16, .5, frame * .95)
            s.glass(-1.18, .58, -.02, 2.12); s.glass(.02, .58, 1.18, 2.12)
            for k in range(7):
                x, h = -1.05 + k * .33, .16 + .3 * s.r.random()
                c = s.r.uniform(60, 130, 3)
                s.box(x, .6, x + .2, .6 + h, c, GLASS)
        else:
            s.glass(-1.18, .1, -.34, 2.12)
            s.box(-.3, 0, .62, 2.12, frame * .86)
            s.glass(-.22, .28, .54, 2.05)
            s.box(-.17, 1.0, -.14, 1.3, (70, 70, 70))
            s.glass(.68, .1, 1.18, 2.12)
        yield n, s, (-1.2, .0, 1.2, 2.14), .14, (0, 0, 1.28, 2.55)
    s = Sheet(14)  # ventana moderna con cajón de persiana a medio bajar
    s.box(-.6, .86, .6, .92, (196, 190, 178)); s.box(-.66, .84, .66, .87, (80, 76, 70), 90)
    s.sash(-.6, .92, .6, 2.2, WHITE, 2, 0, .06)
    for k in range(9):
        y = 2.2 - .05 * (k + 1)
        s.box(-.6, y, .6, y + .046, (206, 202, 192)); s.box(-.6, y, .6, y + .008, (140, 136, 128))
    yield 'moderna', s, (-.6, .92, .6, 2.2), .16, None
    s = Sheet(15)  # ventana de madera de apartamento, con dos hojas grandes
    s.box(-.7, .84, .7, .92, (150, 142, 130))
    s.sash(-.62, .92, .62, 2.15, (104, 72, 48), 2, 0, .07)
    yield 'apartamento', s, (-.62, .92, .62, 2.15), .2, None
    s = Sheet(16)  # balcón corredero
    s.sash(-.95, .0, .95, 2.2, (104, 72, 48), 2, 0, .07)
    yield 'corredera', s, (-.95, 0, .95, 2.2), .2, None
    s = Sheet(17)  # belle époque: guardapolvo moldurado y lamas
    c = np.array(CREAM) * 1.04
    s.surround(-.52, .55, .52, 2.28, c, .15, .08, False)
    s.box(-.67, .55, -.63, 2.28, c * .8); s.box(.63, .55, .67, 2.28, c * .8)
    s.box(-.78, 2.43, .78, 2.5, c * 1.08); s.box(-.78, 2.4, .78, 2.43, c * .6)
    s.poly([(-.09, 2.28), (.09, 2.28), (.13, 2.45), (-.13, 2.45)], c * 1.1)
    s.sash(-.52, .55, .52, 2.28, WHITE, 2, 2)
    s.shutter(-1.2, .55, -.69, 2.28, 'lamas'); s.shutter(.69, .55, 1.2, 2.28, 'lamas')
    yield 'epoca', s, (-.52, .55, .52, 2.28), .22, (.68, .55, 1.2, 2.28)
    s = Sheet(18)  # puerta ventana alta de época, para balcones
    s.surround(-.58, 0, .58, 2.34, c, .14, 0, False)
    s.box(-.74, 2.46, .74, 2.53, c * 1.08); s.box(-.74, 2.43, .74, 2.46, c * .6)
    s.sash(-.58, 0, .58, 2.34, WHITE, 2, 3)
    s.shutter(-1.22, .0, -.73, 2.34, 'lamas'); s.shutter(.73, .0, 1.22, 2.34, 'lamas')
    yield 'epoca_balcon', s, (-.58, 0, .58, 2.34), .22, (.72, 0, 1.22, 2.34)
    s = Sheet(19)  # saetera románica
    k = np.array(STONE) * .95
    s.arch(0, .5, 2.2, .78, k); s.arch(0, .6, 2.05, .46, k * .62); s.arch(0, .64, 1.98, .3, (34, 38, 46), GLASS)
    yield 'saetera', s, (0, 0, 0, 0), 0, None
    s = Sheet(20)  # vano de campanario
    s.arch(0, .3, 2.45, 1.35, k); s.arch(0, .36, 2.28, 1.02, (26, 25, 25))
    for y in np.arange(.5, 1.75, .17):
        s.box(-.5, y, .5, y + .07, (88, 78, 66)); s.box(-.5, y - .03, .5, y, (22, 20, 18))
    yield 'campanario', s, (0, 0, 0, 0), 0, None
    s = Sheet(21)  # bífora románica
    for x in (-.36, .36):
        s.arch(x, .5, 2.15, .74, k); s.arch(x, .5, 2.0, .5, (26, 25, 25))
    s.box(-.085, .5, .085, 1.72, k * .92); s.box(-.15, 1.66, .15, 1.8, k * 1.05)
    yield 'bifora', s, (0, 0, 0, 0), 0, None
    s = Sheet(22)  # portada de iglesia
    for i, w in enumerate((2.3, 2.0, 1.72)):
        s.arch(0, 0, 1.45 + w / 2, w, k * (1.04 - .16 * i)); s.arch(0, 0, 1.42 + w / 2, w - .08, k * (.8 - .1 * i))
    s.arch(0, 0, 1.45 + .68, 1.4, np.array(DARK) * .9)
    for x in np.arange(-.6, .7, .2):
        s.box(x - .006, 0, x + .006, 1.6, (40, 28, 20))
    s.box(-.01, 0, .01, 2.1, (24, 18, 14))
    yield 'portada', s, (0, 0, 0, 0), 0, None
    s = Sheet(23)  # boca de pajar
    s.lintel(-.8, .8, 2.2, .2, DARK)
    s.wood(-.8, .25, .8, 2.2, (118, 96, 74), 9)
    s.box(-.008, .25, .008, 2.2, (36, 28, 22))
    yield 'pajar', s, (-.8, .25, .8, 2.2), .2, None
    s = Sheet(24)  # ventana corrida de nave
    s.box(-1.3, 1.2, 1.3, 2.1, (150, 152, 152))
    for i in range(3):
        s.glass(-1.28 + i * .87, 1.25, -1.28 + i * .87 + .82, 2.05)
    yield 'nave', s, (0, 0, 0, 0), 0, None
    s = Sheet(25)  # portón industrial
    s.box(-1.3, 0, 1.3, 2.6, (200, 200, 200))
    for y in np.arange(0, 2.6, .1):
        s.box(-1.3, y, 1.3, y + .014, (128, 128, 128)); s.box(-1.3, y + .014, 1.3, y + .03, (226, 226, 226))
    yield 'persiana', s, (-1.3, 0, 1.3, 2.6), .1, (0, 0, 1.3, 2.6)
    s = Sheet(26)  # ventanuco de hastial
    s.lintel(-.32, .32, 1.75, .14)
    s.sash(-.32, 1.0, .32, 1.75, WOOD, 1, 1, .05, 0)
    yield 'ventanuco', s, (-.32, 1.0, .32, 1.75), .24, None
    s = Sheet(27)  # óculo
    t = np.linspace(0, 2 * np.pi, 40)
    for q, col, a in ((.62, k, SOLID), (.47, k * .6, SOLID), (.42, (34, 38, 46), GLASS)):
        s.poly(list(zip(q * np.cos(t), 1.3 + q * np.sin(t))), col, a)
    s.box(-.02, .9, .02, 1.7, k * .7); s.box(-.4, 1.28, .4, 1.32, k * .7)
    yield 'oculo', s, (0, 0, 0, 0), 0, None


def railings():
    """Barandillas: 2,6 m que se repiten, con la altura real abajo del lienzo."""
    s = Sheet(40)
    k = (38, 38, 40)
    s.box(-1.3, .96, 1.3, 1.0, k); s.box(-1.3, .08, 1.3, .1, k); s.box(-1.3, .84, 1.3, .855, k)
    for i in range(20):
        x = -1.3 + (i + .5) * .13
        s.box(x - .008, .08, x + .008, .97, k)
        if i % 2:
            for q in np.linspace(0, 2 * np.pi, 60):
                a, b = x + .05 * np.cos(q), .47 + .12 * np.sin(q)
                s.box(a - .007, b - .007, a + .007, b + .007, k)
    yield 'reja', s
    s = Sheet(41)
    w = np.array((100, 70, 48))
    s.box(-1.3, .9, 1.3, 1.0, w * 1.08); s.box(-1.3, .1, 1.3, .18, w)
    for i in range(18):
        x = -1.3 + (i + .5) * 2.6 / 18
        s.box(x - .035, .18, x + .035, .9, w * s.r.uniform(.85, 1.05)); s.box(x + .025, .18, x + .035, .9, w * .6)
    yield 'balaustre', s
    s = Sheet(42)  # geranios: se repiten cada 2,6 m, 50 cm de alto
    s.box(-1.3, 0, 1.3, .13, (96, 72, 54))
    for k in range(1500):
        x, y = s.r.uniform(-1.3, 1.3), .1 + .3 * s.r.random() ** 1.3
        y *= 1 + .18 * np.sin(x * 9.7) + .1 * np.sin(x * 21.7)
        q = s.r.uniform(.012, .028)
        flower = s.r.random() < .28 and y > .14
        c = (s.r.choice([178, 196, 206]), s.r.integers(28, 70), s.r.integers(40, 90)) if flower else np.array((62, 88, 42)) * s.r.uniform(.6, 1.25)
        s.poly([(x - q, y), (x, y - q), (x + q, y), (x, y + q)], c)
    yield 'flores', s


def main():
    names, colour, alpha, info = [], [], [], []
    for n, (c, h) in materials():
        names.append(n); colour.append(np.clip(c, 0, 255)); alpha.append(np.clip(h, 0, 1))
        info.append(dict(nombre=n, media=[round(float(v), 1) for v in (((c.clip(0, 255) / 255) ** 2.2).mean((0, 1)) ** (1 / 2.2) * 255)]))
    for n, s, rect, deep, tint in openings():
        c, a = s.done()
        colour.append(c.clip(0, 255)); alpha.append(a)
        info.append(dict(nombre=n, vano=rect, fondo=deep, tinte=tint))
    for n, s in railings():
        c, a = s.done()
        colour.append(c.clip(0, 255)); alpha.append(a)
        info.append(dict(nombre=n))
    cols = 8
    rows = -(-len(colour) // cols)
    C, A = np.zeros((rows * N, cols * N, 3), 'u1'), np.zeros((rows * N, cols * N), 'u1')
    for k, (c, a) in enumerate(zip(colour, alpha)):
        q = np.s_[k // cols * N:(k // cols + 1) * N, k % cols * N:(k % cols + 1) * N]
        C[q], A[q] = np.round(c).astype('u1'), np.round(a * 255).astype('u1')
    OUT.mkdir(parents=True, exist_ok=True)
    Image.fromarray(C).save(OUT / 'edificios.webp', quality=int(sys.argv[1]) if len(sys.argv) > 1 else 78, method=6)
    Image.fromarray(A).save(OUT / 'edificios-a.webp', quality=70, method=6)
    (OUT / 'edificios.json').write_text(json.dumps(dict(lado=N, columnas=cols, capas=info), ensure_ascii=False, separators=(',', ':')))
    print(len(colour), 'capas', *(f'{p.name} {p.stat().st_size // 1024} KB' for p in sorted(OUT.glob('edificios*'))))


if __name__ == '__main__':
    main()
