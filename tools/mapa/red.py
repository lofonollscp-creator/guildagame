"""Red de carreteras: une las vías de OSM en tramos suaves, los centra con el LiDAR y calcula altura, peralte y ancho. ODbL."""
import collections
import json
import pickle

import numpy as np
import shapely
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import binary_dilation, gaussian_filter1d, maximum_filter1d, median_filter
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import spsolve
from scipy.spatial import cKDTree

from mosaico import X0, Z0, opened
from terreno import T
from zona import *

DRIVE = {'motorway': 9, 'trunk': 8, 'primary': 7, 'secondary': 6, 'tertiary': 5, 'unclassified': 4, 'residential': 3, 'road': 3, 'living_street': 2, 'service': 1, 'track': 0}
# Asfalto y distancia del eje a la línea de borde cuando no hay dato: (ancho, línea).
WIDTH = {'motorway': (10.5, 3.6), 'trunk': (8.5, 3.5), 'primary': (8.0, 3.35), 'secondary': (6.4, 2.95), 'tertiary': (5.6, 0), 'unclassified': (4.4, 0),
         'residential': (5.2, 0), 'road': (4.4, 0), 'living_street': (4.2, 0), 'service': (3.8, 0), 'track': (3.0, 0)}
STEP = 4.0
PASSES = {'D 618a', 'D 618', 'N-141', 'C-142-B', 'D 44', 'D 125'}   # puertos: hasta un 13,5 %
STEADY = {'N 125', 'N-230', 'A 645', 'C-28', 'N-230A'}
ROUND = ('roundabout', 'circular')


def load_osm():
    nodes, ways = {}, {}
    for n in ('cat', 'mp'):
        d = pickle.loads((WORK / f'osm_{n}.pkl').read_bytes())
        nodes.update(d['nodos'])
        ways.update(d['vias'])
    return nodes, ways


def number(v):
    try:
        return float(str(v).replace('m', '').replace(',', '.').split(';')[0])
    except ValueError:
        return None


def drivable(t):
    h = t.get('highway', '').removesuffix('_link')
    if h not in DRIVE or t.get('area') == 'yes':
        return None
    if h == 'track' and t.get('surface') not in ('asphalt', 'concrete', 'paved') and t.get('tracktype') != 'grade1':
        return None
    if h == 'service' and (t.get('service') == 'driveway' and t.get('access') in ('private', 'no', None) or t.get('service') == 'emergency_access'):
        return None
    return h


def bdtopo_width():
    """Ancho medido de calzada en Francia, por el punto medio de cada trozo."""
    pts, val = [], []
    for p in (WORK / 'bdtopo' / 'troncon_de_route').glob('*.json'):
        for f in json.loads(p.read_text())['features']:
            w = f['properties'].get('largeur_de_chaussee')
            if not w or not f['geometry']:
                continue
            g = project(shapely.force_2d(shapely.geometry.shape(f['geometry'])))
            for q in np.arange(5, max(g.length, 6), 15):
                a, b = (shapely.get_coordinates(shapely.line_interpolate_point(g, min(k, g.length)))[0] for k in (q - 3, q + 3))
                pts.append([*(a + b) / 2, *(b - a) / max(np.hypot(*(b - a)), .1)])
                val.append(w)
    return np.array(pts), np.array(val)


def half_width(t, cls, country, measured):
    """Medio asfalto y distancia a la línea de borde."""
    w, line = WIDTH[cls]
    lanes, one = number(t.get('lanes')), t.get('oneway') in ('yes', '1', '-1') or t.get('junction') in ROUND
    link = t.get('highway', '').endswith('_link')
    if t.get('junction') in ROUND:
        n = lanes or 1
        return (3.4 if n < 2 else 4.4) if DRIVE[cls] > 3 else 2.9, 0
    if one and cls != 'motorway':
        n = lanes or (1 if DRIVE[cls] < 7 or link else 2)
        w = {1: 4.6, 2: 7.6, 3: 10.8}.get(int(n), 4.6) if DRIVE[cls] >= 5 else min(w, 4.2)
        line = w / 2 - .45 if DRIVE[cls] >= 6 else 0
    elif lanes and lanes >= 3:
        w = lanes * 3.4 + (1.2 if DRIVE[cls] >= 6 else .3)
        line = lanes * 1.7 if DRIVE[cls] >= 6 else 0
    elif lanes == 1 and DRIVE[cls] <= 5:
        w = min(w, 3.8)
    if DRIVE[cls] >= 7 and not one and t.get('ref', '').startswith('N') and measured and measured < 6:
        measured = 6.6   # BD TOPO pone 5 m en la variante de Saint-Béat: no es una medida
    given = number(t.get('width')) or measured
    if given and 2.4 <= given <= 16 and abs(given - w) < 4:
        extra = .8 if DRIVE[cls] >= 6 and number(t.get('width')) is None else 0
        w = given + extra
        if line:
            line = max(min(w / 2 - .25, line), w / 2 - 1.3)
    w = max(w, 2.9)
    if t.get('lane_markings') == 'no' or w < 5.8 and DRIVE[cls] < 7:
        line = 0
    return w / 2, line


class Edge:
    __slots__ = ('way', 'refs', 'xy')

    def __init__(self, way, refs, xy):
        self.way, self.refs, self.xy = way, refs, xy


def build_edges(nodes, ways):
    fr = shapely.geometry.shape(json.loads((WORK / 'pais.json').read_text())['FR'])
    shapely.prepare(fr)
    zone = AREA_L.buffer(60)
    shapely.prepare(zone)
    info, raw, uses, cuts = [], [], collections.Counter(), set()
    bd_p, bd_w = bdtopo_width()
    bd = cKDTree(bd_p[:, :2])
    for i, (pts, t) in ways.items():
        cls = drivable(t)
        if cls is None or len(pts) < 2:
            continue
        refs = [p[0] for p in pts]
        xy = np.column_stack(ll_to_local(*np.array([p[1:] for p in pts]).T))
        inside = shapely.contains_xy(zone, xy[:, 0], xy[:, 1])
        if not inside.any():
            continue
        # Trozo continuo dentro de la zona; donde se corta, irá un cierre.
        runs, start = [], None
        for k, v in enumerate([*inside, False]):
            if v and start is None:
                start = k
            if not v and start is not None:
                runs.append((start, k))
                start = None
        mid = xy[len(xy) // 2]
        country = 'FR' if shapely.contains_xy(fr, *xy[inside].mean(0)) else 'ES'
        measured = None
        if country == 'FR':
            w = []
            for a, b in zip(xy[:-1], xy[1:]):
                L = np.hypot(*(b - a))
                if L < 1:
                    continue
                d, k = bd.query((a + b) / 2, k=6)
                u = (b - a) / L
                w += [bd_w[q] for dd, q in zip(d, k) if dd < 9 and abs(u @ bd_p[q, 2:]) > .9][:1]
            measured = float(np.median(w)) if w else None
        half, line = half_width(t, cls, country, measured)
        one = {'yes': 1, '1': 1, 'true': 1, '-1': -1}.get(t.get('oneway'), 1 if t.get('junction') in ROUND or cls == 'motorway' else 0)
        n = len(info)
        info.append(dict(id=i, tags=t, clase=cls, pais=country, sentido=one, medio=half, linea=line,
                         puente=t.get('bridge', 'no') not in ('no',) , tunel=t.get('tunnel') in ('yes', 'avalanche_protector') or t.get('covered') == 'yes' and cls != 'service',
                         enlace=t['highway'].endswith('_link'), rotonda=t.get('junction') in ROUND))
        for a, b in runs:
            if b - a < 2:
                continue
            r, c = refs[a:b], xy[a:b]
            keep = np.r_[True, np.hypot(*np.diff(c, axis=0).T) > .05]
            r, c = [q for q, v in zip(r, keep) if v], c[keep]
            if len(r) < 2:
                continue
            if a > 0: cuts.add(r[0])
            if b < len(refs): cuts.add(r[-1])
            raw.append((n, r, c))
            uses.update(set(r))
            uses[r[0]] += 1; uses[r[-1]] += 1
    edges = []
    for n, r, c in raw:
        s = 0
        for k in range(1, len(r)):
            if k == len(r) - 1 or uses[r[k]] > 1:
                edges.append(Edge(n, r[s:k + 1], c[s:k + 1]))
                s = k
    return info, edges, cuts


def chains(info, edges):
    """Une las aristas que siguen de frente en cada nudo."""
    at = collections.defaultdict(list)
    for e, q in enumerate(edges):
        at[q.refs[0]].append((e, 0)); at[q.refs[-1]].append((e, 1))
    mate = {}

    def out(e, end):
        p = edges[e].xy if end == 0 else edges[e].xy[::-1]
        d = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
        q = np.array([np.interp(min(7, d[-1]), d, p[:, k]) for k in (0, 1)]) - p[0]
        return q / max(np.hypot(*q), 1e-6)

    for lst in at.values():
        cand = []
        dirs = [out(*q) for q in lst]
        for a in range(len(lst)):
            for b in range(a):
                A, B = info[edges[lst[a][0]].way], info[edges[lst[b][0]].way]
                straight = -float(dirs[a] @ dirs[b])
                if A['rotonda'] != B['rotonda'] or lst[a][0] == lst[b][0]:
                    continue
                if straight < (-.2 if A['rotonda'] or len(lst) == 2 else .55):
                    continue
                ta, tb = A['tags'], B['tags']
                same = lambda k: ta.get(k) is not None and ta.get(k) == tb.get(k)
                # Una nacional no sigue por una calle: el tramo entero llevaría marcas, biondas y señales de nacional.
                if abs(DRIVE[A['clase']] - DRIVE[B['clase']]) >= 2 and not (len(lst) == 2 and (same('ref') or same('name'))):
                    continue
                v = straight + 1.5 * (A is B) + same('ref') + .5 * same('name') + .5 * (A['clase'] == B['clase']) + .06 * (DRIVE[A['clase']] + DRIVE[B['clase']]) - .7 * (A['enlace'] != B['enlace'])
                cand.append((v, a, b))
        used = set()
        for v, a, b in sorted(cand, reverse=True):
            if a in used or b in used:
                continue
            used |= {a, b}
            mate[lst[a]] = lst[b]; mate[lst[b]] = lst[a]
    done, result = set(), []
    order = [(e, end) for e in range(len(edges)) for end in (0, 1) if (e, end) not in mate] + [(e, 0) for e in range(len(edges))]
    for e, end in order:
        if e in done:
            continue
        seq, first = [], (e, end)
        while True:
            done.add(e)
            seq.append((e, end == 1))
            nxt = mate.get((e, 1 - end))
            if nxt is None or nxt[0] in done:
                closed = nxt is not None and nxt == first and len(at[edges[first[0]].refs[0 if first[1] == 0 else -1]]) > 1
                break
            e, end = nxt
        refs, xy, way = [], [], []
        for k, rev in seq:
            r, c = (edges[k].refs[::-1], edges[k].xy[::-1]) if rev else (edges[k].refs, edges[k].xy)
            j = 1 if refs else 0
            refs += r[j:]; xy += list(c[j:]); way += [(edges[k].way, rev)] * (len(r) - 1)
        result.append((refs, np.array(xy), way, refs[0] == refs[-1]))
    return result


def recentre(p, nrm, half, fixed):
    """Desplaza el eje hacia la franja lisa que se ve en el relieve (programación dinámica)."""
    off = np.arange(-4, 4.01, .5)
    span = np.arange(-8, 8.01, .5)
    h = T(p[:, :1] + nrm[:, :1] * span, p[:, 1:] + nrm[:, 1:] * span)
    h = gaussian_filter1d(h, 1.2, axis=0, mode='nearest')
    cost = np.zeros((len(p), len(off)))
    w = np.clip(np.round(half * .85 / .5).astype(int), 2, 7)
    for k, o in enumerate(off):
        c = int(round((o + 8) / .5))
        for ww in np.unique(w):
            q = w == ww
            v = h[q][:, c - ww:c + ww + 1]
            x = span[c - ww:c + ww + 1] - o
            sl = (v * x).sum(1) / (x ** 2).sum()
            res = v - v.mean(1, keepdims=True) - sl[:, None] * x
            cost[q, k] = np.sqrt((res ** 2).mean(1)) + np.maximum(np.abs(sl) - .07, 0) * 1.2
    cost = np.minimum(cost, 1.0)
    cost[fixed] = 0
    cost += .012 * off ** 2
    best, back = cost[0].copy(), np.zeros((len(p), len(off)), int)
    pen = .3 * np.abs(off[:, None] - off[None]) + 9 * (np.abs(off[:, None] - off[None]) > 1.01)
    for i in range(1, len(p)):
        t = best[None] + pen
        back[i] = t.argmin(1)
        best = t.min(1) + cost[i]
    k = int(best.argmin())
    path = np.zeros(len(p), int)
    for i in range(len(p) - 1, -1, -1):
        path[i] = k
        k = back[i, k]
    return gaussian_filter1d(off[path], 7, mode='nearest')


def smooth(a, sigma, closed):
    if closed:
        return gaussian_filter1d(a, sigma, axis=0, mode='wrap')
    # Reflejo impar: los extremos no se mueven.
    n = min(len(a) - 1, int(4 * sigma) + 1)
    if n < 1:
        return a
    ext = np.concatenate([2 * a[:1] - a[n:0:-1], a, 2 * a[-1:] - a[-2:-n - 2:-1]])
    return gaussian_filter1d(ext, sigma, axis=0, mode='nearest')[n:-n]


def bends(p):
    """Radio de cada punto de una línea de paso 1 m y cuánto gira en los 20 m que lo rodean."""
    n = np.arange(len(p))
    a, b = p[np.maximum(n - 3, 0)], p[np.minimum(n + 3, len(p) - 1)]
    u, v = p - a, b - p
    turn = np.abs(np.arctan2(u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0], (u * v).sum(1)))
    turn[:3] = turn[-3:] = 0
    radius = np.maximum(np.hypot(*(b - a).T) / 2, .1) / np.maximum(turn, 1e-3)
    head = np.unwrap(np.arctan2(*np.gradient(p, axis=0).T[::-1]))
    return radius, np.abs(head[np.minimum(n + 10, len(p) - 1)] - head[np.maximum(n - 10, 0)])


def open_bends(p, closed):
    """Abre las curvas que ningún coche puede tomar: las horquillas a 7 m de radio; las esquinas, a 4."""
    if len(p) < 12 or closed:
        return p
    # Horquillas: los puntos demasiado cerca del centro de giro se apartan hasta el radio, como el bulbo de las de verdad.
    for _ in range(2):
        radius, turn = bends(p)
        todo = np.flatnonzero((turn > 1.9) & (radius < 6.5))
        for run in np.split(todo, np.flatnonzero(np.diff(todo) > 12) + 1) if len(todo) else []:
            i = int(round(run.mean()))
            if i < 12 or i > len(p) - 13:
                continue
            inward = (p[i - 10] + p[i + 10]) / 2 - p[i]
            c = p[i] + inward / max(np.hypot(*inward), .1) * 7
            j = np.arange(max(1, i - 26), min(len(p) - 1, i + 27))
            v = p[j] - c
            d = np.maximum(np.hypot(*v.T), .3)
            q = p.copy()
            q[j] = c + v * np.maximum(1, 7 / d)[:, None]
            soft = gaussian_filter1d(q, 2.2, axis=0, mode='nearest')
            w = np.zeros(len(p)); w[j] = 1
            w = np.minimum(gaussian_filter1d(w, 3, mode='nearest'), np.minimum(np.arange(len(p)), np.arange(len(p))[::-1]) / 6).clip(0, 1)[:, None]
            p = q * (1 - w) + soft * w
    was = p.copy()
    for _ in range(150):
        radius, turn = bends(p)
        tight = radius < 4.0
        if not tight.any():
            break
        w = gaussian_filter1d(binary_dilation(tight, iterations=4).astype(float), 2, mode='nearest')
        w[0] = w[-1] = 0
        step = np.zeros_like(p)
        step[1:-1] = (p[:-2] + p[2:]) / 2 - p[1:-1]
        p = p + step * .9 * w[:, None]
        off = p - was
        p = was + off * np.minimum(1, 4 / np.maximum(np.hypot(*off.T), 1e-6))[:, None]
    return p


def main():
    restore()
    nodes, ways = load_osm()
    info, edges, cuts = build_edges(nodes, ways)
    ch = chains(info, edges)
    rank = lambda c: -max(DRIVE[info[w]['clase']] + .5 * (not info[w]['enlace']) + .4 * info[w]['rotonda'] for w, _ in c[2]) * 1e5 - min(len(c[1]), 9e4)
    ch.sort(key=rank)
    strokes, where, moved = [], collections.defaultdict(list), []
    for refs, xy, way, closed in ch:
        d = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
        L = d[-1]
        if L < 3:
            continue
        # Categoría del tramo: la que ocupa más metros.
        share = collections.Counter()
        for (w, _), m in zip(way, np.diff(d)):
            share[DRIVE[info[w]['clase']]] += m
        cls = max(share, key=share.get)
        n1 = max(4, int(round(L)))
        s1 = np.linspace(0, L, n1 + 1)
        fine = np.column_stack([np.interp(s1, d, xy[:, k]) for k in (0, 1)])
        sg = (2.0 if closed else 3.5 if cls >= 5 else 2.5) * n1 / L
        if closed:
            fine = np.vstack([q := smooth(fine[:-1], sg, True), q[:1]])
        else:
            # Donde apenas se aparta de lo dibujado, un suavizado más largo quita el serpenteo.
            wide, fine = smooth(fine, (12 if cls >= 5 else 6) * n1 / L, False), smooth(fine, sg, False)
            far = maximum_filter1d(np.hypot(*(wide - fine).T), 25, mode='nearest')
            k = gaussian_filter1d(1 - smooth_step(.5, 1.1, far), 6, mode='nearest')[:, None]
            fine = fine * (1 - k) + wide * k
        seg = np.clip(np.searchsorted(d, s1, 'right') - 1, 0, len(way) - 1)
        attr = lambda k, kind=float: np.array([info[w][k] for w, _ in way], kind)[seg]
        half, line = attr('medio'), attr('linea')
        half = gaussian_filter1d(median_filter(half, 5, mode='nearest'), 5 * n1 / L, mode='nearest') if L > 20 else half
        bridge, tunnel = attr('puente', bool), attr('tunel', bool)
        # Enganche a tramos ya colocados.
        link = [None, None]
        for end, r in ((0, refs[0]), (1, refs[-1])):
            if not closed and where.get(r):
                link[end] = where[r][0]
        if not closed and L > 40:
            t = np.gradient(fine, axis=0); t /= np.maximum(np.hypot(*t.T), 1e-6)[:, None]
            nrm = np.column_stack([-t[:, 1], t[:, 0]])
            idx = np.arange(0, n1 + 1, 2)
            o = recentre(fine[idx], nrm[idx], half[idx], (bridge | tunnel)[idx])
            o = np.interp(np.arange(n1 + 1), idx, o)
            edge = np.minimum(s1 / 15 if link[0] is None else np.clip((s1 - 4) / 20, 0, 1), 1) * np.minimum((L - s1) / 15 if link[1] is None else np.clip((L - s1 - 4) / 20, 0, 1), 1)
            o *= np.clip(edge, 0, 1)
            moved.append(np.abs(o))
            fine = fine + nrm * o[:, None]
        for end in (0, 1):
            if link[end] is not None:
                k, u = link[end]
                q = strokes[k]
                i = min(int(u), len(q['x']) - 2); f = u - i
                target = np.array([q['x'][i] * (1 - f) + q['x'][i + 1] * f, q['z'][i] * (1 - f) + q['z'][i + 1] * f])
                delta = target - fine[0 if end == 0 else -1]
                fine = fine + delta * np.exp(-((s1 if end == 0 else L - s1) / 9) ** 2)[:, None]
        fine = open_bends(fine, closed)
        # Las horquillas llevan sobreancho: las ruedas de atrás cortan la curva.
        radius, turn = bends(fine)
        extra = gaussian_filter1d(np.where(turn > 1.9, np.clip((14 - radius) / 7, 0, 1) * 1.2, 0), 5, mode='nearest')
        half = half + (np.minimum(extra, np.maximum(4 - half, 0)) if not closed else 0)
        # Muestras cada 4 m.
        dd = np.r_[0, np.cumsum(np.hypot(*np.diff(fine, axis=0).T))]
        n = max(2, int(round(dd[-1] / STEP)))
        s = np.linspace(0, dd[-1], n + 1)
        pick = lambda a: np.interp(s, dd, a)
        near = np.clip(np.round(np.interp(s, dd, np.arange(n1 + 1))).astype(int), 0, n1)
        x, z = pick(fine[:, 0]), pick(fine[:, 1])
        k = len(strokes)
        strokes.append(dict(x=x, z=z, medio=pick(half), linea=line[near], puente=bridge[near], tunel=tunnel[near], cerrado=closed,
                            via=np.array([w for w, _ in way])[seg][near], inverso=np.array([r for _, r in way])[seg][near], paso=dd[-1] / n,
                            corte=(refs[0] in cuts and not closed, refs[-1] in cuts and not closed), rango=cls, enganche=link))
        for r, q in zip(refs, d):
            if closed and q == L:
                continue
            where[r].append((k, float(np.interp(np.interp(q, s1, dd), s, np.arange(n + 1)))))
    m = np.concatenate(moved)
    print(len(strokes), 'tramos,', round(sum(t['paso'] * (len(t['x']) - 1) for t in strokes) / 1000), 'km; eje movido: media', round(m.mean(), 2), 'm, 95 %', round(np.percentile(m, 95), 2), 'm')
    heights(strokes, where, info)
    earthworks(strokes)
    pickle.dump(dict(tramos=strokes, vias=info, nodos={r: v for r, v in where.items()}), open(WORK / 'red.pkl', 'wb'))


def earthworks(strokes):
    """Desmontes y terraplenes de las obras, sobre la malla del relieve. Guarda lo que había para poder repetirlo."""
    G, old = opened('T'), []
    for t in strokes:
        on = np.flatnonzero(t['obra'] & ~t['puente'] & ~t['tunel'])
        for run in np.split(on, np.flatnonzero(np.diff(on) > 1) + 1) if len(on) else []:
            if np.abs(T(t['x'][run], t['z'][run]) - t['y'][run]).max() < .5:
                continue
            m = 45 if t['rango'] >= 5 else 20
            i0, i1 = int(t['x'][run].min() - X0 - m), int(t['x'][run].max() - X0 + m)
            j0, j1 = int(t['z'][run].min() - Z0 - m), int(t['z'][run].max() - Z0 + m)
            q = np.s_[j0:j1, i0:i1]
            was = np.array(G[q])
            old.append((j0, j1, i0, i1, was))
            zz, xx = np.mgrid[j0:j1, i0:i1]
            d, k = cKDTree(np.column_stack([t['x'][run], t['z'][run]])).query(np.column_stack([xx.ravel() + X0, zz.ravel() + Z0]))
            e = np.maximum(d.reshape(was.shape) - t['medio'][run][k].reshape(was.shape) - 1.5, 0)
            h = t['y'][run][k].reshape(was.shape) + H0
            new = np.clip(was, h - .67 * e, h + 1.1 * e)
            # A los 45 m (20 en las calles) vuelve al terreno de siempre.
            f = np.clip((m - d.reshape(was.shape)) / 10, 0, 1)
            G[q] = np.where(was > 1, new * f + was * (1 - f), was)
    G.flush()
    pickle.dump(old, open(WORK / 'obras.pkl', 'wb'))
    print('obras:', len(old), 'tramos con desmonte o terraplén')


def restore():
    f = WORK / 'obras.pkl'
    if f.exists():
        G = opened('T')
        for j0, j1, i0, i1, was in reversed(pickle.loads(f.read_bytes())):
            G[j0:j1, i0:i1] = was
        G.flush()
        f.unlink()


def heights(strokes, where, info):
    """Altura de todos los tramos a la vez: sigue al relieve, es suave y coincide en los cruces."""
    start = np.r_[0, np.cumsum([len(t['x']) for t in strokes])]
    N = start[-1]
    works, fixed = json.loads((ROOT / 'data' / 'obras.json').read_text())['perfiles'], []
    y0, free, lam, bank = np.zeros(N), np.zeros(N, bool), np.zeros(N), []
    for a, t in zip(start, strokes):
        n = len(t['x'])
        p = np.column_stack([t['x'], t['z']])
        g = np.gradient(p, axis=0)
        if t['cerrado']:
            g[0] = g[-1] = p[1] - p[-2]
        t['rumbo'] = np.unwrap(np.arctan2(-g[:, 1], g[:, 0]))
        right = np.column_stack([np.sin(t['rumbo']), np.cos(t['rumbo'])])
        off = np.linspace(-.8, .8, 9)[None] * t['medio'][:, None]
        h = T(p[:, :1] + right[:, :1] * off, p[:, 1:] + right[:, 1:] * off)
        c = np.median(h, axis=1)
        h = np.clip(h, c[:, None] - .5, c[:, None] + .5)
        y0[a:a + n] = median_filter(h.mean(1), 3, mode='nearest')
        loose = t['puente'] | t['tunel']
        pad = binary_dilation(loose, iterations=2)
        free[a:a + n] = pad
        lam[a:a + n] = 14 if t['rango'] >= 5 else 4
        b = (h * off).sum(1) / (off ** 2).sum(1)
        b = np.where(pad | (t['cerrado']), 0, np.clip(b, -.08, .08))
        # Carretera nacional con rampas imposibles: el relieve es anterior a ella. Se libera y se hace obra.
        refs = np.array([info[v]['tags'].get('ref', '') in STEADY for v in t['via']])
        pass_ = np.array([info[v]['tags'].get('ref', '') in PASSES for v in t['via']])
        minor = ~(refs | pass_) & (t['rango'] >= 5)   # las demás comarcales, hasta un 16 %
        street = ~(refs | pass_) & (t['rango'] < 5) & (t['rango'] >= 2)   # calles y pistas, hasta un 20 %
        refs |= pass_ | minor | street
        t['obra'] = np.zeros(n, bool)
        if refs.any():
            steep = (np.abs(np.gradient(gaussian_filter1d(y0[a:a + n], 1.5, mode='nearest'), t['paso'])) > np.select([street, minor, pass_], [.2, .16, .135], .085)) & refs & ~pad
            t['obra'] = binary_dilation(steep, iterations=9 if t['rango'] >= 5 else 6) & refs
        for w in works:
            q = np.array(w['puntos'])
            d = np.hypot(t['x'][:, None] - q[:, 0], t['z'][:, None] - q[:, 1])
            if t['rango'] >= 7 and d.min(0).max() < 12:
                at = d.argmin(0)
                o = np.argsort(at)
                r = np.arange(at.min(), at.max() + 1)
                t['obra'][r] = True
                fixed.append((a + r, PchipInterpolator(at[o], q[o, 2])(r)))
        free[a:a + n] |= t['obra']
        t['peralte'] = np.clip(gaussian_filter1d(median_filter(b, 5, mode='nearest'), 2.5, mode='nearest'), -.07, .07)
    R, C, V, B = [], [], [], []
    row = 0

    def add(cols, vals, rhs=None):
        nonlocal row
        m = len(cols[0])
        for c, v in zip(cols, vals):
            R.append(np.arange(row, row + m)); C.append(c); V.append(np.broadcast_to(v, m).astype(float))
        B.append(np.zeros(m) if rhs is None else rhs)
        row += m

    inner = np.ones(N, bool)
    inner[start[:-1]] = False
    inner[start[1:] - 1] = False
    i = np.flatnonzero(inner)
    k = np.sqrt(lam[i])
    add((i - 1, i, i + 1), (k, -2 * k, k))
    ties = []
    for v in where.values():
        if len(v) < 2:
            continue
        (a, u), rest = v[0], v[1:]
        for b, w in rest:
            ties.append((a, u, b, w))
    for t in range(len(strokes)):
        if strokes[t]['cerrado']:
            ties.append((t, 0, t, len(strokes[t]['x']) - 1.0))
    # Dentro de la calzada principal, la calle que llega va a la altura de esa calzada: su cuesta empieza en el borde.
    for k, t in enumerate(strokes):
        n = len(t['x'])
        for end, link in enumerate(t['enganche']):
            if link is None or strokes[link[0]]['rango'] < t['rango'] or n < 5:
                continue
            q, m = strokes[link[0]], int(link[1])
            near = np.arange(max(0, m - 8), min(len(q['x']), m + 10))
            for i in range(1, 7):
                j = i if end == 0 else n - 1 - i
                e = np.hypot(q['x'][near] - t['x'][j], q['z'][near] - t['z'][j])
                c = int(near[e.argmin()])
                if c + 1 >= len(q['x']) or c == 0:
                    break
                d = np.array([q['x'][c + 1] - q['x'][c - 1], q['z'][c + 1] - q['z'][c - 1]])
                f = float(np.clip(((t['x'][j] - q['x'][c - 1]) * d[0] + (t['z'][j] - q['z'][c - 1]) * d[1]) / max(d @ d, 1e-9), 0, 1)) * 2 + c - 1
                off = np.hypot(np.interp(f, np.arange(len(q['x'])), q['x']) - t['x'][j], np.interp(f, np.arange(len(q['z'])), q['z']) - t['z'][j])
                if off > q['medio'][c] + (1.6 if q['rango'] >= 5 else 1) or i > n - 3:
                    break
                ties.append((link[0], f, k, float(j)))
    ties = np.array(ties)
    split = lambda k, u: (start[k.astype(int)] + np.minimum(u.astype(int), np.diff(start)[k.astype(int)] - 2), u)
    ia, ua = split(ties[:, 0], ties[:, 1]); ib, ub = split(ties[:, 2], ties[:, 3])
    fa, fb = ua - (ia - start[ties[:, 0].astype(int)]), ub - (ib - start[ties[:, 2].astype(int)])
    add((ia, ia + 1, ib, ib + 1), (30 * (1 - fa), 30 * fa, -30 * (1 - fb), -30 * fb))
    hard = coo_matrix((np.concatenate(V), (np.concatenate(R), np.concatenate(C))), (row, N)).tocsr()
    base = (hard.T @ hard).tocsc()
    from scipy.sparse import diags
    want = np.where(free, 1e-7, 1.0)
    for at, h in fixed:
        y0[at] = h
        want[at] = 1
    w = want
    for _ in range(4):
        y = spsolve(base + diags(w, format='csc'), w * y0)
        r = y0 - y
        w = np.where(want < 1, want, 1 / (1 + (r / .6) ** 2))
    print('perfil frente al relieve: mediana', round(float(np.median(np.abs(r[~free]))) * 100, 1), 'cm; 95 %', round(float(np.percentile(np.abs(r[~free]), 95)) * 100), 'cm; 99 %', round(float(np.percentile(np.abs(r[~free]), 99)) * 100), 'cm')
    for a, t in zip(start, strokes):
        t['y'] = y[a:a + len(t['x'])]
        t['pendiente'] = np.gradient(t['y'], t['paso'])
        # Un «túnel» sin tierra encima es un paso bajo una casa, una vía u otra carretera: no lleva tubo.
        on = np.flatnonzero(t['tunel'])
        for run in np.split(on, np.flatnonzero(np.diff(on) > 1) + 1) if len(on) else []:
            if (T(t['x'][run], t['z'][run]) - t['y'][run]).max() < 2.5:
                t['tunel'][run] = False
    crossings(strokes, where)
    g = np.concatenate([np.abs(t['pendiente']) for t in strokes if t['rango'] >= 6])
    print('pendiente en principales: 99 %', round(np.percentile(g, 99) * 100, 1), '%, máx.', round(g.max() * 100, 1), '%')



def sink(strokes, k, u, depth):
    """Hunde un paso inferior para que quepa un coche, con rampas del 7 % de más, y con él las calles que salen de ahí."""
    def lower(t, v, by):
        d = np.abs(np.arange(len(t['x'])) - v) * t['paso']
        f = by * (1 - smooth_step(0, 1, np.maximum(d - 7, 0) / (by / .05)))
        return f

    t = strokes[k]
    f = lower(t, u, depth)
    ends = np.minimum(np.arange(len(f)), np.arange(len(f))[::-1]) * t['paso']
    f = f * np.minimum(1, ends / 14)
    t['y'] = t['y'] - f
    t['obra'] |= f > .05
    for o in strokes:
        for end, link in enumerate(o['enganche']):
            if link and link[0] == k and o is not t:
                by = float(np.interp(link[1], np.arange(len(f)), f))
                if by > .03:
                    g = lower(o, 0 if end == 0 else len(o['x']) - 1, by) * np.minimum(1, np.arange(len(o['x']))[::1 if end else -1] / 3)
                    o['y'] = o['y'] - g
                    o['obra'] |= g > .05
                    o['pendiente'] = np.gradient(o['y'], o['paso'])
    t['pendiente'] = np.gradient(t['y'], t['paso'])


def crossings(strokes, where):
    """Cruces a distinto nivel: la de arriba pasa en puente, diga lo que diga el mapa."""
    lines = [shapely.LineString(np.column_stack([t['x'], t['z']])) for t in strokes]
    tree = shapely.STRtree(lines)
    joined = {}
    for v in where.values():
        for a, u in v:
            for b, w in v:
                if a != b:
                    joined.setdefault((a, b), []).append(u * strokes[a]['paso'])
    for a, t in enumerate(strokes):
        for b, link in ((q[0], 0 if e == 0 else len(t['x']) - 1) for e, q in enumerate(t['enganche']) if q):
            joined.setdefault((a, b), []).append(link * t['paso'])
            joined.setdefault((b, a), []).append(t['enganche'][0 if link == 0 else 1][1] * strokes[b]['paso'])
    made = low = 0
    A, B = tree.query(lines, predicate='intersects')
    for a, b in zip(A, B):
        if a >= b:
            continue
        for p in shapely.get_parts(lines[a].intersection(lines[b])):
            p = shapely.Point(shapely.get_coordinates(p)[0])
            ua, ub = (lines[k].project(p) / lines[k].length * (len(strokes[k]['x']) - 1) for k in (a, b))
            if any(abs(ua * strokes[a]['paso'] - q) < 14 for q in joined.get((a, b), [])):
                continue
            ya, yb = (np.interp(u, np.arange(len(strokes[k]['y'])), strokes[k]['y']) for k, u in ((a, ua), (b, ub)))
            if abs(ya - yb) < 1:
                continue
            up, uu, dn, ud = (a, ua, b, ub) if ya > yb else (b, ub, a, ua)
            t, l = strokes[up], strokes[dn]
            if l['tunel'][int(ud)]:
                pass
            else:
                dt, dl = (strokes[k]['rumbo'][int(u)] for k, u in ((up, uu), (dn, ud)))
                reach = (l['medio'][int(ud)] + 1.5) / max(.35, abs(np.sin(dt - dl))) + t['medio'][int(uu)] * .3
                t['puente'][max(0, int(np.floor(uu - reach / t['paso']))):int(np.ceil(uu + reach / t['paso'])) + 1] = True
                made += 1   # también alarga el que ya estaba, si su estribo pisaba la de abajo
            low += abs(ya - yb) < 3.5
            if abs(ya - yb) < 4.3 and strokes[dn]['rango'] < 5:
                sink(strokes, dn, ud, 4.3 - abs(ya - yb))
    print('cruces a distinto nivel: puentes añadidos', made, '; con menos de 3,5 m de altura', low)


if __name__ == '__main__':
    main()
