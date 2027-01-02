"""Señales verticales de toda la zona: dónde van y qué dicen. Las dibuja `senales_dibujo.py`.

Orden: 1) nodos y etiquetas de OpenStreetMap; 2) puntos de referencia de la BD TOPO (bornes francesas);
3) lo que el reglamento pide y los datos no dicen, por regla escrita, marcado como supuesto.
`python senales.py` coloca todo, pinta las láminas y deja data/raw/mapa/senales.pkl; `pieza(i, j)` da las tablas.
"""
import collections
import io
import json
import math
import pickle

import numpy as np

from senales_base import BORNE_R, BORNE_W, BORNE_Y, POST, Colocador, angle, right
from senales_dibujo import dibuja, family
from senales_reglas import colocar
from zona import OUT, TILE, WORK

CACHE = WORK / 'senales.pkl'
DEST = OUT / 'senales'
PX = 256       # píxeles por metro en las láminas
LAMINA = 2048  # lado de las láminas


# ---------- láminas y piezas ----------
def raster(key):
    import resvg_py
    from PIL import Image
    w, h, s = dibuja(key)
    wp, hp = max(round(w * PX), 4), max(round(h * PX), 4)
    b = resvg_py.svg_to_bytes(svg_string=f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{wp}" height="{hp}" preserveAspectRatio="none">{s}</svg>')
    return Image.open(io.BytesIO(bytes(b))).convert('RGBA')


def shelves(sizes, width, pad=6):
    """Estantes por altura: posiciones y alto total."""
    pos, x, y, row = {}, 0, 0, 0
    for k, (w, h) in sorted(sizes.items(), key=lambda a: (-a[1][1], -a[1][0])):
        if x + w > width:
            x, y, row = 0, y + row + pad, 0
        pos[k] = (x, y); x += w + pad; row = max(row, h)
    return pos, y + row


def pintar(signs):
    from PIL import Image
    keys = collections.defaultdict(set)
    for s in signs:
        t = int(s['p'][0] // TILE), int(s['p'][1] // TILE)
        for k, _ in s['placas']:
            keys[k].add(t)
    def comun(k):
        t = k.split('|')[1]
        return family(k) is not None or t in ('M', 'cart', 'sem', 'vel', 'pmv', 'J4', 'J10', 'E39', 'E36')
    size = {}
    for k in keys:
        w, h, _ = dibuja(k)
        size[k] = max(round(w * PX), 4), max(round(h * PX), 4)
    sheets = []
    def text_keys(tiles):
        return [k for k, t in keys.items() if not comun(k) and t & tiles]
    def hilbert(x, y, n=128):
        d, m = 0, n // 2
        while m:
            rx, ry = int(x & m > 0), int(y & m > 0)
            d += m * m * ((3 * rx) ^ ry)
            if not ry:
                if rx: x, y = n - 1 - x, n - 1 - y
                x, y = y, x
            m //= 2
        return d
    def repartir(tiles):
        """Recorre las piezas en orden de vecindad y corta cuando la lámina se llena."""
        L = sorted(tiles, key=lambda t: hilbert(t[0] + 64, t[1] + 64))
        area = lambda ks: sum((size[k][0] + 6) * (size[k][1] + 6) for k in ks)
        now, last = set(), None
        for t in L:
            new = now | {t}
            ks = text_keys(new)
            if area(ks) > .8 * LAMINA ** 2:
                pos, H = shelves({k: size[k] for k in ks}, LAMINA)
                if H > LAMINA and last:
                    sheets.append(last); new = {t}; ks = text_keys(new)
            now = new
            last = (ks, *shelves({k: size[k] for k in ks}, LAMINA), now)
        if last and last[0]:
            sheets.append(last)
    ck = [k for k in keys if comun(k)]
    # La común va al doble de ancho para no pasar de 4096 px de alto.
    pos, H = shelves({k: size[k] for k in ck}, 2 * LAMINA)
    sheets.append((ck, pos, H, None))
    repartir(set().union(*[t for k, t in keys.items() if not comun(k)]))
    DEST.mkdir(parents=True, exist_ok=True)
    for p in DEST.glob('*.webp'):
        p.unlink()
    meta, where, total = [], {}, 0
    for n, (ks, pos, H, tiles) in enumerate(sheets):
        W, H2 = LAMINA * (2 if tiles is None else 1), math.ceil(H / 64) * 64
        assert H2 <= 4096, f'lámina {n}: {H2} px de alto'
        im = Image.new('RGBA', (W, H2), (150, 152, 152, 0))
        rects = []
        for i, k in enumerate(ks):
            a = raster(k)
            im.paste(a, pos[k])
            rects.append([*pos[k], *a.size])
            if tiles is None:
                where[k] = (0, i)
            else:
                for t in tiles & keys[k]:
                    where[k, t] = (n, i)
        name = f'senales/{n}.webp'
        im.save(OUT / name, lossless=True, quality=40, method=3, exact=True)
        total += (OUT / name).stat().st_size
        meta.append(dict(archivo=name, ancho=W, alto=H2, recuadros=[v for r in rects for v in r]))
    (OUT / 'senales.json').write_text(json.dumps(dict(laminas=meta), separators=(',', ':')) + '\n')
    print(len(sheets), 'láminas,', len(keys), 'placas distintas,', round(total / 1e6, 2), 'MB')
    return where


def tablas(c, where):
    """Filas de placas y de sólidos, por pieza."""
    signs = c.out
    P = np.array([s['p'] for s in signs])
    ground = c.suelo(P[:, 0], P[:, 1])
    out = collections.defaultdict(lambda: ([], []))
    cm = lambda v: int(round(v * 100)); mm = lambda v: int(round(v * 1000)); ang = lambda a: int(round(angle(a) * 10000))
    for s, g in zip(signs, ground):
        t = int(s['p'][0] // TILE), int(s['p'][1] // TILE)
        x, z = s['p'][0] - t[0] * TILE, s['p'][1] - t[1] * TILE
        y = float(g)
        # En un talud la altura se cuenta desde la calzada, sin hundir ni colgar la señal.
        base = y if s['y_road'] is None else min(max(y, s['y_road'] - .5), s['y_road'] + 1.2)
        base = max(base, y)
        yaw = s['h'] - math.pi / 2
        bottom = base + s['alto']
        plates, solids = out[t]
        for kind, dx, dy, dz, a, b, e, rot in s['extra']:
            solids.append([cm(x + dx), cm(y + dy), cm(z + dz), ang(yaw + rot), kind, mm(a), mm(b), mm(e)])
        if s['solid'] is not None:
            solids.append([cm(x), cm(y), cm(z), ang(yaw), s['solid'], 0, 0, 0])
        if not s['placas']:
            continue
        fwd = 130 if s['solid'] in (BORNE_R, BORNE_Y, BORNE_W) else 45
        v, width = bottom, 0
        for k, (w, h) in reversed(s['placas']):
            sheet, rect = where[k] if k in where else where[k, t]
            for back in ((0, 1) if s['both'] else (0,)):
                plates.append([cm(x), cm(v), cm(z), ang(yaw + back * math.pi), mm(w), mm(h), sheet, rect, fwd])
            v += h + .03; width = max(width, w)
        if s['solid'] is None:
            top = v - .08
            r = right(s['h'])
            for o in ((-width * .32, width * .32) if width > 1.35 else (0,)):
                solids.append([cm(x + r[0] * o), cm(y - .6), cm(z + r[1] * o), ang(yaw), POST, 80, 40, mm(top - y + .6)])
    return {t: dict(placas=np.array(a, '<i4').reshape(-1, 9), solidos=np.array(b, '<i4').reshape(-1, 8)) for t, (a, b) in out.items()}


def resumen(c):
    by = collections.defaultdict(lambda: [0, 0, 0])
    for (k, p, s), n in c.cuenta.items():
        by[k, p][['osm', 'bdtopo', 'supuesta'].index(s)] += n
    print('tipo, país: OSM / BD TOPO / supuestas')
    for (k, p), v in sorted(by.items(), key=lambda a: -sum(a[1])):
        print(f'  {p} {k}: {v[0]} / {v[1]} / {v[2]}')
    print('postes', len(c.out), {s: sum(q['src'] == s for q in c.out) for s in ('osm', 'bdtopo', 'supuesta')})
    print('sin sitio', c.fallos.most_common(25))


def construir():
    c = Colocador()
    colocar(c)
    resumen(c)
    where = pintar(c.out)
    t = tablas(c, where)
    CACHE.write_bytes(pickle.dumps(dict(piezas=t, cuenta=dict(c.cuenta), signos=[{k: s[k] for k in ('p', 'h', 'placas', 'src', 'alto', 'both', 'solid')} for s in c.out])))
    print('piezas', len(t), 'placas', sum(len(v['placas']) for v in t.values()), 'sólidos', sum(len(v['solidos']) for v in t.values()))
    return c


_cache = None


def pieza(i, j) -> dict:
    """Tablas de una pieza: `sen/placas` y `sen/solidos` (columnas en `src/world/mapa/senales.ts`)."""
    global _cache
    if _cache is None:
        from pathlib import Path
        uses = [WORK / 'red.pkl', *Path(__file__).parent.glob('senales*.py')]
        if not CACHE.exists() or CACHE.stat().st_mtime < max(f.stat().st_mtime for f in uses):
            construir()
        _cache = pickle.loads(CACHE.read_bytes())['piezas']
    t = _cache.get((i, j))
    return {f'sen/{k}': v for k, v in t.items() if len(v)} if t else {}


if __name__ == '__main__':
    construir()
