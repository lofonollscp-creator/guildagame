"""Edificios: huellas de BD TOPO (Francia), Catastro y OpenStreetMap, con la forma del tejado ajustada al LiDAR donde lo hay.

`python edificios.py` prepara `data/raw/mapa/edificios.pkl`; `pieza(i, j)` da las tablas de una pieza.
Cada edificio se parte en cuerpos casi convexos. El tejado de un cuerpo es el mínimo de los planos que suben desde sus aristas de alero:
dos opuestas son dos aguas, cuatro son cuatro aguas, ninguna es cubierta plana.
"""
import collections
import json
import pickle
import sys
import zlib
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely
import shapely.ops

from terreno import COPA, T
from zona import *

CACHE = WORK / 'edificios.pkl'
# Estilos: el orden es el de `src/world/mapa/edificios.ts`.
STYLES = ['aranes', 'aranes_enlucido', 'aranes_bloque', 'frances', 'frances_piedra', 'termal', 'bloque', 'chale', 'borda', 'granero', 'nave', 'comercio', 'anexo', 'iglesia', 'torre', 'publico', 'marquesina']
S = {n: i for i, n in enumerate(STYLES)}
SLATE, TILE_, SHEET, FLAT = 0, 1, 2, 3
# Byte de cada arista: bits 0-1 tejado, bits 2-3 pared, bit 4 fachada que da a la calle.
HASTIAL, ALERO, FALDON = 0, 1, 2
LIBRE, MEDIANERA, INTERIOR, PRINCIPAL = 0, 1, 2, 3
FLOOR = 2.8

# --- geometría -----------------------------------------------------------------------------------


def ring(g):
    c = shapely.get_coordinates(shapely.get_exterior_ring(g))[:-1]
    a = np.roll(c, -1, 0)
    return c if (c[:, 0] * a[:, 1] - a[:, 0] * c[:, 1]).sum() > 0 else c[::-1]


def polys(g):
    return [p for p in shapely.get_parts(g) if p.geom_type == 'Polygon' and p.area > 1]


def tidy(g, tol=.25):
    """Quita vértices casi alineados y entrantes diminutos."""
    g = shapely.make_valid(shapely.force_2d(g))
    g = g.simplify(tol)
    h = g.buffer(.35, join_style='mitre').buffer(-.7, join_style='mitre').buffer(.35, join_style='mitre').simplify(tol)
    return h if h.area > .8 * g.area else g


def no_holes(g, depth=0):
    """Abre los patios: corta el polígono por el centro de cada hueco."""
    holes = [q for q in map(shapely.Polygon, g.interiors) if q.area >= 12]
    if not holes or depth > 4:
        return [shapely.Polygon(g.exterior)]
    c, (ux, uy) = max(holes, key=lambda q: q.area).centroid, axis(shapely.Polygon(g.exterior))[:2]
    parts = polys(shapely.ops.split(shapely.Polygon(g.exterior, [q.exterior for q in holes]),
                                    shapely.LineString([(c.x - ux * 500, c.y - uy * 500), (c.x + ux * 500, c.y + uy * 500)])))
    return [q for p in parts for q in no_holes(p, depth + 1)]


def axis(g):
    """Dirección dominante de las aristas: (ux, uy, largo, ancho) del rectángulo que la sigue."""
    c = ring(g)
    d = np.roll(c, -1, 0) - c
    L = np.hypot(*d.T)
    a = np.arctan2(d[:, 1], d[:, 0])
    t = np.angle((L * np.exp(4j * a)).sum()) / 4
    u, v = np.array([np.cos(t), np.sin(t)]), np.array([-np.sin(t), np.cos(t)])
    l, w = np.ptp(c @ u), np.ptp(c @ v)
    return (*u, l, w) if l >= w else (*v, w, l)


def fill(g):
    _, _, l, w = axis(g)
    return g.area / max(l * w, .1)


def split(g, depth=0):
    """Parte una huella en L, T o U en cuerpos casi rectangulares."""
    hull = g.convex_hull.area
    if depth > 4 or g.area < 24 or g.area > .9 * hull or hull - g.area < 5:
        return [g]
    c = ring(g)
    n = len(c)
    p, q = np.roll(c, 1, 0), np.roll(c, -1, 0)
    turn = (c[:, 0] - p[:, 0]) * (q[:, 1] - c[:, 1]) - (c[:, 1] - p[:, 1]) * (q[:, 0] - c[:, 0])
    best = None
    for i in np.nonzero(turn < -.3)[0]:
        for d in (c[i] - p[i], c[i] - q[i]):
            L = np.hypot(*d)
            if L < .4:
                continue
            d = d / L
            line = shapely.LineString([c[i] + d * .01, c[i] + d * 300]) & g
            line = min(shapely.get_parts(line), key=lambda s: shapely.distance(s, shapely.Point(c[i])), default=None)
            if line is None or line.length < .5:
                continue
            end = shapely.get_coordinates(line)[-1] + d * .05
            parts = polys(shapely.ops.split(g, shapely.LineString([c[i] - d * .05, end])))
            if len(parts) != 2 or min(a.area for a in parts) < 7:
                continue
            score = sum(a.area * min(fill(a), a.area / a.convex_hull.area) for a in parts) / g.area - .004 * line.length - .05 * (min(axis(a)[3] for a in parts) < 2.2)
            if best is None or score > best[0]:
                best = score, parts
    if best is None or best[0] < fill(g) + .02:
        return [g]
    return [b for a in best[1] for b in split(a.simplify(.1), depth + 1)]


def edges(c):
    d = np.roll(c, -1, 0) - c
    L = np.maximum(np.hypot(*d.T), 1e-6)
    return d / L[:, None], L


def rise(c, sel, pts):
    """Distancia de cada punto a la arista de alero más próxima (`sel`), hacia dentro."""
    u, _ = edges(c)
    n = np.column_stack([-u[:, 1], u[:, 0]])
    k = np.nonzero(sel)[0]
    return ((pts[:, None] - c[None, k]) * n[None, k]).sum(-1).min(1) if len(k) else np.zeros(len(pts))


def layouts(c, g):
    """Aristas de alero de cada tejado posible."""
    ux, uy, l, w = axis(g)
    u, L = edges(c)
    along = np.abs(u[:, 0] * ux + u[:, 1] * uy) > .75
    yield 'dos', along
    yield 'atravesado', ~along
    yield 'cuatro', np.ones(len(c), bool)
    # Un agua: sube desde un solo lado largo.
    side = np.nonzero(along)[0]
    if len(side):
        s = np.array([u[k, 0] * ux + u[k, 1] * uy for k in side])
        for sign in (1, -1):
            m = np.zeros(len(c), bool)
            m[side[s * sign > 0]] = True
            if m.any() and not (m == along).all():
                yield 'agua', m


def shift(g):
    """Corrección de posición de la huella (hasta 3 m): donde queda menos suelo bajo el edificio."""
    a, b, x1, z1 = g.bounds
    X, Z = np.meshgrid(np.arange(np.floor(a), x1 + 1), np.arange(np.floor(b), z1 + 1))
    m = shapely.contains_xy(g, X, Z)
    if m.sum() < 15:
        return 0, 0
    best = None
    for dx in range(-3, 4):
        for dz in range(-3, 4):
            h = COPA(X[m] + dx, Z[m] + dz)
            bad = (h < 1.8).mean() + .012 * np.hypot(dx, dz)
            if best is None or bad < best[0] - 1e-9:
                best = bad, dx, dz
    return best[1:]


def fit(g, c, dx=0, dz=0):
    """Ajusta el tejado a las alturas medidas. Devuelve (tipo, aristas, alero, pendiente, error) o None."""
    a, b, x1, z1 = g.bounds
    X, Z = np.meshgrid(np.arange(np.floor(a), x1 + 1), np.arange(np.floor(b), z1 + 1))
    inner = g.buffer(-.7)
    m = shapely.contains_xy(inner if inner.area > 9 else g.buffer(-.3), X, Z)
    if m.sum() < 9:
        return None
    pts = np.column_stack([X[m], Z[m]])
    h = COPA(pts[:, 0] + dx, pts[:, 1] + dz)
    med = np.median(h)
    if med < 1.5:
        return 'nada', None, float(med), 0, 0
    ok = np.abs(h - med) < max(4, .6 * med)
    pts, h = pts[ok], h[ok]
    if len(h) < 9:
        return None
    best = ('plano', np.zeros(len(c), bool), float(np.median(h)), 0., float(np.std(h)) * 1.0)
    flat = best[4]
    for name, sel in layouts(c, g):
        d = rise(c, sel, pts)
        A = np.column_stack([np.ones(len(d)), d])
        w = np.ones(len(h))
        for _ in range(3):
            q = np.linalg.lstsq(A * w[:, None], h * w, rcond=None)[0]
            r = h - A @ q
            w = 1 / np.maximum(1, np.abs(r) / .5)
        err = float(np.sqrt(np.mean(np.minimum(np.abs(r), 2) ** 2)))
        cost = err * {'dos': 1, 'atravesado': 1.12, 'cuatro': 1.06, 'agua': 1.4 if g.area > 45 else 1.15}[name]
        if .12 < q[1] < 2.2 and q[0] > 1.2 and cost < best[4] * (.85 if best[0] == 'plano' else 1):
            best = name, sel, float(q[0]), float(q[1]), cost
    return (*best[:4], flat)


# --- fuentes -------------------------------------------------------------------------------------


def osm():
    """Huellas de OSM con etiquetas, por país de descarga, y los nombres de iglesia."""
    out, seen = [], set()
    for n in ('cat', 'mp'):
        d = pickle.loads((WORK / f'osm_{n}.pkl').read_bytes())
        for i, (p, t) in d['vias'].items():
            if 'building' in t and len(p) > 3 and i not in seen and t['building'] not in ('no', 'ruins', 'collapsed'):
                seen.add(i)
                out.append((f'w{i}', [q[1:] for q in p], t))
        for i, (m, t) in d['relaciones'].items():
            if 'building' in t:
                rings_ = [d['vias'][r][0] for k, r, role in m if k == 'w' and role == 'outer' and r in d['vias']]
                lines = shapely.polygonize([shapely.LineString([q[1:] for q in p]) for p in rings_ if len(p) > 1])
                for g in shapely.get_parts(lines):
                    out.append((f'r{i}', shapely.get_coordinates(g).tolist(), t))
    res = []
    for k, p, t in out:
        g = project(shapely.Polygon(p))
        res.append((k, g if g.is_valid else g.buffer(0), t))
    return res


def france(fr):
    seen = {}
    for f in sorted((WORK / 'bdtopo' / 'batiment').glob('*.json')):
        for q in json.loads(f.read_text())['features']:
            if q['geometry']:
                seen[q['id']] = q
    for k, q in seen.items():
        t = q['properties']
        if t['etat_de_l_objet'] != 'En service':
            continue
        for n, g in enumerate(polys(project(shapely.force_2d(shapely.geometry.shape(q['geometry']))))):
            if g.area >= 6 and shapely.contains_xy(fr, g.centroid.x, g.centroid.y):
                yield f'{k}.{n}', g, t


def merge_floors(parts):
    """Une las partes del Catastro con plantas parecidas y absorbe las diminutas."""
    parts = [[g, n] for g, n in parts if n > 0 and g.area > 1]
    while len(parts) > 1:
        small = min(range(len(parts)), key=lambda k: parts[k][0].area)
        pair = None
        for a in range(len(parts)):
            for b in range(len(parts)):
                if a == b or parts[a][0].area > parts[b][0].area:
                    continue
                tiny = parts[a][0].area < 14 or axis(parts[a][0])[3] < 2.4
                if not tiny and (abs(parts[a][1] - parts[b][1]) > 1 or min(parts[a][1], parts[b][1]) < 2):
                    continue
                s = parts[a][0].buffer(.15).intersection(parts[b][0].buffer(.15)).area / .3
                if s > 1.5 and (pair is None or s > pair[0]):
                    pair = s, a, b
        if pair is None:
            break
        _, a, b = pair
        g = parts[a][0].buffer(.06, join_style='mitre').union(parts[b][0].buffer(.06, join_style='mitre')).buffer(-.06, join_style='mitre')
        floors = parts[b][1] if parts[a][0].area < .5 * parts[b][0].area else max(parts[a][1], parts[b][1])
        big = max(polys(g), key=lambda q: q.area)
        parts = [p for k, p in enumerate(parts) if k not in (a, b)] + [[big, floors]]
    return [(g, n) for g, n in parts if g.area > 8]


def spain(es, houses):
    d = WORK / 'catastro'
    seen, got = set(), []
    for f in sorted((d / 'b').glob('*.json')):
        for b in json.loads(f.read_text()):
            if b['ref'] in seen or b['estado'] == 'ruin':
                continue
            seen.add(b['ref'])
            loc = lambda rs: project_utm(shapely.Polygon(rs[0], [r for r in rs[1:] if len(r) > 3]))
            path = d / 'p' / f"{b['ref']}.json"
            ps = [(loc(rs), p['plantas']) for p in json.loads(path.read_text()) for rs in p['poligonos'] if len(rs[0]) > 3] if path.exists() else []
            ps = [(q, n) for g, n in ps for q in polys(shapely.make_valid(g))]
            parts = merge_floors(ps) if len(ps) < 60 else [(g, n) for g, n in ps if n > 0 and g.area > 8]
            if not ps:
                parts = [(q, 0) for rs in b['poligonos'] if len(rs[0]) > 3 for q in polys(shapely.make_valid(loc(rs))) if q.area > 8]
                # Sin plantas bajadas se estiman por las viviendas, a 90 m² construidos cada una (de 2 a 5); si son pocas, el valor por defecto de `body`.
                n, area = int(b['viviendas'] or 0), sum(q.area for q, _ in parts)
                if n > 2 and area:
                    parts = [(q, int(np.clip(round(n * 90 / area), 2, 5))) for q, _ in parts]
            for n, (g, fl) in enumerate(parts):
                if shapely.contains_xy(es, g.centroid.x, g.centroid.y):
                    got.append((f"{b['ref']}.{n}", g, dict(uso=b['uso'], anyo=int(b['anyo']) if (b['anyo'] or '').isdigit() else 0, plantas=fl, viviendas=int(b['viviendas'] or 0))))
    yield from got
    tree = shapely.STRtree([g for _, g, _ in got]) if got else None
    for k, g, t in houses:
        if g.area < 9 or not shapely.contains_xy(es, g.centroid.x, g.centroid.y):
            continue
        if tree is not None and any(got[q][1].intersection(g).area > .25 * g.area for q in tree.query(g)):
            continue
        fl = t.get('building:levels', '0')
        yield k, g, dict(uso=None, anyo=0, plantas=int(float(fl)) if fl.replace('.', '').isdigit() else 0, viviendas=0)


def project_utm(g):
    return shapely.transform(g, lambda c: np.column_stack(utm_to_local(c[:, 0], c[:, 1])))


# --- clasificación -------------------------------------------------------------------------------


def rnd(key, n=0):
    return zlib.crc32(f'{key}/{n}'.encode()) / 2 ** 32


LUCHON = (4565, -1390, 1900)  # centro y radio de Bagnères-de-Luchon; se recalcula en `main`
SPA = {}


def style_fr(key, g, t, h, tags, centre):
    """`centre`: 0 a 1, lo apretado del caserío."""
    use, kind, area = t['usage_1'], t['nature'], g.area
    wall, roof = (t['materiaux_des_murs'] or '').zfill(2), (t['materiaux_de_la_toiture'] or '').zfill(2)
    spa = (g.centroid.x - SPA['x']) ** 2 + (g.centroid.y - SPA['z']) ** 2 < SPA['r'] ** 2 if SPA else False
    if kind in ('Eglise', 'Chapelle') or use == 'Religieux':
        return S['iglesia']
    if tags.get('building') == 'roof' or kind == 'Serre':
        return S['marquesina']
    if kind == 'Industriel, agricole ou commercial' or use == 'Industriel' or area > 900 and use in ('Agricole', 'Indifférencié'):
        if use == 'Commercial et services' and h < 9:
            return S['comercio']
        return S['nave'] if area > 220 else S['granero']
    if use == 'Agricole' or '6' in wall and use != 'Résidentiel':
        return S['granero']
    if use in ('Annexe', 'Indifférencié') and (area < 45 or h < 3.2):
        return S['anexo']
    if use == 'Sportif':
        return S['publico']
    if h > 13 and area > 260 and not spa and centre < .5:
        return S['bloque']
    if spa and h > 7 and centre > .25:
        return S['termal']
    if use == 'Indifférencié':
        if area > 320:
            return S['publico']
        return S['granero'] if rnd(key, 3) < .45 and area > 55 and h < 8 else S['frances_piedra']
    if use == 'Commercial et services' and centre < .3:
        return S['publico'] if h > 5 else S['comercio']
    if t['nombre_de_logements'] and t['nombre_de_logements'] > 6:
        return S['bloque'] if centre < .5 else S['frances']
    if centre < .22 and '1' not in wall and h < 7.5 or '5' in wall or '3' in wall:
        return S['chale']
    return S['frances_piedra'] if rnd(key, 3) < (.3 if '1' in wall else .1) else S['frances']


def style_es(key, g, t, fl, centre):
    use, area = t['uso'] or '', g.area
    if 'agriculture' in use:
        return S['borda'] if area < 260 else S['nave']
    if 'industrial' in use:
        # El Catastro llama industrial también a cuadras y cocheras de pueblo.
        return S['nave'] if area > 260 else S['borda'] if fl < 3 else S['aranes']
    if area < 32 and fl <= 1:
        return S['anexo']
    if 'retail' in use and fl <= 2 and area > 350:
        return S['comercio']
    if 'publicServices' in use and area > 300:
        return S['publico']
    if t['viviendas'] > 5 or area > 330 and fl >= 4:
        return S['aranes_bloque']
    if not use and fl == 0 and centre < .12:
        return S['borda']
    old = 0 < t['anyo'] < 1940 or not t['anyo']
    return S['aranes'] if rnd(key, 3) < (.62 if old else .5) else S['aranes_enlucido']


# --- preparación ---------------------------------------------------------------------------------


_asphalt = {}


def road_at(g):
    """Asfalto alrededor de una huella, con 30 cm de margen."""
    from suelo import asphalt, roads
    from terreno import T
    p = g.centroid
    k = int(p.x // 256), int(p.y // 256)
    if k not in _asphalt:
        if len(_asphalt) > 30:
            _asphalt.clear()
        q = asphalt(k[0] * 256 - 70, k[1] * 256 - 70, k[0] * 256 + 326, k[1] * 256 + 326)
        # Tampoco en las bocas de túnel (la caseta del portal) ni en los puentes bajos.
        R, mouth = roads(), []
        for i in R.near(k[0] * 256 - 70, k[1] * 256 - 70, k[0] * 256 + 326, k[1] * 256 + 326, (1, 2)):
            t, a, b = R.red['tramos'][R.parts[i][0]], *R.parts[i][1:3]
            if np.abs(T(t['x'][a:b + 1], t['z'][a:b + 1]) - t['y'][a:b + 1]).min() < (14 if R.parts[i][3] == 2 else 5):
                mouth.append(shapely.LineString(np.column_stack([t['x'][a:b + 1], t['z'][a:b + 1]])).buffer(t['medio'][a:b + 1].max() + (1 if R.parts[i][3] == 2 else 0), cap_style='flat'))
        q = shapely.unary_union([q, *mouth])
        _asphalt[k] = q.buffer(.3, 2) if not q.is_empty else q
    return shapely.clip_by_rect(_asphalt[k], *(np.array(g.bounds) + [-2, -2, 2, 2]))


FLAT_OK = [S[q] for q in ('nave', 'comercio', 'publico', 'bloque', 'marquesina', 'iglesia', 'torre')]


def body(g, key, style, country, floors, height, moved=(0, 0)):
    """Cuerpo listo para guardar: contorno, aristas y tejado."""
    c = ring(g)
    f = fit(g, c, *moved) if country == 'FR' else None
    r = [rnd(key, k) for k in range(8)]
    u, L = edges(c)
    ux, uy, l, w = axis(g)
    along = np.abs(u[:, 0] * ux + u[:, 1] * uy) > .75
    if f and f[0] not in ('nada',):
        kind, sel, eave, slope, _ = f
        if kind == 'cuatro' and l > 2.2 * w and w < 6:
            sel, kind = along, 'dos'
        if style not in FLAT_OK:
            if kind == 'plano':
                # Casas y cobertizos: una cubierta «plana» suele ser un tejado que el LiDAR no deja ver (copas, huella movida).
                kind, sel, slope = 'dos', along, .3 if style == S['anexo'] else .5
                eave = eave - slope * w / 4
            slope = max(slope, .2 if style in (S['anexo'], S['granero']) else .36)
    else:
        kind, sel = 'dos', along
        if country == 'ES':
            # Aran: pizarra a unos 45°; la planta bajo cubierta cuenta en el Catastro.
            slope = {S['nave']: .25, S['comercio']: .5, S['anexo']: .6, S['borda']: .9, S['publico']: .75, S['aranes_bloque']: .85}.get(style, .85 + .25 * r[0])
            n = floors or (2 if g.area > 45 else 1)
            attic = n >= 3 and style in (S['aranes'], S['aranes_enlucido'], S['aranes_bloque'], S['publico'])
            eave = (n - 1 if attic else n) * FLOOR + (.9 if attic else .2) + .3 * r[1]
            if style == S['nave']:
                eave = max(4.5, n * 3.6)
            if style in (S['aranes'], S['aranes_enlucido'], S['aranes_bloque'], S['publico']) and r[2] < .22 and l < 1.8 * w:
                sel, kind = np.ones(len(c), bool), 'cuatro'
            if g.area > 1100:
                sel, kind, slope = np.zeros(len(c), bool), 'plano', 0
            slope = min(slope, 7.5 / max(w / 2, 1))
        else:
            slope = .45
            eave = max((height or 5) - .6, 2.2)
            if g.area < 26 and style == S['anexo']:
                slope, eave = .3, min(eave, 3)
    if kind == 'agua' and slope * w > 3.2:
        kind, sel = 'dos', along
    if kind == 'plano':
        slope, sel = 0, np.zeros(len(c), bool)
    flags = np.where(sel, ALERO, HASTIAL)
    return dict(c=c, flags=flags, kind=kind, eave=float(np.clip(eave, 1.9, 45)), slope=float(np.clip(slope, 0, 6.3)), style=style, l=l, w=w)


_ctx = {}


def one(job):
    """Un edificio completo → lista de cuerpos."""
    key, g, t, country, tags, centre, near_geom, line = job
    g = shapely.make_valid(g)
    cut = 0
    road_geom = road_at(g)
    if not road_geom.is_empty and road_geom.intersects(g):
        before = g.area
        h = g.difference(road_geom)
        ps = polys(h)
        if not ps or max(p.area for p in ps) < .45 * before:
            return key, None, 'calzada'
        if h.area < before - .5:
            cut, g = 1, shapely.MultiPolygon([p for p in ps if p.area > .15 * before])
    out = []
    for g0 in polys(tidy(g)):
        if country == 'FR':
            h = t['hauteur'] or 0
            if not h:
                p = g0.representative_point()
                h = float(COPA(p.x, p.y)) or 5
            fl = t['nombre_d_etages'] or 0
            style = style_fr(key, g0, t, h, tags, centre)
        else:
            h, fl = 0, t['plantas']
            style = style_es(key, g0, t, fl, centre)
        if tags.get('building') in ('church', 'chapel', 'cathedral', 'temple') or tags.get('amenity') == 'place_of_worship':
            style = S['iglesia']
        if style == S['iglesia'] and g0.area > 18:
            bodies = church(key, g0, country, tags, h)
        else:
            bodies = []
            for p in no_holes(g0):
                bodies += [(q, style, {}) for q in split(p)]
        moved = shift(g0) if country == 'FR' else (0, 0)
        made = []
        for n, (q, st, extra) in enumerate(bodies):
            q = shapely.make_valid(q)
            q = max(polys(q), key=lambda a: a.area, default=None)
            if q is None or q.area < 5:
                continue
            b = body(q, key, st, country, fl, h, moved)
            # El ajuste a la foto o la simplificación pueden cruzar el contorno o volver a meterlo en la calle.
            c = shapely.Polygon(b['c'])
            if not c.is_valid or not road_geom.is_empty and shapely.make_valid(c).intersection(road_geom).area > .3:
                r = max(polys(shapely.make_valid(c).difference(road_geom).simplify(.1)), key=lambda a: a.area, default=None)
                if r is None or r.area < 5:
                    continue
                q = r
                b = body(q, key, st, country, fl, h, (0, 0))
                if not shapely.Polygon(b['c']).is_valid:
                    continue
            b.update(extra)
            if 'aristas' in extra:
                b['flags'] = np.full(len(b['c']), extra['aristas'])
            b['poly'] = q
            made.append(b)
        made = [m for b in made for m in sane(b)]
        for b in made:
            if b.get('contrafuerte'):
                b.update(kind='plano', slope=0, flags=np.zeros(len(b['c']), int), eave=.84 * next(a['eave'] for a in made if a['style'] == S['iglesia'] and 'contrafuerte' not in a))
        # Cuerpos del mismo edificio: mismas aguas si son casi iguales y prolongación bajo el tejado mayor.
        made.sort(key=lambda b: -b['poly'].area)
        out += joined(made)
    if not out:
        return key, None, 'vacio'
    near = [q for q in (near_geom or [])]
    for b in out:
        mark(b, near, line)
        del b['poly']
    return key, out, 'cortado' if cut else ''


def church(key, g, country, tags, h):
    from edificios_iglesias import bodies
    return bodies(key, g, country, tags, h)


def sane(b):
    """Tejados imposibles: aristas de alero que dejarían parte del cuerpo por debajo de su plano, o que suben sin tope."""
    c, sel = b['c'], b['flags'] == ALERO
    if not sel.any() or b['style'] == S['torre']:
        return [b]
    hull = b['poly'].convex_hull
    if hull.area > b['poly'].area * 1.002 and hull.area < b['poly'].area * 1.12 and not hull.intersects(road_at(hull)):
        # Casi convexo: se toma la envolvente.
        b['poly'], c = hull, ring(hull)
        b['c'] = c
        sel = next(s for n, s in layouts(c, hull) if n == (b['kind'] if b['kind'] in ('dos', 'atravesado', 'cuatro') else 'dos'))
    u, _ = edges(c)
    n = np.column_stack([-u[:, 1], u[:, 0]])
    d = ((c[:, None] - c[None]) * n[None]).sum(-1)  # vértice, arista
    sel = sel & (d.min(0) > -.5)
    limit = .5 * b['w'] * 1.25 + .6
    if not sel.any() or rise(c, sel, inner_points(b['poly'])).max() > limit:
        sel = d.min(0) > -.5
        if not sel.any() or rise(c, sel, inner_points(b['poly'])).max() > limit:
            # Planta irregular: cubierta casi plana.
            sel, b['slope'], b['kind'] = np.zeros(len(c), bool), 0, 'plano'
    b['flags'] = np.where(sel, ALERO, HASTIAL)
    return [b]


def inner_points(g):
    a, b, c, d = g.bounds
    s = max(.6, max(c - a, d - b) / 24)
    X, Z = np.meshgrid(np.arange(a, c + s, s), np.arange(b, d + s, s))
    m = shapely.contains_xy(g, X, Z)
    return np.vstack([np.column_stack([X[m], Z[m]]), ring(g)])


def joined(made):
    for k, b in enumerate(made):
        c = b['c']
        u, L = edges(c)
        mid = c + u * L[:, None] / 2
        out = np.column_stack([u[:, 1], -u[:, 0]])
        wall = np.zeros(len(c), int)
        if b['style'] == S['torre'] or 'contrafuerte' in b:
            b['wall'] = wall
            continue
        for m, o in enumerate(made):
            if o is b or o['style'] == S['torre'] or 'contrafuerte' in o:
                continue
            hit = shapely.contains_xy(o['poly'], *(mid + out * .3).T)
            if not hit.any():
                continue
            lower = b['eave'] <= o['eave'] + .6
            if m < k and abs(b['eave'] - o['eave']) < 1.4:
                b['eave'] = o['eave'] - .04 * k
                if b['w'] <= o['w'] * 1.1 and b['slope'] and o['slope']:
                    b['slope'] = o['slope']
                lower = True
            for e in np.nonzero(hit)[0]:
                wall[e] = INTERIOR if lower else MEDIANERA
                # El ala entra por debajo del cuerpo mayor hasta su cumbrera.
                if m < k and lower and b['slope'] and o['slope'] and b['w'] < o['w'] * 1.05 and (b['flags'][e] == HASTIAL or b['kind'] == 'cuatro' and len(c) == 4):
                    b['flags'][e] = HASTIAL
                    was = c.copy()
                    push(c, e, out[e], min(o['w'] / 2, 7))
                    g = shapely.Polygon(c)
                    if not g.is_valid or g.intersection(road_at(g)).area > 1:
                        c[:] = was
        b['wall'] = wall
    return made


def push(c, e, n, d):
    """Desplaza una arista hacia fuera siguiendo a sus vecinas."""
    k = len(c)
    a, b = e, (e + 1) % k
    for v, other in ((a, (a - 1) % k), (b, (b + 1) % k)):
        s = c[v] - c[other]
        L = np.hypot(*s)
        cos = (s / max(L, 1e-6)) @ n
        c[v] = c[v] + (s / L * d / cos if cos > .6 else n * d)


def mark(b, near, line):
    """Medianeras con otros edificios y fachada principal hacia la calle."""
    c, wall = b['c'], b['wall']
    u, L = edges(c)
    out = np.column_stack([u[:, 1], -u[:, 0]])
    flags = b['flags'].copy()
    if near:
        for e in np.nonzero(wall == LIBRE)[0]:
            q = c[e] + u[e] * L[e] * np.array([[.2], [.5], [.8]]) + out[e] * .45
            hits = sum(any(shapely.contains_xy(g, *p) and h > b['eave'] - 2.5 for g, h in near) for p in q)
            if hits >= 2:
                wall[e] = MEDIANERA
    street = np.zeros(len(c), bool)
    free = wall == LIBRE
    if line is not None and free.any():
        mid = c + u * L[:, None] / 2
        pts = shapely.points(mid)
        near_pt = shapely.get_coordinates(shapely.line_interpolate_point(line, shapely.line_locate_point(line, pts)))
        v = near_pt - mid
        D = np.maximum(np.hypot(*v.T), .1)
        face = (v / D[:, None] * out).sum(1)
        score = np.where(free, face * np.minimum(L, 14) - .12 * D, -99)
        k = int(np.argmax(score))
        if L[k] > 1.8:
            wall[k] = PRINCIPAL
        street = free & (face > .35) & (D < 40)
        b['dist'] = float(D.min())
    elif free.any():
        wall[int(np.argmax(np.where(free, L, 0)))] = PRINCIPAL
    b['e'] = (flags | wall << 2 | street << 4).astype('u1')


def main(only=None):
    """`only`: piezas que se preparan, para probar; por defecto, todas."""
    fr, es = (shapely.geometry.shape(json.loads((WORK / 'pais.json').read_text())[k]) for k in ('FR', 'ES'))
    for q in (fr, es):
        shapely.prepare(q)
    zone = AREA_L.buffer(150)
    shapely.prepare(zone)
    houses = osm()
    otree = shapely.STRtree([g for _, g, _ in houses])
    items = []
    for country, src in (('FR', france(fr)), ('ES', spain(es, houses))):
        n = 0
        for k, g, t in src:
            if shapely.contains_xy(zone, g.centroid.x, g.centroid.y):
                items.append((k, g, t, country))
                n += 1
        print(country, n, 'huellas', flush=True)
    geoms = np.array([shapely.make_valid(q[1]) for q in items], dtype=object)
    tree = shapely.STRtree(geoms)
    # Repetidos: lo que solapa más de la mitad con otra huella mayor.
    a, b = tree.query(geoms, predicate='intersects')
    m = a < b
    a, b = a[m], b[m]
    inter = shapely.area(shapely.intersection(geoms[a], geoms[b]))
    area = shapely.area(geoms)
    small = np.where(area[a] < area[b], a, b)
    drop = set(small[inter > .5 * area[small]].tolist())
    print('repetidos', len(drop), flush=True)
    for k in np.nonzero((inter > .5) & (inter <= .5 * area[small]))[0]:
        s, o = small[k], a[k] + b[k] - small[k]
        geoms[s] = shapely.make_valid(geoms[s].difference(geoms[o].buffer(.02)))
    alive = np.array([k for k in range(len(items)) if k not in drop])
    cen = shapely.get_coordinates(shapely.centroid(geoms[alive]))
    from scipy.spatial import cKDTree
    kd = cKDTree(cen)
    # Lo apretado del caserío: superficie construida a menos de 45 m.
    A = area[alive]
    dens = np.array([A[q].sum() for q in kd.query_ball_point(cen, 45)]) / (np.pi * 45 ** 2)
    centre = np.clip((dens - .12) / .35, 0, 1)
    spa = json.loads('[0.5935, 42.7890]')
    x, z = ll_to_local(*spa)
    SPA.update(x=float(x), z=float(z), r=1300)
    lines = [shapely.LineString(np.column_stack([t['x'], t['z']])) for t in pickle.loads((WORK / 'red.pkl').read_bytes())['tramos'] if len(t['x']) > 1]
    ltree = shapely.STRtree(lines)
    height = {}
    for k in alive:
        t = items[k][2]
        height[k] = (t['hauteur'] or 4) if items[k][3] == 'FR' else max(1, t['plantas'] or 2) * FLOOR
    jobs = []
    for n, k in enumerate(alive):
        key, _, t, country = items[k]
        g = geoms[k]
        if g.is_empty or g.area < 6 or only and (int(g.centroid.x // TILE), int(g.centroid.y // TILE)) not in only:
            continue
        near = [(geoms[i], height[i]) for i in tree.query(g.buffer(1)) if i != k and i in height]
        tags = {}
        for i in otree.query(g.representative_point(), predicate='intersects'):
            tags = houses[i][2]
        i = ltree.nearest(g)
        line = lines[i] if shapely.distance(lines[i], g) < 120 else None
        if line is not None and line.length > 400:
            line = line.intersection(g.buffer(160))
            line = max(shapely.get_parts(line), key=lambda s: s.length) if line.geom_type != 'LineString' else line
        jobs.append((key, g, t, country, tags, float(centre[n]), near, line))
    shops = []
    for n in ('cat', 'mp'):
        for x_, y_, t in pickle.loads((WORK / f'osm_{n}.pkl').read_bytes())['nodos'].values():
            if 'shop' in t or t.get('amenity') in ('restaurant', 'cafe', 'bar', 'pub', 'fast_food', 'bank', 'pharmacy', 'post_office'):
                shops.append(ll_to_local(x_, y_))
    stree = shapely.STRtree([q[1] for q in jobs])
    open_shop = {jobs[k][0] for p in shops for k in [stree.nearest(shapely.Point(p))] if shapely.distance(jobs[k][1], shapely.Point(p)) < 6}
    print(len(open_shop), 'con comercio', flush=True)
    jobs.sort(key=lambda q: (q[1].centroid.x // 256, q[1].centroid.y // 256))
    print(len(jobs), 'edificios', flush=True)
    out, why = collections.defaultdict(list), collections.Counter()
    with ProcessPoolExecutor(2, initializer=SPA.update, initargs=(dict(SPA),)) as pool:
        for job, (key, bodies, note) in zip(jobs, pool.map(one, jobs, chunksize=60)):
            why[note or 'bien'] += 1
            if not bodies:
                continue
            p = bodies[0]['c'].mean(0)
            for b in bodies:
                b['key'], b['pais'], b['centro'] = key, job[3], job[5]
                b['anyo'] = job[2].get('anyo', 0)
                b['tienda'] = key in open_shop or 'shop' in job[4] or '4_2' in (job[2].get('uso') or '')
                b['cubierta'] = job[2].get('materiaux_de_la_toiture') or ''
            out[int(p[0] // TILE), int(p[1] // TILE)].append(bodies)
    print(dict(why), sum(len(b) for v in out.values() for b in v), 'cuerpos', len(out), 'piezas')
    print(collections.Counter(STYLES[b[0]['style']] for v in out.values() for b in v).most_common())
    print(collections.Counter(b['kind'] for v in out.values() for q in v for b in q).most_common())
    tmp = CACHE.with_suffix('.tmp')
    tmp.write_bytes(pickle.dumps(dict(out)))
    tmp.replace(CACHE)


# --- tablas --------------------------------------------------------------------------------------

_data = None


def data():
    global _data
    if _data is None:
        _data = pickle.loads(CACHE.read_bytes())
    return _data


def roof_look(b, c):
    """Material y tono de la cubierta según la ortofoto: (material, rojo, verde, azul) con 128 = tono de la textura."""
    from mosaico import X0, Z0, opened
    st, code = b['style'], b.get('cubierta', '')
    light = st in (S['nave'], S['comercio'], S['marquesina'])
    base = {SLATE: (91, 95, 99), TILE_: (150, 92, 68), SHEET: (176, 176, 176), FLAT: (148, 145, 139)}
    global _photo
    if _photo is None:
        _photo = opened('O', 'r')
    m = c.mean(0)
    n = max(3, int(min(np.ptp(c[:, 0]), np.ptp(c[:, 1]), 14) * 1.2))
    px, pz = np.round((m - [X0, Z0]) * 2).astype(int)
    q = np.array(_photo[max(pz - n // 2, 0):pz + n // 2 + 1, max(px - n // 2, 0):px + n // 2 + 1], 'f4').reshape(-1, 3)
    good = len(q) > 3 and q.max() > 20
    if good:
        lum = q.mean(1)
        rgb = np.median(q[lum >= np.median(lum)], 0)
    red = good and rgb[0] - rgb[2] > 26 and rgb[0] > rgb[1] * 1.1
    if b['kind'] == 'plano' and b['c'].shape[0] and not red:
        mat = FLAT if not light else SHEET
    elif light or '3' in code and not red:
        mat = TILE_ if red and '1' in code else SHEET
    elif good:
        mat = TILE_ if red else SLATE
        if not red and '1' in code and '2' not in code and rgb[0] - rgb[2] > 10:
            mat = TILE_
        if mat == SLATE and st in (S['granero'], S['anexo']) and rgb.mean() > 150:
            mat = SHEET
    else:
        mat = SLATE if b['pais'] == 'ES' or '2' in code else TILE_
    if b['pais'] == 'ES' and mat == TILE_ and rgb[0] - rgb[2] < 45:
        mat = SLATE
    if not good:
        return mat, 128, 128, 128
    k = rgb / np.array(base[mat])
    # La foto trae su propia luz: el tono se acerca a la mitad y se acota.
    k = np.clip(k / max(k.mean(), .1) * np.clip(k.mean(), .55, 1.7) ** .6, .5, 1.75)
    if mat in (SLATE, TILE_):
        k = 1 + (k - 1) * .7
    return mat, *np.round(128 * k).astype(int).clip(40, 255)


_photo = None


def pieza(i, j):
    """Tablas `edif/…` de una pieza."""
    from suelo import suelo
    groups = sorted(data().get((i, j), []), key=lambda g: (int(g[0]['c'][0, 0] // 40), g[0]['c'][0, 1]))
    x0, z0 = i * TILE, j * TILE
    rows, pts = [], []
    for g in groups:
        for n, b in enumerate(g):
            c = np.round((b['c'] - [x0, z0]) * 50) / 50
            keep = np.hypot(*(np.roll(c, -1, 0) - c).T) > .12
            if not 3 <= keep.sum() <= 250 or np.abs(c).max() > 650:
                continue
            # Fuera las aristas diminutas: se quita el vértice del que salen y la anterior se alarga.
            c, e = c[keep], b['e'][keep]
            u, L = edges(c)
            out = np.column_stack([u[:, 1], -u[:, 0]])
            mid = c + u * L[:, None] / 2
            p = np.vstack([c + out * 1.1, mid + out * 1.1, mid + out * 2.2]) + [x0, z0]
            rows.append((b, c, e, L, n == 0, len(pts), len(p)))
            pts.extend(p)
    if not rows:
        return {}
    pts = np.array(pts)
    H = suelo(pts[:, 0], pts[:, 1])
    num, ver, edg, gro, lev, dat = [], [], [], [], [], []
    floor0 = eave0 = 0
    for b, c, e, L, first, at, n in rows:
        h = H[at:at + n].reshape(3, -1)
        wall = e >> 2 & 3
        open_ = wall != INTERIOR
        ring_ = np.concatenate([h[0], h[1][open_]])
        main_ = np.flatnonzero(wall == PRINCIPAL)
        mean = float(np.percentile(ring_, 40))
        if len(main_):
            y = float(np.min(h[:, main_[0]]))
        else:
            y = float(np.percentile(ring_, 30))
        y = float(np.clip(y, ring_.min(), ring_.min() + 3.5))
        eave = (mean if b['pais'] == 'FR' else max(y, mean - 1)) + b['eave']
        if first:
            floor0, eave0 = y, eave
        elif abs(y - floor0) < 3.2 and b['style'] != S['torre']:
            y = floor0
        eave = max(eave, y + 2.0)
        low = min(ring_.min(), y) - .6
        mat = roof_look(b, c + [x0, z0])
        num.append(len(c)); ver.append(np.round(c * 50)); edg.append(e)
        gro.append(np.clip(np.round((np.minimum(h[0], np.roll(h[1], 1)) * .5 + h[0] * .5 - y) * 10), -127, 127))
        lev.append([round(y * 100), round((eave - y) * 100), round((low - y) * 100)])
        flags = first | (b['pais'] == 'ES') << 1 | bool(b.get('tienda')) << 2 | (b.get('anyo', 0) >= 1960) << 3
        dat.append([b['style'], mat[0], round(b['slope'] * 40), flags, zlib.crc32(b['key'].encode()) & 255, round(b['centro'] * 255), mat[1], mat[2], mat[3], min(int(b.get('dist', 250)), 255)])
    return {'edif/n': np.array(num, 'u1'), 'edif/v': np.vstack(ver).astype('<i2'), 'edif/e': np.concatenate(edg).astype('u1'),
            'edif/s': np.concatenate(gro).astype('i1'), 'edif/y': np.array(lev, '<i4'), 'edif/d': np.array(dat, 'i4').clip(0, 255).astype('u1')}


if __name__ == '__main__':
    main()
