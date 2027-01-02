"""Señales: lectura de OpenStreetMap y de la red, contornos de poblados, límites de velocidad y búsqueda de sitio para cada poste."""
import collections
import json
import math
import pickle
import re

import numpy as np
import shapely
from scipy import ndimage
from scipy.spatial import cKDTree

from senales_dibujo import codigo, tamano
from zona import *

RURAL = dict(FR=80, ES=90)
POST, J1, J3, BORNE_R, BORNE_Y, BORNE_W, CABINA = range(7)


def number(v):
    m = re.match(r'\s*(-?\d+(?:[.,]\d+)?)', str(v))
    return float(m[1].replace(',', '.')) if m else None


def angle(a):
    return (a + math.pi) % (2 * math.pi) - math.pi


def vec(h):
    return np.array([math.cos(h), -math.sin(h)])


def right(h):
    return np.array([math.sin(h), math.cos(h)])


class Datos:
    """OpenStreetMap de la zona, en metros locales."""

    def __init__(self):
        nodes, ways, self.rel = {}, {}, {}
        for n in ('cat', 'mp'):
            d = pickle.loads((WORK / f'osm_{n}.pkl').read_bytes())
            nodes.update(d['nodos']); ways.update(d['vias']); self.rel.update(d['relaciones'])
        ids = list(nodes)
        x, z = ll_to_local(*np.array([nodes[i][:2] for i in ids]).T)
        ok = shapely.contains_xy(AREA_L.buffer(50), x, z)
        self.nodos = {i: (float(a), float(b), nodes[i][2]) for i, a, b, k in zip(ids, x, z, ok) if k}
        self.lugares_lejos = {i: (float(a), float(b), nodes[i][2]) for i, a, b in zip(ids, x, z) if nodes[i][2].get('place') in ('town', 'village', 'hamlet')}
        want = ('building', 'landuse', 'natural', 'waterway', 'water', 'amenity')
        self.vias = {}
        for i, (p, t) in ways.items():
            if any(k in t for k in want) and len(p) > 1:
                self.vias[i] = (np.column_stack(ll_to_local(*np.array([q[1:3] for q in p]).T)), t)

    def poligonos(self, test):
        out = [shapely.Polygon(c) for c, t in self.vias.values() if len(c) > 3 and np.allclose(c[0], c[-1]) and test(t)]
        out = [g if g.is_valid else g.buffer(0) for g in out]
        for m, t in self.rel.values():
            if t.get('type') == 'multipolygon' and test(t):
                lines = [shapely.LineString(self.vias[r][0]) for k, r, role in m if k == 'w' and role != 'inner' and r in self.vias]
                lines += [shapely.LineString(self.sueltas[r]) for k, r, role in m if k == 'w' and role != 'inner' and r in getattr(self, 'sueltas', {})]
                out += list(shapely.get_parts(shapely.polygonize([shapely.unary_union(lines)]))) if lines else []
        return [g for g in out if not g.is_empty]


class Trazado:
    """La red con consultas por punto y por posición de muestra."""

    def __init__(self, red):
        self.t, self.v, self.n = red['tramos'], red['vias'], red['nodos']
        self.start = np.r_[0, np.cumsum([len(q['x']) for q in self.t])]
        self.P = np.concatenate([np.column_stack([q['x'], q['z']]) for q in self.t])
        self.half = np.concatenate([q['medio'] for q in self.t])
        self.owner = np.repeat(np.arange(len(self.t)), np.diff(self.start))
        last = np.zeros(len(self.P), bool); last[self.start[1:] - 1] = True
        nxt = np.minimum(np.arange(len(self.P)) + 1, len(self.P) - 1)
        self.D = np.where(last[:, None], 0, self.P[nxt] - self.P)
        self.L2 = np.maximum((self.D ** 2).sum(1), 1e-9)
        self.deck = np.concatenate([q['tunel'] for q in self.t])
        self.tree = cKDTree(self.P)
        for q in self.t:
            q['n'] = len(q['x'])
            q['flujo'] = np.array([self.v[w]['sentido'] for w in q['via']]) * np.where(q['inverso'], -1, 1)
            q['rango_m'] = np.array([RANGO[self.v[w]['clase']] for w in q['via']])

    def at(self, k, u):
        q = self.t[k]
        u = min(max(u, 0), q['n'] - 1)
        i = min(int(u), q['n'] - 2); f = u - i
        g = lambda a: float(a[i] * (1 - f) + a[i + 1] * f)
        j = int(round(u))
        return np.array([g(q['x']), g(q['z'])]), g(q['rumbo']), g(q['medio']), g(q['y']), j

    def tags(self, k, u):
        q = self.t[k]
        return self.v[q['via'][min(max(int(round(u)), 0), q['n'] - 1)]]

    def nearest(self, x, z, reach=20, rank=0, heading=None):
        """Muestra más cercana: (tramo, posición, desvío a la derecha del sentido del tramo)."""
        best = None
        for j in self.tree.query_ball_point((x, z), reach):
            k = int(self.owner[j]); q = self.t[k]; i = j - self.start[k]
            if q['rango_m'][i] < rank:
                continue
            c = np.clip(((np.array([x, z]) - self.P[j]) @ self.D[j]) / self.L2[j], 0, 1)
            d = np.array([x, z]) - self.P[j] - c * self.D[j]
            dist = math.hypot(*d) - .3 * q['rango_m'][i]
            if heading is not None and abs(math.cos(q['rumbo'][i] - heading)) < .5:
                dist += 30
            if best is None or dist < best[0]:
                best = dist, k, i + float(c), float(d @ right(q['rumbo'][i]))
        return best and best[1:]

    def clear(self, p):
        """Distancia al asfalto más próximo (negativa dentro)."""
        j = np.array(self.tree.query_ball_point(p, 16), int)
        j = j[~self.deck[j]] if len(j) else j
        if not len(j):
            return 9.0
        d = p - self.P[j]
        c = np.clip((d * self.D[j]).sum(1) / self.L2[j], 0, 1)
        return float((np.hypot(*(d - c[:, None] * self.D[j]).T) - self.half[j]).min())


RANGO = {'motorway': 9, 'trunk': 8, 'primary': 7, 'secondary': 6, 'tertiary': 5, 'unclassified': 4, 'residential': 3, 'road': 3, 'living_street': 2, 'service': 1, 'track': 0}


class Colocador:
    def __init__(self):
        from suelo import suelo
        self.suelo = suelo
        self.osm = Datos()
        self.red = Trazado(pickle.loads((WORK / 'red.pkl').read_bytes()))
        self.out, self.solids, self.grid, self.cuenta = [], [], collections.defaultdict(list), collections.Counter()
        self.fallos = collections.Counter()
        self.obstaculos()
        self.poblados()
        self.velocidades()

    # ---------- entorno ----------
    def obstaculos(self):
        o = self.osm
        b = o.poligonos(lambda t: 'building' in t)
        for p in (WORK / 'bdtopo' / 'batiment').glob('*.json'):
            b += [project(shapely.force_2d(shapely.geometry.shape(f['geometry']))) for f in json.loads(p.read_text())['features'] if f['geometry']]
        self.nhouses = np.array([shapely.centroid(g).coords[0] for g in b])
        self.casas = shapely.STRtree(b)
        w = o.poligonos(lambda t: t.get('natural') == 'water' or t.get('waterway') == 'riverbank')
        for p in (WORK / 'bdtopo' / 'surface_hydrographique').glob('*.json'):
            w += [project(shapely.force_2d(shapely.geometry.shape(f['geometry']))) for f in json.loads(p.read_text())['features'] if f['geometry']]
        self.rios = [(shapely.LineString(c), t) for c, t in o.vias.values() if t.get('waterway') in ('river', 'stream', 'canal') and t.get('tunnel') in (None, 'no')]
        w += [g.buffer(3.5 if t['waterway'] == 'river' else .8) for g, t in self.rios]
        self.agua = shapely.STRtree(w)

    def poblados(self):
        """Contorno de cada población: suelo residencial más casas a menos de 25 m, con el nombre del lugar más próximo."""
        # En cuadrícula de 8 m: unir decenas de miles de contornos sería lentísimo.
        res = self.osm.poligonos(lambda t: t.get('landuse') in ('residential', 'retail'))
        x0, z0, x1, z1 = self.red.P.min(0)[0] - 300, self.red.P.min(0)[1] - 300, self.red.P.max(0)[0] + 300, self.red.P.max(0)[1] + 300
        G = 8.0
        shape = int((z1 - z0) / G) + 1, int((x1 - x0) / G) + 1
        cell = lambda x, z: (np.clip(((np.asarray(z) - z0) / G).astype(int), 0, shape[0] - 1), np.clip(((np.asarray(x) - x0) / G).astype(int), 0, shape[1] - 1))
        seed = np.zeros(shape, 'f4')
        H = self.nhouses[(self.nhouses[:, 0] > x0) & (self.nhouses[:, 0] < x1) & (self.nhouses[:, 1] > z0) & (self.nhouses[:, 1] < z1)]
        seed[cell(H[:, 0], H[:, 1])] = 1
        disk = lambda r: np.hypot(*np.mgrid[-r:r + 1, -r:r + 1]) <= r + .3
        mask = ndimage.distance_transform_edt(seed == 0) * G < 30
        for g in res:
            b = g.bounds
            r0, c0 = cell(b[0], b[1]); r1, c1 = cell(b[2], b[3])
            zz, xx = np.mgrid[int(r0):int(r1) + 1, int(c0):int(c1) + 1]
            mask[int(r0):int(r1) + 1, int(c0):int(c1) + 1] |= shapely.contains_xy(g, x0 + (xx + .5) * G, z0 + (zz + .5) * G)
        mask = ndimage.binary_erosion(mask, disk(1))
        lab, count = ndimage.label(mask)
        area = ndimage.sum_labels(np.ones(shape, 'f4'), lab, np.arange(count + 1)) * G * G
        # Cuatro casas sueltas no son un poblado.
        houses_in = np.bincount(lab[cell(H[:, 0], H[:, 1])], minlength=count + 1)
        good = (area > 9000) & (houses_in >= 8); good[0] = False
        lab = np.where(good[lab], lab, 0)
        dist, near_cell = ndimage.distance_transform_edt(lab == 0, return_indices=True)
        self.lugares = [(x, z, t) for x, z, t in self.osm.nodos.values() if t.get('place') in ('town', 'village', 'hamlet') and t.get('name')]
        fr = shapely.geometry.shape(json.loads((WORK / 'pais.json').read_text())['FR']); shapely.prepare(fr)
        self.fr = fr
        self.pais = lambda p: 'FR' if shapely.contains_xy(fr, *p) else 'ES'
        names = collections.defaultdict(list)
        for x, z, t in self.lugares:
            c = self.pais((x, z))
            r, q = cell(x, z)
            if x0 < x < x1 and z0 < z < z1 and dist[r, q] * G < 140:
                names[int(lab[near_cell[0][r, q], near_cell[1][r, q]])].append((x, z, t, c))
        houses = cKDTree(self.nhouses)
        # Por muestra: poblado al que pertenece (índice de lugar) o −1.
        P = self.red.P
        idx = np.full(len(P), -1)
        self.sitios = []
        zone_of = lab[cell(P[:, 0], P[:, 1])]
        for z, L in names.items():
            m = np.flatnonzero(zone_of == z)
            base = len(self.sitios)
            self.sitios += L
            if not len(m):
                continue
            # El radio propio de cada lugar crece con su categoría: la villa se come los barrios.
            w = np.array([{'town': .45, 'village': .7, 'hamlet': 1}[t['place']] for _, _, t, _ in L])
            d = np.hypot(P[m, None, 0] - np.array([l[0] for l in L]), P[m, None, 1] - np.array([l[1] for l in L])) * w
            idx[m] = base + d.argmin(1)
        self.sitio = idx
        self.urbano = zone_of > 0
        for k, q in enumerate(self.red.t):
            a, b = self.red.start[k], self.red.start[k + 1]
            inside = idx[a:b] >= 0
            inside = runs_fill(inside, int(120 / q['paso']), int(90 / q['paso']))
            # Un cabo corto fuera del contorno (la isla de una glorieta, un cruce) no es salir del pueblo.
            R = runs(inside)
            for n, e in ((0, 1), (-1, 0)):
                if len(R) > 1 and not R[n][2] and (R[n][1] - R[n][0]) * q['paso'] < 160 and not q['corte'][1 - e]:
                    inside[R[n][0]:R[n][1]] = True
            # En los huecos tapados vale el lugar anterior.
            s = idx[a:b].copy()
            for i in range(1, len(s)):
                if inside[i] and s[i] < 0:
                    s[i] = s[i - 1]
            for i in range(len(s) - 2, -1, -1):
                if inside[i] and s[i] < 0:
                    s[i] = s[i + 1]
            s[~inside] = -1
            idx[a:b] = s
            q['sitio'] = s
            q['urbano'] = inside | (self.urbano[a:b] & (houses.query(P[a:b], k=6)[0][:, -1] < 70))

    def velocidades(self):
        """Límite por muestra y sentido: el de OSM o, si no lo dice, el general del país."""
        for q in self.red.t:
            n = q['n']
            q['vel'] = {1: np.zeros(n), -1: np.zeros(n)}; q['dicho'] = {1: np.zeros(n, bool), -1: np.zeros(n, bool)}
            q['zona30'] = np.zeros(n, bool)
            for w in np.unique(q['via']):
                m, v = q['via'] == w, self.red.v[w]
                t, c = v['tags'], v['pais']
                src = t.get('source:maxspeed', '') + t.get('maxspeed:type', '') + t.get('zone:maxspeed', '')
                q['zona30'] |= m & ('zone30' in src or 'zone:30' in src or ':30' in src)
                for d, key in ((1, 'forward'), (-1, 'backward')):
                    s = number(t.get(f'maxspeed:{key}', t.get('maxspeed', '')))
                    if s is None and 'urban' in t.get('maxspeed', '') + src: s = 50
                    dd = np.where(q['inverso'], -d, d)
                    for e in (1, -1):
                        k = m & (dd == e)
                        q['dicho'][e][k] = s is not None
                        q['vel'][e][k] = s if s is not None else np.where(q['urbano'][k], 50, RURAL[c])

    def cruces_de(self, k):
        """Posiciones de muestra de los cruces de un tramo."""
        if not hasattr(self, '_cruces'):
            self._cruces = collections.defaultdict(list)
            for L in self.red.n.values():
                if len(L) > 1:
                    for a, u in L:
                        self._cruces[a].append(u)
        return self._cruces[k]

    # ---------- colocación ----------
    def libre(self, p, h, w, gap):
        """¿Cabe una placa de ancho `w` centrada en `p`, mirando contra el rumbo `h`?"""
        r = right(h) * (w / 2)
        for q in (p - r, p, p + r):
            if self.red.clear(q) < gap:
                return 'calzada'
        a, b = p - r, p + r
        g = shapely.LineString([a, b]).buffer(.12)
        if len(self.casas.query(g, predicate='intersects')):
            return 'edificio'
        if len(self.agua.query(shapely.Point(p).buffer(.2), predicate='intersects')):
            return 'agua'
        return None

    def vecinos(self, p, r):
        i, j = int(p[0] // 64), int(p[1] // 64); m = int(r // 64) + 1
        return [s for a in range(i - m, i + m + 1) for b in range(j - m, j + m + 1) for s in self.grid[a, b] if math.hypot(s['p'][0] - p[0], s['p'][1] - p[1]) < r]

    def hay(self, p, h, tipos, r):
        """¿Ya hay una señal de esos tipos para el mismo sentido a menos de `r` metros?"""
        return any(s['tipos'] & tipos and math.cos(s['h'] - h) > .5 for s in self.vecinos(p, r))

    def pon(self, p, h, plates, src, urb, y_road=None, alto=None, both=False, solid=None, extra=()):
        """Añade un poste. `plates`, de arriba abajo; `h`, rumbo de quien la lee; `src`, 'osm', 'bdtopo' o 'supuesta'."""
        c = plates[0].split('|')[0] if plates else 'FR'
        size = [tamano(k, urb) if not k.split('|')[1] in ('J4',) else tamano(k, urb) for k in plates]
        tipos = {k.split('|')[1] for k in plates} or {'solido'}
        low = alto if alto is not None else ({'FR': 1.0, 'ES': 1.5}[c] if not urb else {'FR': 2.3, 'ES': 2.2}[c])
        s = dict(p=np.array(p, float), h=h, placas=list(zip(plates, size)), src=src, tipos=tipos, alto=low, both=both, y_road=y_road, solid=solid, extra=extra, pais=c)
        self.out.append(s)
        self.grid[int(p[0] // 64), int(p[1] // 64)].append(s)
        for k in plates:
            self.cuenta[codigo(k), c, src] += 1
        return s

    def vial(self, k, u, d, plates, src, lado=1, slide=14, urb=None, gap=None, alto=None, avoid=5.0, back=True, **kw):
        """Señal junto al tramo `k` en la muestra `u` para quien circula en el sentido `d`. Busca sitio a los lados y a lo largo."""
        q = self.red.t[k]
        i = min(max(int(round(u)), 0), q['n'] - 1)
        urb = bool(q['urbano'][i]) if urb is None else urb
        w = max(tamano(x, urb)[0] for x in plates)
        rank = q['rango_m'][i]
        base = gap if gap is not None else (.7 if urb or rank < 5 else 1.2)
        steps = [0]
        for m in range(4, int(slide) + 1, 4):
            steps += [-m, m] if back else [m]
        why = 'nada'
        for g in (base, .7, .45, .25) if w < 1.1 else (base, .7, .45):
            for s in steps:
                v = u + d * s / q['paso']
                if not 0 <= v <= q['n'] - 1:
                    continue
                c, h, half, y, j = self.red.at(k, v)
                if q['tunel'][j] or (q['puente'][j] and g == base):
                    why = 'puente'; continue
                hd = h if d > 0 else h + math.pi
                p = c + right(hd) * lado * (half + g + w / 2)
                if any(math.hypot(*(a['p'] - p)) < (avoid if math.cos(a['h'] - hd) > 0 else 1.2) for a in self.vecinos(p, avoid)):
                    why = 'otra señal'; continue
                no = self.libre(p, hd, w, min(g, .7) - .08)
                if no:
                    why = no; continue
                return self.pon(p, hd - .05 * lado, plates, src, urb, y, alto, **kw)
        self.fallos[codigo(plates[0]), why] += 1
        return None

    def sentido(self, k, u, t, x=None, z=None):
        """Sentido de quien lee la señal de un nodo: etiqueta, rumbo al que mira o lado en que está."""
        q = self.red.t[k]
        i = min(max(int(round(u)), 0), q['n'] - 1)
        h = q['rumbo'][i]
        v = str(t.get('direction') or t.get('traffic_sign:direction') or t.get('traffic_signals:direction') or '')
        flip = -1 if q['inverso'][i] else 1
        if v == 'forward': return flip
        if v == 'backward': return -flip
        if v.isdigit():
            # El número es hacia dónde mira la placa: se circula al revés (comprobado con el lado en 61 de 63 casos).
            return 1 if math.cos(h - math.radians(90 - int(v)) - math.pi) > 0 else -1
        if x is not None:
            c = self.red.at(k, u)[0]
            off = (np.array([x, z]) - c) @ right(h)
            if abs(off) > 1.5:
                return 1 if off > 0 else -1
        return 0

    def place_node(self, i):
        """Posición de un nodo de OSM en la red, y si está sobre el eje."""
        x, z, t = self.osm.nodos[i]
        if i in self.red.n:
            k, u = max(self.red.n[i], key=lambda a: self.red.t[a[0]]['rango'])
            return k, u, True
        v = t.get('direction', '')
        h = math.radians(90 - int(v)) if v.isdigit() else None
        near = self.red.nearest(x, z, 22, 1, h)
        return (near[0], near[1], False) if near else None


def runs_fill(m, gap, short):
    """Tapa huecos de hasta `gap` muestras y quita trozos de menos de `short`."""
    m = m.copy()
    for val, n in ((False, gap), (True, short)):
        for a, b, v in runs(m):
            if v == val and b - a < n and (a > 0 and b < len(m) if val is False else True):
                m[a:b] = not val
    return m


def runs(a):
    """Trozos iguales: (principio, fin, valor)."""
    a = np.asarray(a)
    cut = np.r_[0, np.flatnonzero(a[1:] != a[:-1]) + 1, len(a)]
    return [(int(p), int(q), a[p]) for p, q in zip(cut[:-1], cut[1:])]
