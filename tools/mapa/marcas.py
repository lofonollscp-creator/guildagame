"""Marcas viales: líneas, detenciones y pasos de peatones como cintas `(puntos, ancho, trazo, hueco, tramo)`. Derivado de OSM: ODbL."""
import pickle

import numpy as np
import shapely

from red import load_osm
from suelo import polygons, roads
from zona import *

# Trazo y hueco del eje y del borde en cada país (IISR parte 7: T1 y T2; 8.2-IC: M-1.2 y M-2.6).
CENTRE = {'FR': (3, 10), 'ES': (3.5, 9)}
LANE = {'FR': (3, 10), 'ES': (3.5, 9)}
EDGE = {'FR': (3, 3.5), 'ES': (0, 0)}
WIDE = {'FR': .15, 'ES': .12}


def offset(t, a, b, d):
    """Línea paralela al eje entre dos posiciones de muestra; `d` a la derecha."""
    n = max(2, int((b - a) * t['paso'] / 2) + 1)
    u = np.linspace(a, b, n)
    k = np.arange(len(t['x']))
    f = lambda v: np.interp(u, k, v)
    r = f(t['rumbo'])
    dd = f(d) if np.ndim(d) else d
    return np.column_stack([f(t['x']) + np.sin(r) * dd, f(t['z']) + np.cos(r) * dd])


def strip_polygon(t, a, b, grow=0.0):
    a, b = max(a, 0), min(b, len(t['x']) - 1)
    l, r = offset(t, a, b, -(t['medio'] + grow)), offset(t, a, b, t['medio'] + grow)
    g = shapely.Polygon(np.vstack([l, r[::-1]]))
    return g if g.is_valid else shapely.make_valid(g)


def lines(g):
    return [q for q in shapely.get_parts(g) if q.geom_type == 'LineString' and q.length > .6]


def main():
    red = roads().red
    T, V = red['tramos'], red['vias']
    meet = [[] for _ in T]   # cruces de cada tramo: (posición, otro tramo, su posición)
    for v in red['nodos'].values():
        for a, u in v:
            for b, w in v:
                if b != a:
                    meet[a].append((u, b, w))
    out = []
    add = lambda p, w, on=0, off=0, k=0: out.append((np.round(np.asarray(p), 3), w, on, off, k))
    marked = np.zeros(len(T), bool)
    for k, t in enumerate(T):
        n = len(t['x'])
        via = [V[v] for v in t['via']]
        tag = lambda key: np.array([v['tags'].get(key, '') for v in via], object)
        pais = via[n // 2]['pais']
        one = np.array([v['sentido'] != 0 for v in via])
        lanes = np.array([float(v['tags'].get('lanes', 0)) if v['tags'].get('lanes', '0').replace('.', '').isdigit() else 0 for v in via])
        painted = (tag('lane_markings') != 'no') & (tag('surface') != 'gravel') & (tag('surface') != 'compacted') & (tag('surface') != 'unpaved')
        cls = np.array([{'motorway': 9, 'trunk': 8, 'primary': 7, 'secondary': 6, 'tertiary': 5, 'unclassified': 4}.get(v['clase'], 0) for v in via])
        # Zonas que no se pintan: dentro del asfalto de otra carretera.
        cut_all, cut_big = [], []
        for u, b, w in meet[k]:
            q = strip_polygon(T[b], w - 6, w + 6, .3)
            cut_all.append(q)
            if T[b]['rango'] > t['rango'] or T[b]['cerrado'] or (T[b]['rango'] == t['rango'] and min(u, n - 1 - u) < 1.5):
                cut_big.append(q)
        cut_all, cut_big = (shapely.unary_union(c) if c else shapely.Polygon() for c in (cut_all, cut_big))
        curv = np.abs(np.gradient(t['rumbo'], t['paso']))
        curv = np.convolve(curv, np.ones(9) / 9, 'same') if n > 9 else curv
        solid = (curv > 1 / 140) | (tag('overtaking') == 'no') | (np.abs(np.convolve(np.gradient(t['pendiente']), np.ones(15), 'same')[:n] if n > 15 else np.zeros(n)) > .05)
        from scipy.ndimage import binary_closing, binary_opening
        solid = binary_opening(binary_closing(solid, iterations=6), iterations=3) if n > 20 else solid
        two = ~one & painted & (cls >= 4) & (t['medio'] >= 2.7) & (not t['cerrado'])
        edge = painted & (t['linea'] > 0) & (not t['cerrado'])
        marked[k] = two.any() or edge.any() or t['cerrado']

        def runs(mask, extra=None):
            code = mask.astype(int) * (1 if extra is None else 1 + extra.astype(int))
            a = 0
            while a < n - 1:
                b = a
                while b < n - 1 and code[b + 1] == code[a]:
                    b += 1
                e = min(b + 1, n - 1) if b < n - 1 else b
                if code[a] and e > a:
                    yield a, e, code[a]
                a = b + 1 if b < n - 1 else n

        multi = np.where(two, np.where(lanes >= 4, 4, np.where(lanes == 3, 3, 2)), 0)
        for a, b, _ in runs(two, multi):
            m = multi[a]
            for s0, s1, code in runs_between(solid, a, b):
                pos = [0.0] if m != 3 else [-t['linea'][a] / 3 if t['linea'][a] else -t['medio'][a] / 3]
                for d in pos:
                    for g in lines(shapely.LineString(offset(t, s0, s1, d)).difference(cut_big)):
                        add(g.coords, WIDE[pais], *((0, 0) if code or m >= 3 else CENTRE[pais]), k)
                if m >= 3:
                    half = t['linea'][a] or t['medio'][a] - .3
                    for d in ([half / 3] if m == 3 else [-half / 2, half / 2]):
                        for g in lines(shapely.LineString(offset(t, s0, s1, d)).difference(cut_big)):
                            add(g.coords, .12, *LANE[pais], k)
        wide_one = one & painted & (lanes >= 2) & (cls >= 5) & (not t['cerrado'])
        for a, b, _ in runs(wide_one):
            for g in lines(shapely.LineString(offset(t, a, b, 0)).difference(cut_all)):
                add(g.coords, .12, *LANE[pais], k)
        for a, b, _ in runs(edge):
            for side in (-1, 1):
                line = np.where(t['linea'] > 0, t['linea'], t['medio'] - .3)
                for g in lines(shapely.LineString(offset(t, a, b, side * line)).difference(cut_all)):
                    on = EDGE[pais] if not one[a] and cls[a] < 9 else (0, 0)
                    add(g.coords, .15 if cls[a] < 8 else .2, *on, k)
    # Detenciones: nudos con STOP o ceda de OSM y, si no consta, ceda en lo que entra en una carretera pintada.
    nodes, ways = load_osm()
    done = 0
    signs = {r: ('stop' if t[2].get('highway') == 'stop' or 'R-2' in t[2].get('traffic_sign', '') or 'AB4' in t[2].get('traffic_sign', '') else 'ceda')
             for r, t in nodes.items() if t[2].get('highway') in ('stop', 'give_way') or t[2].get('traffic_sign', '') in ('ES:R-2', 'ES:R2', 'ES:R-1', 'ES:R1', 'FR:AB4', 'FR:AB3a')}
    at = {}
    for r, kind in signs.items():
        for k, u in red['nodos'].get(r, [])[:1]:
            at.setdefault(k, []).append((u, kind))
    for k, t in enumerate(T):
        if t['cerrado']:
            continue
        n = len(t['x'])
        for end, u0 in ((0, 0.0), (1, n - 1.0)):
            link = t['enganche'][end]
            if link is None:
                continue
            b, w = link
            o = T[b]
            if o['rango'] < 4 and not o['cerrado']:
                continue
            via = V[t['via'][0 if end == 0 else -1]]
            out_dir = via['sentido'] * (-1 if t['inverso'][0 if end == 0 else -1] else 1)
            arrives = out_dir == 0 or (out_dir == 1) == (end == 1)
            kind = next((q for u, q in at.get(k, []) if abs(u - u0) * t['paso'] < 30), None)
            if not arrives or kind is None and not ((marked[b] and t['rango'] >= 3 and o['rango'] >= 5) or o['cerrado']):
                continue
            ring = strip_polygon(o, w - 7, w + 7, .5)
            s = np.arange(0, 20, .2)
            p = np.array([offset(t, *(sorted((u0, u0 + (1 if end == 0 else -1) * .01))), 0)[0]])
            us = u0 + (1 if end == 0 else -1) * s / t['paso']
            us = us[(us >= 0) & (us <= n - 1)]
            c = np.column_stack([np.interp(us, np.arange(n), t['x']), np.interp(us, np.arange(n), t['z'])])
            free = ~shapely.contains_xy(ring, c[:, 0], c[:, 1])
            if not free.any():
                continue
            uu = us[free.argmax()]
            i = int(np.clip(round(uu), 0, n - 1))
            r = np.interp(uu, np.arange(n), t['rumbo']) + (0 if end == 1 else np.pi)   # sentido de llegada
            right = np.array([np.sin(r), np.cos(r)])
            h = t['medio'][i] - .25
            c0 = c[free.argmax()]
            a, e = (c0 + right * .1, c0 + right * h) if out_dir == 0 and h > 1.9 else (c0 - right * h, c0 + right * h)
            pais = via['pais']
            kind = kind or 'ceda'
            add([a, e], .5 if kind == 'stop' or pais == 'FR' else .4, *((0, 0) if kind == 'stop' else (.5, .5) if pais == 'FR' else (.8, .4)), k)
            done += 1
    zebra = 0
    for r, (_, _, g) in nodes.items():
        if g.get('highway') != 'crossing' or g.get('crossing') in ('unmarked', 'no') or g.get('crossing:markings') == 'no':
            continue
        for k, u in red['nodos'].get(r, [])[:1]:
            t = T[k]
            i = int(np.clip(round(u), 0, len(t['x']) - 1))
            if t['rango'] < 2 or t['cerrado']:
                continue
            c, rr, h = offset(t, u, u + 1e-6, 0)[0], t['rumbo'][i], t['medio'][i] - .2
            fwd, right = np.array([np.cos(rr), -np.sin(rr)]), np.array([np.sin(rr), np.cos(rr)])
            L = 1.25 if V[t['via'][i]]['pais'] == 'FR' else 2.0
            for d in np.arange(-h + .25, h - .2, 1.0):
                add([c + right * d - fwd * L, c + right * d + fwd * L], .5, 0, 0, k)
            zebra += 1
    pickle.dump(out, open(WORK / 'marcas.pkl', 'wb'))
    print(len(out), 'cintas,', round(sum(np.hypot(*np.diff(m[0], axis=0).T).sum() for m in out) / 1000), 'km,', done, 'detenciones,', zebra, 'pasos de peatones')


def runs_between(mask, a, b):
    i = a
    while i < b:
        j = i
        while j < b - 1 and mask[j + 1] == mask[i]:
            j += 1
        yield i, j + 1, bool(mask[i])
        i = j + 1


if __name__ == '__main__':
    main()
