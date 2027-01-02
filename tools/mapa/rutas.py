"""Recorridos de prueba por la red, para `tests/mapa.test.ts`: puntos del eje cada 4 m con ancho y altura."""
import heapq
import json
import sys

import numpy as np

from red import DRIVE
from suelo import roads
from zona import *

ROUTES = {
    'n125': [(.6045, 43.0745), (.7365, 42.848)], 'n230': [(.7365, 42.848), (.7965, 42.7025)], 'c28': [(.7965, 42.7025), (.9335, 42.6995)],
    'luchon': [(.648, 42.92), (.5935, 42.790)], 'n141': [(.6925, 42.7853), (.5935, 42.790)],
}


def graph():
    red = roads().red
    T = red['tramos']
    stops = [{0.0, len(t['x']) - 1.0} for t in T]
    join = {}
    for n, v in red['nodos'].items():
        for k, u in v:
            stops[k].add(float(u))
            join.setdefault((k, round(float(u), 3)), set()).add(('n', n))
    G = {}
    def add(a, b, w, e):
        G.setdefault(a, []).append((b, w, e))
    for k, t in enumerate(T):
        st = sorted(stops[k])
        for a, b in zip(st, st[1:]):
            m = int((a + b) / 2)
            via = red['vias'][t['via'][m]]
            one = via['sentido'] * (-1 if t['inverso'][m] else 1)
            # Entre dos nudos más juntos que las muestras no se sabe de qué lado cae el cambio de sentido.
            if np.ceil(a) > np.floor(b) or b - a < 1 and t['via'][int(a)] != t['via'][min(int(b) + 1, len(t['via']) - 1)]:
                one = 0
            w = (b - a) * t['paso'] * (1 + (9 - min(DRIVE[via['clase']], 9)) * .25)
            if one >= 0: add((k, round(a, 3)), (k, round(b, 3)), w, (k, a, b))
            if one <= 0: add((k, round(b, 3)), (k, round(a, 3)), w, (k, b, a))
    for a, ns in join.items():
        for n in ns:
            add(a, n, 0, None); add(n, a, 0, None)
    for k, t in enumerate(T):
        if t['cerrado']:
            a, b = (k, 0.0), (k, round(len(t['x']) - 1.0, 3))
            add(a, b, 0, None); add(b, a, 0, None)
        for end, link in enumerate(t['enganche']):
            if link is None:
                continue
            a = (k, round(0.0 if end == 0 else len(t['x']) - 1.0, 3))
            b, u = link
            near = min(stops[b], key=lambda s: abs(s - u))
            add(a, (b, round(near, 3)), abs(near - u) * 4, None); add((b, round(near, 3)), a, abs(near - u) * 4, None)
    return red, G


def nearest(red, G, x, z, rank=5):
    best = None
    for (k, *u) in [q for q in G if q[0] != 'n']:
        t = red['tramos'][k]
        if t['rango'] < rank:
            continue
        i = int(min(u[0], len(t['x']) - 1))
        d = np.hypot(t['x'][i] - x, t['z'][i] - z)
        if best is None or d < best[0]:
            best = (d, (k, u[0]))
    return best[1]


def at(red, v):
    t = red['tramos'][v[0]]
    i = int(min(v[1], len(t['x']) - 1))
    return np.array([t['x'][i], t['z'][i]])


def heading(red, e, end):
    """Rumbo al entrar (0) o salir (-1) de una arista recorrida."""
    k, u, v = e
    t = red['tramos'][k]
    n = len(t['x']) - 1
    d = np.sign(v - u) * min(2.0, abs(v - u))
    p, q = (u, u + d) if end == 0 else (v - d, v)
    f = lambda s: np.array([np.interp(s, np.arange(n + 1), t[c]) for c in ('x', 'z')])
    w = f(q) - f(p)
    return w / max(np.hypot(*w), 1e-9)


def path(red, G, a, goal):
    """Camino más corto sin giros cerrados: el estado lleva la arista por la que se llega."""
    a = (a, None)
    D, prev, q, n = {a: 0}, {}, [(0, 0, a)], 1
    while q:
        d, _, v = heapq.heappop(q)
        if d > D[v]:
            continue
        for w, c, e in G.get(v[0], []):
            if e and v[1] and v[1][0] == e[0] and (v[1][2] - v[1][1]) * (e[2] - e[1]) < 0:
                continue
            if e and v[1] and v[1][0] != e[0]:
                turn = float(heading(red, v[1], -1) @ heading(red, e, 0))
                if turn < -.35:
                    continue
                c += 0 if turn > .7 else 25
            w = (w, e or v[1])
            if d + c < D.get(w, 1e18):
                D[w] = d + c; prev[w] = (v, e); heapq.heappush(q, (d + c, n, w)); n += 1
    # De lo que está cerca del destino, lo que menos cuesta: si no, da la vuelta a la manzana para acercarse unos metros.
    far = {v: np.hypot(*(at(red, v[0]) - goal)) for v in D if v[0][0] != 'n' and red['tramos'][v[0][0]]['rango'] >= 5}
    limit = min(far.values()) + 150
    b = min((v for v in far if far[v] < limit), key=lambda v: D[v] + 3 * far[v])
    print('   llega a', round(float(far[b]), 1), 'm del destino')
    out = []
    while b != a:
        b, e = prev[b]
        if e: out.append(e)
    return out[::-1]


def rounded(p, reach=7):
    """Redondea los quiebros de los cruces como los traza un coche."""
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(p[:, [0, 2]], axis=0).T))]
    f = lambda u: np.array([np.interp(u, s, p[:, k]) for k in range(p.shape[1])])
    out, k = [p[0]], 1
    while k < len(p) - 1:
        u, v = f(s[k]) - f(s[k] - 3), f(s[k] + 3) - f(s[k])
        c = (u[0] * v[0] + u[2] * v[2]) / max(np.hypot(u[0], u[2]) * np.hypot(v[0], v[2]), 1e-9)
        if c < .8 and s[k] > reach and s[-1] - s[k] > reach:
            a, b = f(s[k] - reach), f(s[k] + reach)
            while len(out) > 1 and np.hypot(out[-1][0] - p[k][0], out[-1][2] - p[k][2]) < reach:
                out.pop()
            for t in (0, .25, .5, .75, 1):
                out.append(np.r_[((1 - t) ** 2 * a + 2 * t * (1 - t) * p[k] + t * t * b)[:4], p[k][4:]])
            end = s[k] + reach
            while k < len(p) - 1 and s[k] <= end:
                k += 1
            continue
        out.append(p[k]); k += 1
    return np.array(out + [p[-1]])


if __name__ == '__main__':
    red, G = graph()
    out = {}
    for name, (p, q) in ROUTES.items():
        for way, (a, b) in (('', (p, q)), ('_vuelta', (q, p))):
            A, B = nearest(red, G, *ll_to_local(*a)), np.array(ll_to_local(*b))
            pts = []
            for k, u, v in path(red, G, A, B):
                t = red['tramos'][k]
                n = max(2, int(abs(v - u) * t['paso'] / 4) + 1)
                s = np.linspace(u, v, n)
                f = lambda a: np.interp(s, np.arange(len(a)), a)
                one = [red['vias'][t['via'][int(round(i))]]['sentido'] != 0 for i in s]
                new = np.column_stack([f(t['x']), f(t['y']), f(t['z']), f(t['medio']), one, np.full(n, t['cerrado'])])
                pts += new[1 if pts and np.hypot(*(new[0] - pts[-1])[[0, 2]]) < .5 else 0:].tolist()
            a = rounded(np.array(pts))
            L = np.hypot(*np.diff(a[:, [0, 2]], axis=0).T)
            print(name + way, round(L.sum() / 1000, 1), 'km; salto máx. entre puntos', L.max().round(1))
            out[name + way] = [round(float(v), 2) for v in a.ravel()]
    (ROOT / 'tests' / 'rutas.json').write_text(json.dumps(out, separators=(',', ':')))
