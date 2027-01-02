"""Genera las piezas del mapa: relieve con las carreteras cosidas, marcas, aceras, tableros, túneles, árboles, foto y ejes."""
import io
import json
import pickle
import sys
import time
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely
from PIL import Image
from rasterio.features import rasterize
from rasterio.transform import Affine
from scipy.ndimage import binary_dilation, gaussian_filter, maximum_filter
from scipy.spatial import Delaunay

import cobertura as cob
from formato import pack
from mosaico import X0, Z0, opened
from red import load_osm
from suelo import asphalt, junctions, polygons, roads, suelo
from terreno import T
from zona import *

mm = lambda a: np.round(np.asarray(a) * 1000).astype('<i4')
SURFACE = {'gravel': 3, 'compacted': 3, 'unpaved': 3, 'fine_gravel': 3, 'dirt': 3, 'ground': 3, 'earth': 3, 'grass': 3, 'pebblestone': 3,
           'concrete': 2, 'concrete:plates': 2, 'paving_stones': 4, 'sett': 4, 'cobblestone': 4, 'unhewn_cobblestone': 4}


def window(name, x0, z0, size, scale):
    """Trozo de una malla continua; fuera, ceros."""
    a = opened(name, 'r')
    c, r, n = int(round((x0 - X0) * scale)), int(round((z0 - Z0) * scale)), int(round(size * scale))
    out = np.zeros((n, n) + a.shape[2:], a.dtype)
    r0, r1, c0, c1 = max(r, 0), min(r + n, a.shape[0]), max(c, 0), min(c + n, a.shape[1])
    if r1 > r0 and c1 > c0:
        out[r0 - r:r1 - r, c0 - c:c1 - c] = a[r0:r1, c0:c1]
    return out


def along(line, step):
    """Puntos repartidos por una línea, con sus vértices."""
    c = shapely.get_coordinates(shapely.segmentize(line, step))
    return c


def thin(p, d, keep=None):
    """Quita puntos a menos de `d` de otro anterior, por casillas."""
    if not len(p):
        return p
    k = np.floor(p / d).astype(np.int64)
    _, i = np.unique(k[:, 0] * 1000003 + k[:, 1], return_index=True)
    return p[np.sort(i)]


def order(p):
    """Orden en zigzag de casillas: vértices vecinos, números parecidos, menos peso."""
    q = np.floor((p - p.min(0)) / 16).astype(np.int64)
    code = np.zeros(len(p), np.int64)
    for b in range(8):
        code |= ((q[:, 0] >> b) & 1) << (2 * b) | ((q[:, 1] >> b) & 1) << (2 * b + 1)
    return np.argsort(code, kind='stable')


def normals(pos, tri, rim):
    """Normales de la malla; en el borde de la pieza, las del relieve, para que no se note la junta."""
    a, b, c = (pos[tri[:, k]] for k in range(3))
    f = np.cross(b - a, c - a)
    n = np.zeros_like(pos)
    for k in range(3):
        np.add.at(n, tri[:, k], f)
    i = np.flatnonzero(rim)
    if len(i):
        e = 2.0
        x, z = pos[i, 0], pos[i, 2]
        gx = (suelo(x + e, z) - suelo(x - e, z)) / (2 * e)
        gz = (suelo(x, z + e) - suelo(x, z - e)) / (2 * e)
        n[i] = np.column_stack([-gx, np.ones(len(i)), -gz])
    n /= np.maximum(np.linalg.norm(n, axis=1), 1e-9)[:, None]
    n[n[:, 1] < 0] *= -1
    return np.round(n[:, [0, 2]] * 127).astype('i1')


def ground(x0, z0):
    """Malla única de suelo y asfalto. Los bordes del asfalto son vértices de las dos partes."""
    x1, z1 = x0 + TILE, z0 + TILE
    box = shapely.box(x0, z0, x1, z1)
    wide = asphalt(x0 - 30, z0 - 30, x1 + 30, z1 + 30)
    shapely.prepare(wide)
    road = shapely.intersection(wide, box, grid_size=.001)
    sets, near = [], lambda p: shapely.distance(shapely.points(p), wide) if len(p) else np.zeros(0)
    edge = np.zeros((0, 2))
    if not wide.is_empty:
        rim = shapely.boundary(wide)
        clip = shapely.intersection(rim, box)
        edge = np.round(np.vstack([along(g, 3.0) for g in shapely.get_parts(clip) if g.geom_type == 'LineString' and g.length > .01] or [np.zeros((0, 2))]), 3)
        # En la costura con la pieza vecina, exactamente en la línea: un milímetro deja una astilla que frena al coche.
        for k, lines in ((0, (x0, x1)), (1, (z0, z1))):
            for v in lines:
                edge[np.abs(edge[:, k] - v) < .02, k] = v
                edge = edge[(edge[:, k] == v) | (np.abs(edge[:, k] - v) > .3)]
        _, i = np.unique(np.round(edge * 20).astype(np.int64), axis=0, return_index=True)
        edge = edge[np.sort(i)]
    # Borde de la pieza: los mismos puntos en las dos vecinas.
    g = np.arange(0, TILE + 1, 8.0)
    sides = np.vstack([np.column_stack([x0 + g, 0 * g + z0]), np.column_stack([x0 + g, 0 * g + z1]), np.column_stack([0 * g + x0, z0 + g]), np.column_stack([0 * g + x1, z0 + g])])
    sides = np.unique(sides, axis=0)
    sides = sides[(shapely.distance(shapely.points(sides), shapely.boundary(wide)) > .7) | np.isin(sides, (x0, x1)).any(1) & np.isin(sides[:, 1], (z0, z1)) & np.isin(sides[:, 0], (x0, x1))] if not wide.is_empty else sides
    base = [edge, sides]
    free = []
    if not road.is_empty:
        R = roads()
        for i in R.near(x0, z0, x1, z1, (0,)):
            k, a, b, *_ = R.parts[i]
            t = R.red['tramos'][k]
            n = np.column_stack([np.sin(t['rumbo'][a:b + 1]), np.cos(t['rumbo'][a:b + 1])])
            c = np.column_stack([t['x'][a:b + 1], t['z'][a:b + 1]])
            free += [c + n * (t['medio'][a:b + 1, None] * f) for f in (0, -.5, .5)]
        for d, s in ((1.3, 4), (3, 4), (5.5, 5), (9, 6)):
            r = wide.buffer(d, 2)
            free += [along(shapely.boundary(q), s) for q in shapely.get_parts(r)]
    for s, far in ((8, 42), (16, 170), (32, 1e9)):
        u = np.arange(s / 2, TILE, s) if s < 32 else np.arange(16, TILE, 32)
        gx, gz = np.meshgrid(x0 + u, z0 + u)
        p = np.column_stack([gx.ravel(), gz.ravel()])
        d = near(p) if not wide.is_empty else np.full(len(p), 1e6)
        lo = {8: 11, 16: 42, 32: 170}[s]
        free.append(p[(d >= lo) & (d < far)])
    for i in roads().near(x0, z0, x1, z1, (1,)):
        k, a, b, *_ = roads().parts[i]
        t = roads().red['tramos'][k]
        n = np.column_stack([np.sin(t['rumbo'][a:b + 1]), np.cos(t['rumbo'][a:b + 1])])
        c = np.column_stack([t['x'][a:b + 1], t['z'][a:b + 1]])
        free += [c + n * (t['medio'][a:b + 1] + e)[:, None] * s for e in (.4, 2) for s in (-1, 1)] + [c]
    for i in roads().near(x0, z0, x1, z1, (2,)):
        # Bocas de túnel: el terreno se parte justo por los bordes del hueco.
        k, a, b, *_ = roads().parts[i]
        t = roads().red['tramos'][k]
        u = np.arange(a, b + .01, .5)
        g = lambda v: np.interp(u, np.arange(a, b + 1), v[a:b + 1])
        n, c = np.column_stack([np.sin(g(t['rumbo'])), np.cos(g(t['rumbo']))]), np.column_stack([g(t['x']), g(t['z'])])
        q = np.abs(T(c[:, 0], c[:, 1]) - g(t['y'])) < 25
        free += [(c + n * (g(t['medio']) + 1.1)[:, None] * s)[q] for s in (-1, 0, 1)]
    free = np.vstack(free)
    free = free[(free[:, 0] > x0 + 1) & (free[:, 0] < x1 - 1) & (free[:, 1] > z0 + 1) & (free[:, 1] < z1 - 1)]
    if not wide.is_empty:
        free = free[shapely.distance(shapely.points(free), shapely.boundary(wide)) > .75]
    free = np.round(thin(free, 1.6), 3)
    p = np.vstack([*base, free])
    # Un punto suelto pegado a otro daría triángulos como agujas.
    _, i = np.unique(np.round(p * 1000).astype(np.int64), axis=0, return_index=True)
    p = p[np.sort(i)]
    p = p[order(p)]
    tri = Delaunay(p).simplices
    a, b, c = p[tri[:, 0]], p[tri[:, 1]], p[tri[:, 2]]
    area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    tri[area > 0] = tri[area > 0][:, [0, 2, 1]]
    tri = tri[np.abs(area) > 1e-4]
    m = p[tri].mean(1)
    on = shapely.contains_xy(wide, m[:, 0], m[:, 1]) if not wide.is_empty else np.zeros(len(tri), bool)
    h = suelo(p[:, 0], p[:, 1])
    # Boca de túnel: fuera el terreno que taparía el hueco.
    hole = np.zeros(len(tri), bool)
    for i in roads().near(x0, z0, x1, z1, (2,)):
        y, d, half, _, _ = roads().locate(i, m[:, 0], m[:, 1])
        hole |= (d < half + 1.1) & (h[tri].max(1) > y - .6) & (h[tri].min(1) < y + 7.5)
    tri, on = tri[~(hole & ~on)], on[~(hole & ~on)]
    rim = (p[:, 0] <= x0) | (p[:, 0] >= x1) | (p[:, 1] <= z0) | (p[:, 1] >= z1)
    pos = np.column_stack([p[:, 0], h, p[:, 1]])
    nrm = normals(pos, tri, rim)
    first = tri.min(1)
    o = np.lexsort((first, on))
    tri, on = tri[o], on[o]
    tri = np.take_along_axis(tri, (tri.argmin(1)[:, None] + np.arange(3)) % 3, 1)
    out = {'suelo/pos': mm(pos - [x0, 0, z0]), 'suelo/tri': tri.astype('<i4'), 'suelo/nrm': nrm, 'suelo/corte': np.array([(~on).sum()], '<i4')}
    if on.any():
        out['suelo/via'] = dress(p, np.unique(tri[on]))
    return out, road, pos, tri


def dress(p, used):
    """Por vértice de asfalto: firme, tono y rodadas (0 a 255)."""
    R = roads()
    out = np.zeros((len(p), 3), 'u1')
    x, z = p[used, 0], p[used, 1]
    best, mat, tone, lane = np.full(len(used), 9.0), np.zeros(len(used)), np.full(len(used), 128.0), np.zeros(len(used))
    for i in R.near(x.min(), z.min(), x.max(), z.max(), (0,)):
        _, d, half, side, u = R.locate(i, x, z)
        k = R.parts[i][0]
        t = R.red['tramos'][k]
        via = R.red['vias'][t['via'][min(R.parts[i][1] + 1, len(t['via']) - 1)]]
        q = d / half - t['rango'] * .02 < best
        q &= d < half + 1
        best[q] = (d / half - t['rango'] * .02)[q]
        mat[q] = SURFACE.get(via['tags'].get('surface'), 1 if t['rango'] >= 6 else 0)
        # Cada vía, su tono: el firme no es igual en todas.
        tone[q] = 128 + (via['id'] * 7919 % 61 - 30) * (1 if t['rango'] < 7 else .5)
        two = via['sentido'] == 0 and t['medio'].max() > 2.4
        c = np.abs(np.abs(side) - half * .5) if two else np.abs(side)
        lane[q] = np.clip(1 - np.abs(c - .8) / .7, 0, 1)[q] * 255
    out[used] = np.column_stack([mat, np.clip(tone, 0, 255), lane]).astype('u1')
    return out


_marks = None


def ribbons(x0, z0, road):
    global _marks
    if _marks is None:
        m = pickle.loads((WORK / 'marcas.pkl').read_bytes())
        _marks = (m, shapely.STRtree([shapely.LineString(q[0]) for q in m]))
    marks, tree = _marks
    box = shapely.box(x0, z0, x0 + TILE, z0 + TILE)
    P, Q, n = [], [], 0
    for i in np.sort(tree.query(box)):
        c, w, on, off, _ = marks[i]
        d = np.r_[0, np.cumsum(np.hypot(*np.diff(c, axis=0).T))]
        L = d[-1]
        s = np.arange(0, L, on + off) if on else np.array([0.0])
        e = np.minimum(s + on, L) if on else np.array([L])
        mid = np.column_stack([np.interp((s + e) / 2, d, c[:, k]) for k in (0, 1)])
        if on:
            q = (mid[:, 0] >= x0) & (mid[:, 0] < x0 + TILE) & (mid[:, 1] >= z0) & (mid[:, 1] < z0 + TILE)
            s, e = s[q], e[q]
        elif L > 6:
            s = np.arange(0, L, 4.0); e = np.minimum(s + 4, L)
            mid = np.column_stack([np.interp((s + e) / 2, d, c[:, k]) for k in (0, 1)])
            q = (mid[:, 0] >= x0) & (mid[:, 0] < x0 + TILE) & (mid[:, 1] >= z0) & (mid[:, 1] < z0 + TILE)
            s, e = s[q], e[q]
        elif not box.contains(shapely.Point(mid[0])):
            continue
        ok = e - s > .15
        for a, b in zip(s[ok], e[ok]):
            k = max(2, int((b - a) / 2.1) + 1)
            u = np.linspace(a, b, k)
            p = np.column_stack([np.interp(u, d, c[:, j]) for j in (0, 1)])
            g = np.gradient(p, axis=0)
            g /= np.maximum(np.hypot(*g.T), 1e-9)[:, None]
            r = np.column_stack([-g[:, 1], g[:, 0]]) * w / 2
            P.append(np.stack([p - r, p + r], 1).reshape(-1, 2))
            f = n + 2 * np.arange(k - 1)
            Q.append(np.column_stack([f, f + 2, f + 1, f + 1, f + 2, f + 3]).reshape(-1, 3))
            n += 2 * k
    if not n:
        return {}
    p, tri = np.vstack(P), np.vstack(Q)
    R = roads()
    h, w, _ = R.height(p[:, 0], p[:, 1])
    hb, wb, db = R.height(p[:, 0], p[:, 1], (1, 2))
    h = np.where((wb > w) & (db < .5), np.where((w > 0) & (np.abs(h - hb) < .4), np.maximum(h, hb), hb), h)
    a, b, c = p[tri[:, 0]], p[tri[:, 1]], p[tri[:, 2]]
    area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    tri[area > 0] = tri[area > 0][:, [0, 2, 1]]
    return {'marca/pos': mm(np.column_stack([p[:, 0] - x0, h + .012, p[:, 1] - z0])), 'marca/tri': tri.astype('<i4')}


def strips(x0, z0):
    """Tableros y túneles: perfiles transversales barridos por el eje."""
    R, out = roads(), {}
    deck, deck_t, tube, tube_t = [], [], [], []
    nd = nt = 0
    for i in R.near(x0, z0, x0 + TILE, z0 + TILE, (1, 2)):
        k, a, b, kind, _, _ = R.parts[i]
        t = R.red['tramos'][k]
        m = (a + b) // 2
        if not (x0 <= t['x'][m] < x0 + TILE and z0 <= t['z'][m] < z0 + TILE):
            continue
        q = np.arange(a, b + 1)
        r = np.column_stack([np.sin(t['rumbo'][q]), np.cos(t['rumbo'][q])])
        c = np.column_stack([t['x'][q], t['z'][q]])
        half, y, bank = t['medio'][q], t['y'][q], t['peralte'][q]

        def sweep(prof):
            """`prof`: lista de (desplazamiento lateral, altura sobre la rasante)."""
            rows = np.stack([np.column_stack([c[:, 0] + r[:, 0] * o, y + bank * np.clip(o, -half, half) + v, c[:, 1] + r[:, 1] * o]) for o, v in prof], 1)
            return rows
        first, last = (q[0] == 0 or not (t['puente'] | t['tunel'])[q[0] - 1]), (q[-1] == len(t['x']) - 1 or not (t['puente'] | t['tunel'])[q[-1] + 1])
        if kind == 1:
            e = half + .55
            prof = [(-e, .0), (-half, 0), (half * 0, 0), (half, 0), (e, 0), (e, -1.0), (-e, -1.0), (-e, 0)]
            g = sweep(prof)
            # En los extremos enrasa con la calzada de tierra, que en un cruce puede ir unos centímetros más alta o más baja.
            for on, u in ((first, 0), (last, len(q) - 1)):
                if on:
                    h, w, _ = R.height(g[u, 1:4, 0], g[u, 1:4, 2])
                    step = np.where(w > 0, np.clip(h - g[u, 1:4, 1], -.4, .4), 0)[[0, 0, 1, 2, 2, 2, 0, 0]]
                    fade = np.clip(1 - np.abs(np.arange(len(q)) - u) * t['paso'] / 12, 0, 1)
                    g[:, :, 1] += fade[:, None] * step
            mat = np.array([2, 0, 0, 2, 2, 2, 2])
        else:
            w = half + .9
            prof = [(half, 0), (half, .12), (w, .12)] + [(w * np.cos(v), 2.6 + 3.9 * np.sin(v)) for v in np.linspace(0, np.pi, 9)] + [(-w, .12), (-half, .12), (-half, 0), (half, 0)]
            g = sweep(prof)
            mat = np.array([2, 2] + [5] * 4 + [6] * 2 + [5] * 4 + [2, 2, 0])
        rows, cols = g.shape[:2]
        # Cada cara con sus propios vértices, para que las aristas se vean vivas.
        for j in range(cols - 1):
            v = g[:, j:j + 2].reshape(-1, 3)
            f = 2 * np.arange(rows - 1)
            tri = np.column_stack([f, f + 1, f + 2, f + 1, f + 3, f + 2]).reshape(-1, 3)
            if kind == 1:
                deck.append(np.column_stack([v, np.full(len(v), mat[j])])); deck_t.append(tri + nd); nd += len(v)
            else:
                tube.append(np.column_stack([v, np.full(len(v), mat[j])])); tube_t.append(tri + nt); nt += len(v)
        if kind == 2:
            for on, u in ((first, 0), (last, rows - 1)):
                if not on:
                    continue
                ring = g[u][2:13]
                o = np.array([p[0][u] for p in prof[2:13]])
                big = ring.copy()
                side = np.sign(o) * (np.abs(half[u] + .9) + 2.2)
                side[5] = 0
                big[:, 0], big[:, 2] = c[u, 0] + r[u, 0] * side, c[u, 1] + r[u, 1] * side
                big[:, 1] = y[u] + np.where(np.arange(len(o)) % 10 == 0, -1.0, 8.2)
                v = np.stack([ring, big], 1).reshape(-1, 3)
                f = 2 * np.arange(len(ring) - 1)
                tri = np.column_stack([f, f + 1, f + 2, f + 1, f + 3, f + 2]).reshape(-1, 3)
                tube.append(np.column_stack([v, np.full(len(v), 2)])); tube_t.append(tri + nt); nt += len(v)
    for name, v, f in (('tablero', deck, deck_t), ('tubo', tube, tube_t)):
        if v:
            v, f = np.vstack(v), np.vstack(f)
            out[f'{name}/pos'] = mm(v[:, :3] - [x0, 0, z0]); out[f'{name}/tri'] = f.astype('<i4'); out[f'{name}/mat'] = v[:, 3].astype('u1')
    return out


def sidewalks(x0, z0, road, town):
    """Aceras: donde OSM las da y, en casco urbano, a los lados de las calles con calzada de más de 4,4 m."""
    R = roads()
    bands = []
    for i in R.near(x0, z0, x0 + TILE, z0 + TILE, (0,)):
        k, a, b, *_ = R.parts[i]
        t = R.red['tramos'][k]
        via = R.red['vias'][t['via'][min(a + 1, len(t['via']) - 1)]]
        g = via['tags']
        tag = g.get('sidewalk') or g.get('sidewalk:both') or ''
        sides = {'both': (-1, 1), 'yes': (-1, 1), 'left': (-1,), 'right': (1,)}.get(tag)
        if g.get('sidewalk:left') in ('yes', 'separate'): sides = (*(sides or ()), -1)
        if g.get('sidewalk:right') in ('yes', 'separate'): sides = (*(sides or ()), 1)
        if t['inverso'][min(a + 1, len(t['via']) - 1)] and sides:
            sides = tuple(-s for s in sides)
        if sides is None and tag in ('', 'separate'):
            m = (a + b) // 2
            c, r = int((t['x'][m] - x0 + 64) / 4), int((t['z'][m] - z0 + 64) / 4)
            inside = 0 <= c < town.shape[1] and 0 <= r < town.shape[0] and town[r, c]
            sides = (-1, 1) if inside and via['clase'] in ('primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'trunk') and t['medio'][m] >= 2.2 and not via['enlace'] else None
        if not sides:
            continue
        n = np.column_stack([np.sin(t['rumbo'][a:b + 1]), np.cos(t['rumbo'][a:b + 1])])
        c = np.column_stack([t['x'][a:b + 1], t['z'][a:b + 1]])
        for s in set(sides):
            w = 1.5 if t['rango'] >= 5 else 1.1
            u, v = c + n * (s * (t['medio'][a:b + 1] - .3))[:, None], c + n * (s * (t['medio'][a:b + 1] + w))[:, None]
            g = shapely.Polygon(np.vstack([u, v[::-1]]))
            bands.append(g if g.is_valid else shapely.make_valid(g))
    if not bands:
        return {}, None
    box = shapely.box(x0, z0, x0 + TILE, z0 + TILE)
    full = asphalt(x0 - 10, z0 - 10, x0 + TILE + 10, z0 + TILE + 10)
    other = asphalt(x0 - 10, z0 - 10, x0 + TILE + 10, z0 + TILE + 10, (1,))
    g = shapely.unary_union(bands, grid_size=.001).difference(full).difference(other).buffer(.15, 1).buffer(-.3, 1).buffer(.15, 1)
    # Lo que pisa una casa, fuera.
    e = window('E', x0 - 8, z0 - 8, TILE + 16, 1) > 0
    from rasterio.features import shapes
    near = [shapely.geometry.shape(s) for s, v in shapes(e.astype('u1'), mask=e, transform=Affine(1, 0, x0 - 8.5, 0, 1, z0 - 8.5))]
    near = [s for s in near if s.intersects(g)]
    if near:
        g = g.difference(shapely.unary_union(near).simplify(.8))
    g = shapely.intersection(polygons(g), box, grid_size=.001)
    P, Q, side, n = [], [], [], 0
    for q in shapely.get_parts(g):
        if q.geom_type != 'Polygon' or q.area < 1.5:
            continue
        q = shapely.segmentize(q.simplify(.04), 4)
        f = shapely.get_coordinates(shapely.constrained_delaunay_triangles(q)).reshape(-1, 4, 2)[:, :3]
        if len(f):
            P.append(f.reshape(-1, 2)); Q.append(np.arange(len(f) * 3).reshape(-1, 3) + n); n += len(f) * 3
        side += [np.asarray(r.coords) for r in (q.exterior, *q.interiors)]
    if not P:
        return {}, None
    p = np.round(np.vstack(P), 3)
    u, inv = np.unique(p, axis=0, return_inverse=True)
    tri = inv.ravel()[np.vstack(Q)]
    a, b, c = u[tri[:, 0]], u[tri[:, 1]], u[tri[:, 2]]
    area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
    tri[area > 0] = tri[area > 0][:, [0, 2, 1]]
    h = R.height(u[:, 0], u[:, 1])[0] + .13
    pos = [np.column_stack([u[:, 0], h, u[:, 1]])]
    T_ = [tri]
    n = len(u)
    for c in side:
        y = R.height(c[:, 0], c[:, 1])[0] + .13
        v = np.stack([np.column_stack([c[:, 0], y, c[:, 1]]), np.column_stack([c[:, 0], y - .45, c[:, 1]])], 1).reshape(-1, 3)
        f = n + 2 * np.arange(len(c) - 1)
        T_.append(np.column_stack([f, f + 2, f + 1, f + 1, f + 2, f + 3]).reshape(-1, 3))
        pos.append(v); n += len(v)
    return {'acera/pos': mm(np.vstack(pos) - [x0, 0, z0]), 'acera/tri': np.vstack(T_).astype('<i4'), 'acera/corte': np.array([len(tri)], '<i4')}, g


_paint = None


def paint_sources():
    """Lo que se pinta en el suelo: agua, caminos de tierra y superficies pavimentadas."""
    global _paint
    if _paint is None:
        path = WORK / 'pintura.pkl'
        if not path.exists():
            _, ways = load_osm()
            d = {'FR': {}, 'ES': {}}
            water, dirt, paved = [], [], []
            for pts, t in ways.values():
                ring = pts[0][0] == pts[-1][0] and len(pts) > 3
                c = [p[1:] for p in pts]
                if ring and (t.get('natural') == 'water' or t.get('landuse') == 'reservoir' or t.get('leisure') == 'swimming_pool'):
                    water.append((shapely.Polygon(c), 0))
                elif t.get('waterway') in ('river', 'stream', 'canal') and t.get('tunnel', 'no') == 'no' and len(c) > 1:
                    water.append((shapely.LineString(c), {'river': 3.5, 'canal': 2, 'stream': .8}[t['waterway']]))
                elif t.get('highway') in ('track', 'path', 'footway', 'bridleway', 'cycleway', 'steps') and len(c) > 1 and t.get('tunnel', 'no') == 'no':
                    hard = t.get('surface') in ('asphalt', 'concrete', 'paved', 'paving_stones', 'sett')
                    (paved if hard else dirt).append((shapely.LineString(c), {'track': 1.4, 'cycleway': 1.3, 'footway': .8, 'steps': .8}.get(t['highway'], .45)))
                elif ring and (t.get('amenity') in ('parking', 'fuel', 'marketplace', 'bus_station') or t.get('place') == 'square' or t.get('highway') in ('pedestrian', 'service', 'footway') and t.get('area') == 'yes' or 'area:highway' in t):
                    (dirt if t.get('surface') in ('gravel', 'dirt', 'ground', 'unpaved', 'compacted', 'fine_gravel', 'grass') else paved).append((shapely.Polygon(c), 0))
                elif ring and (t.get('landuse') in ('quarry',) or t.get('natural') in ('scree', 'bare_rock', 'sand', 'shingle')):
                    dirt.append((shapely.Polygon(c), 0))
            for p in (WORK / 'bdtopo' / 'surface_hydrographique').glob('*.json'):
                water += [(shapely.force_2d(shapely.geometry.shape(f['geometry'])), 0) for f in json.loads(p.read_text())['features'] if f['geometry']]
            res = []
            for lst in (water, dirt, paved):
                g = project(np.array([q for q, _ in lst], dtype=object))
                w = np.array([v for _, v in lst])
                g = np.where(w > 0, shapely.buffer(g, np.maximum(w, .01), cap_style='flat'), g)
                g = g[shapely.is_valid(g)]
                res.append(g)
            path.write_bytes(pickle.dumps(res))
        res = pickle.loads(path.read_bytes())
        _paint = [(g, shapely.STRtree(g)) for g in res]
    return _paint


def picture(x0, z0, wood, size, town):
    """Foto del suelo sin las copas (las pone el juego en 3D) y máscara: rojo agua, verde tierra o grava, azul pavimento."""
    pad = 32
    im = window('O', x0 - pad, z0 - pad, TILE + 2 * pad, 2).astype('f4')
    n = im.shape[0]
    up = lambda a: np.kron(a, np.ones((2, 2), a.dtype))
    tr = Affine(1, 0, x0 - pad, 0, 1, z0 - pad)
    m = []
    for g, tree in paint_sources():
        q = tree.query(shapely.box(x0 - pad, z0 - pad, x0 + TILE + pad, z0 + TILE + pad))
        m.append(rasterize(g[q], (n, n), transform=Affine(.5, 0, x0 - pad, 0, .5, z0 - pad)).reshape(n // 2, 2, n // 2, 2).mean((1, 3)) if len(q) else np.zeros((n // 2, n // 2)))
    water, dirt, paved = m
    # Las sombras de la foto son azuladas: en el juego la sombra la pone el sol.
    lum = im.mean(-1)
    blue = np.clip((im[:, :, 2] - .5 * (im[:, :, 0] + im[:, :, 1])) / (lum + 8) * 5, 0, 1) * (1 - smooth_step(70, 130, lum)) * (1 - up(water)) * .85
    im = im * (1 - blue[..., None]) + blue[..., None] * lum[..., None] * np.array([1.08, 1.1, .74], 'f4')
    lum = im.mean(-1)
    tree = up(binary_dilation(wood, iterations=2)) & (up(water) < .3)
    dark = tree | ((gaussian_filter(lum, 1) < 46) & (up(water) < .3))
    # El asfalto y los coches de la foto manchan el arcén: fuera de los pueblos se rellena con lo que hay al lado.
    box = (x0 - pad, z0 - pad, x0 + TILE + pad, z0 + TILE + pad)
    wide = [g for g in (asphalt(*box), asphalt(*box, (1,))) if not g.is_empty]
    verge = rasterize([shapely.buffer(g, 2.2) for g in wide], (n, n), transform=Affine(.5, 0, x0 - pad, 0, .5, z0 - pad)).astype(bool) if wide else np.zeros((n, n), bool)
    verge &= up(np.broadcast_to(np.asarray(town) < .5, (n // 2, n // 2)))
    # Y las cunetas de hormigón y la grava clara, hasta 11 m: estiradas en el talud parecen niebla.
    side = rasterize([shapely.buffer(g, 11) for g in wide], (n, n), transform=Affine(.5, 0, x0 - pad, 0, .5, z0 - pad)).astype(bool) if wide else np.zeros((n, n), bool)
    pale = (lum > 105) & (im.max(-1) - im.min(-1) < 42) & (up(np.maximum(dirt, paved)) < .3)
    verge |= side & binary_dilation(pale, iterations=2) & up(np.broadcast_to(np.asarray(town) < .5, (n // 2, n // 2))) & (up(water) < .3)
    # En una cuesta de más de 20° junto a la carretera no hay acera ni grava: lo claro es un muro o la cuneta.
    t = window('T', x0 - pad, z0 - pad, TILE + 2 * pad, 1)
    gz, gx = np.gradient(gaussian_filter(np.asarray(t, 'f4'), 1))
    bank = up(np.hypot(gx, gz) > .36)
    road = rasterize([shapely.buffer(g, 25) for g in wide], (n, n), transform=Affine(.5, 0, x0 - pad, 0, .5, z0 - pad)).astype(bool) if wide else np.zeros((n, n), bool)
    bank &= road & (up(water) < .3)
    verge |= bank & binary_dilation(pale, iterations=2)
    paved = paved * (1 - bank[::2, ::2])
    dirt = dirt * (1 - bank[::2, ::2])
    dark |= verge
    good = (~dark & (lum > 0)).astype('f4')
    fill, got = np.zeros_like(im), np.zeros((n, n), 'f4')
    small = lambda a: a.reshape(n // 4, 4, n // 4, 4).mean((1, 3))
    g4 = small(good)
    for sg in (2, 6, 18, 50):
        w = gaussian_filter(g4, sg)
        need = got < .5
        if not need.any():
            break
        w1 = np.kron(w, np.ones((4, 4), 'f4'))
        for c in range(3):
            v = np.kron(gaussian_filter(small(im[:, :, c] * good), sg) / np.maximum(w, 1e-5), np.ones((4, 4), 'f4'))
            fill[:, :, c] = np.where(need, v, fill[:, :, c])
        got = np.maximum(got, (w1 > .05).astype('f4'))
    floor = np.array([66, 68, 40], 'f4')
    fill = np.where(got[..., None] > 0, fill, floor)
    fill = np.stack([gaussian_filter(fill[:, :, c], 2) for c in range(3)], -1)
    soft = gaussian_filter(dark.astype('f4'), 1.5)[..., None]
    under = gaussian_filter(up(wood).astype('f4'), 4)[..., None]
    out = im * (1 - soft) + (fill * (1 - .72 * under) + floor * .72 * under) * soft
    small2 = im.reshape(n // 2, 2, n // 2, 2, 3).mean((1, 3)) / 255
    l, sat = small2.mean(-1), small2.max(-1) - small2.min(-1)
    bare = smooth_step(.36, .5, l) * (1 - smooth_step(.1, .18, sat)) * ~wood
    bare = bare * (1 - .8 * verge[::2, ::2]) * (1 - .8 * bank[::2, ::2])
    g = np.maximum(gaussian_filter(bare, .8), dirt) * (1 - water)
    # En el casco urbano lo claro es calle o patio pavimentado, no grava.
    paved = np.maximum(paved, bare * town * (1 - water))
    mask = np.clip(np.stack([gaussian_filter(water, .6), g * (1 - paved), paved], -1), 0, 1) * 255

    def webp(a, side, quality):
        b = io.BytesIO()
        Image.fromarray(np.clip(a, 0, 255).astype('u1')).resize((side, side), Image.LANCZOS).save(b, 'WEBP', quality=quality, method=5)
        return np.frombuffer(b.getvalue(), 'u1')
    c = np.s_[2 * pad:-2 * pad, 2 * pad:-2 * pad]
    c1 = np.s_[pad:-pad, pad:-pad]
    # Firme fuera de la calzada, cada 4 m: 0 hierba, 1 tierra o grava, 2 pavimento, 3 agua.
    q = mask[c1].reshape(TILE // 4, 4, TILE // 4, 4, 3).mean((1, 3)) / 255
    floor4 = np.select([q[..., 0] > .5, q[..., 2] > .4, q[..., 1] > .4], [3, 2, 1], 0).astype('u1')
    return {'foto': webp(out[c], size, 74), 'mascara': webp(mask[c1], 256, 60), 'piso': floor4}


def forest(x0, z0, road):
    """Árboles: uno por copa medida en Francia; en Aran, por tipo de bosque y tono de la foto."""
    pad = 16
    N = TILE + 2 * pad
    rng = np.random.default_rng(abs(int(x0 * 31 + z0)) % 2 ** 32)
    H = window('H', x0 - pad, z0 - pad, N, 1) / 5.0
    C = np.kron(window('C', x0 - pad, z0 - pad, N, .5), np.ones((2, 2), 'u1'))
    E = binary_dilation(window('E', x0 - pad, z0 - pad, N, 1) > 0, iterations=2)
    im = window('O', x0 - pad, z0 - pad, N, 2).astype('f4').reshape(N, 2, N, 2, 3).mean((1, 3))
    Tfr = window('T_fr', x0 - pad, z0 - pad, N, 1) > 1
    soft = np.stack([gaussian_filter(im[:, :, c], 1.2) for c in range(3)], -1)
    lum = soft.mean(-1)
    green = soft[:, :, 1] - np.maximum(soft[:, :, 0], soft[:, :, 2])
    dist = np.full((N, N), 999.0)
    # También los tableros: un árbol bajo el puente asomaría por el asfalto.
    wide = asphalt(x0 - 60, z0 - 60, x0 + TILE + 60, z0 + TILE + 60) | asphalt(x0 - 60, z0 - 60, x0 + TILE + 60, z0 + TILE + 60, (1,))
    if not wide.is_empty:
        from scipy.ndimage import distance_transform_edt
        r = rasterize([wide], (N, N), transform=Affine(1, 0, x0 - pad - .5, 0, 1, z0 - pad - .5), all_touched=True)
        if r.any():
            dist = distance_transform_edt(r == 0)
    conifer = np.isin(C, (cob.CONIF, cob.CONIF_CLARO))
    hh = np.zeros((N, N))
    # Francia: máximos locales de la altura de copas.
    S = gaussian_filter(H, 1.0)
    for lo, hi, size, step in ((1.5, 70, 5, 4.6), (70, 200, 5, 5.5), (200, 1e9, 7, 7)):
        ring = (S > 2.2) & (dist > lo) & (dist <= hi) & Tfr & ~E
        top = (S == maximum_filter(S, size)) & ring
        hh = np.where(top, np.clip(H, 2.5, 38), hh)
        # Las copas de un bosque cerrado se tocan: se rellena lo que queda entre las cimas.
        near = binary_dilation(top, iterations=int(step * .62))
        u = np.arange(0, N - 1, step)
        gx, gz = np.meshgrid(u, u)
        gx = (gx + rng.uniform(0, step * .8, gx.shape)).astype(int).clip(0, N - 1)
        gz = (gz + rng.uniform(0, step * .8, gz.shape)).astype(int).clip(0, N - 1)
        q = ring[gz, gx] & ~near[gz, gx] & (S[gz, gx] > 4)
        hh[gz[q], gx[q]] = np.clip(S[gz[q], gx[q]] + 1, 3, 36)
    # Aran: rejilla con desorden, solo donde la foto es oscura y verde.
    if (~Tfr & (T_es_any(x0, z0))).any():
        dense = np.isin(C, (cob.CONIF, cob.CADUC, cob.RIBERA))
        clear = np.isin(C, (cob.CONIF_CLARO, cob.CADUC_CLARO))
        ok = (dense & (lum < 112)) | (clear & (lum < 78)) | (~dense & ~clear & (lum < 62) & (green > 5))
        ok &= ~Tfr & ~E & (dist > 2.2) & (lum > 3)
        for lo, hi, step in ((0, 70, 4.8), (70, 200, 5.8), (200, 1e9, 7.2)):
            u = np.arange(0, N - 1, step)
            gx, gz = np.meshgrid(u, u)
            gx = (gx + rng.uniform(0, step * .9, gx.shape)).astype(int).clip(0, N - 1)
            gz = (gz + rng.uniform(0, step * .9, gz.shape)).astype(int).clip(0, N - 1)
            q = ok[gz, gx] & (dist[gz, gx] > lo) & (dist[gz, gx] <= hi)
            gx, gz = gx[q], gz[q]
            size = np.where(conifer[gz, gx], rng.normal(17, 3.5, len(gx)), rng.normal(13.5, 3, len(gx)))
            size = np.where(dense[gz, gx], size, size * .6)
            hh[gz, gx] = np.clip(size, 3, 28)
    # Matorral.
    u = np.arange(0, N - 1, 4)
    gx, gz = np.meshgrid(u, u)
    gx = (gx + rng.integers(0, 4, gx.shape)).clip(0, N - 1).ravel(); gz = (gz + rng.integers(0, 4, gz.shape)).clip(0, N - 1).ravel()
    q = (C[gz, gx] == cob.MATORRAL) & (hh[gz, gx] == 0) & (dist[gz, gx] > 2.5) & (dist[gz, gx] < 90) & (lum[gz, gx] < 95) & (rng.random(len(gx)) < .5) & ~E[gz, gx]
    hh[gz[q], gx[q]] = rng.uniform(.8, 2.1, q.sum())
    wood = (S > 2.5) & Tfr & ~E
    if not Tfr.all():
        es = np.zeros((N, N), bool)
        es |= (np.isin(C, (cob.CONIF, cob.CADUC, cob.RIBERA)) & (lum < 112)) | ((lum < 62) & (green > 5)) | (np.isin(C, (cob.CONIF_CLARO, cob.CADUC_CLARO)) & (lum < 78))
        wood |= es & ~Tfr & ~E
    inner = np.zeros((N, N), bool); inner[pad:-pad, pad:-pad] = True
    r, c = np.nonzero((hh > 0) & inner)
    if not len(r):
        return {}, wood
    x, z = x0 - pad + c + rng.uniform(0, .98, len(r)), z0 - pad + r + rng.uniform(0, .98, len(r))
    h = hh[r, c]
    y = suelo(x, z)
    # Especie: la del mapa de cubiertas; en los bosques mezclados decide el tono (las coníferas, más oscuras y azuladas).
    tone = green[r, c] + .25 * lum[r, c]
    kind = np.where(conifer[r, c], 1, 0)
    mixed = ~conifer[r, c] & np.isin(C[r, c], (cob.CADUC, cob.CADUC_CLARO)) & (tone < 13) & (y > 300)
    kind = np.where(mixed, 1, kind)
    kind = np.where(h < 2.3, 2, kind)
    o = order(np.column_stack([x, z]))
    d = dist[r, c]
    tab = np.column_stack([np.round((x - x0) * 50), np.round((z - z0) * 50), np.round(y * 10)]).astype('<i4')
    rgb = soft[r, c]
    return {'arbol/pos': tab[o], 'arbol/alto': np.round(h * 5).clip(1, 255).astype('u1')[o],
            'arbol/tipo': (kind + 4 * (d < 25)).astype('u1')[o], 'arbol/rgb': rgb.clip(0, 255).astype('u1')[o]}, wood


def T_es_any(x0, z0):
    return window('T_es', x0 - 16, z0 - 16, TILE + 32, 1) > 1


_names = None


def axes(x0, z0, names):
    """Ejes para orientarse y recolocarse: muestras cada 4 m de los trozos cuyo centro cae en la pieza."""
    R, P, info = roads(), [], []
    for i in R.near(x0, z0, x0 + TILE, z0 + TILE):
        k, a, b, kind, _, _ = R.parts[i]
        t = R.red['tramos'][k]
        m = (a + b) // 2
        if not (x0 <= t['x'][m] < x0 + TILE and z0 <= t['z'][m] < z0 + TILE):
            continue
        via = R.red['vias'][t['via'][m]]
        g = via['tags']
        one = via['sentido'] * (-1 if t['inverso'][m] else 1)
        q = slice(a, b + 1)
        P.append(np.column_stack([t['x'][q] - x0, t['y'][q], t['z'][q] - z0, t['medio'][q]]))
        info.append([b + 1 - a, t['rango'], 1 if via['pais'] == 'ES' else 0, one, names.get(g.get('ref', ''), -1), names.get(g.get('name', ''), -1), int(g.get('maxspeed', '0')) if g.get('maxspeed', '').isdigit() else 0, kind, k])
    return {'eje/pos': mm(np.vstack(P)), 'eje/datos': np.array(info, '<i4')} if P else {}


def names_table():
    path = WORK / 'nombres.json'
    if not path.exists():
        s = {v['tags'].get(k, '') for v in roads().red['vias'] for k in ('ref', 'name')} - {''}
        path.write_text(json.dumps(sorted(s), ensure_ascii=False))
    return {n: i for i, n in enumerate(json.loads(path.read_text()))}


def closures(x0, z0):
    """Cierres de obra donde la carretera sale del mapa: x, y, z, rumbo, medio ancho."""
    out = []
    for t in roads().red['tramos']:
        for end, i in ((0, 1), (1, -2)):
            if t['corte'][end] and x0 <= t['x'][i] < x0 + TILE and z0 <= t['z'][i] < z0 + TILE:
                out.append([t['x'][i] - x0, t['y'][i], t['z'][i] - z0, t['rumbo'][i], t['medio'][i]])
    return {'cierre': mm(out)} if out else {}


def tile(ij, only=None):
    i, j = ij
    x0, z0 = i * TILE, j * TILE
    global _names
    _names = _names or names_table()
    out, road, pos, tri = ground(x0, z0)
    e = window('E', x0 - 64, z0 - 64, TILE + 128, 1).astype('f4')
    town = gaussian_filter(e.reshape(160, 4, 160, 4).mean((1, 3)), 7) > .07
    out |= ribbons(x0, z0, road) | strips(x0, z0) | axes(x0, z0, _names) | closures(x0, z0)
    out |= sidewalks(x0, z0, road, town)[0]
    trees, wood = forest(x0, z0, road)
    out |= trees
    close = road.area > 300
    out |= picture(x0, z0, np.pad(wood, 16, mode='edge'), 1024 if close else 512, np.kron(town[8:-8, 8:-8], np.ones((4, 4), 'f4')))
    return out


def write(ij):
    t = time.time()
    try:
        blob = pack(tile(ij))
        (WORK / 'base').mkdir(exist_ok=True)
        (WORK / 'base' / f'{ij[0]}_{ij[1]}.bin').write_bytes(blob)
        return ij, len(blob), time.time() - t, ''
    except Exception as e:
        import traceback
        return ij, 0, time.time() - t, traceback.format_exc()


def wanted():
    """Piezas a menos de 320 m de una carretera."""
    got = set()
    for t in roads().red['tramos']:
        for dx in (-320, 0, 320):
            for dz in (-320, 0, 320):
                got |= set(zip(np.floor((t['x'] + dx) / TILE).astype(int).tolist(), np.floor((t['z'] + dz) / TILE).astype(int).tolist()))
    # Primero las rutas principales, para poder probarlas cuanto antes.
    f = ROOT / 'tests' / 'rutas.json'
    first = {}
    for k, v in json.loads(f.read_text()).items() if f.exists() else ():
        for x, z in zip(v[::6], v[2::6]):
            for a in (-320, 320):
                for b in (-320, 320):
                    first.setdefault((int((x + a) // TILE), int((z + b) // TILE)), len(first))
    return sorted(got, key=lambda q: (first.get(q, 1e6), q))


if __name__ == '__main__':
    todo = [tuple(map(int, a.split(','))) for a in sys.argv[1:]] or wanted()
    paint_sources(); names_table()
    t, size, bad = time.time(), 0, 0
    with ProcessPoolExecutor(3) as pool:
        for n, (ij, b, dt, err) in enumerate(pool.map(write, todo, chunksize=4 if len(todo) > 20 else 1)):
            size += b
            if err:
                bad += 1
                print('FALLO', ij, err[-700:], flush=True)
            elif len(todo) < 20 or n % 200 == 0:
                print(ij, b // 1000, 'KB', round(dt, 1), 's', n, flush=True)
    print(len(todo), 'piezas,', bad, 'fallos,', round(size / 1e6), 'MB,', round(time.time() - t), 's')
