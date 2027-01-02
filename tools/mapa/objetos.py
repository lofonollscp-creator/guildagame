"""Objetos de la calle y de la carretera: tablas `obj/…` de cada pieza. Primero los datos (OpenStreetMap, BD TOPO); después, reglas escritas.

Tablas (enteros, coordenadas relativas a la esquina de la pieza):
- `obj/p`  tipo, x, y, z (cm), rumbo (mrad), escala (%), variante
- `obj/l`  puntos de las líneas (cm), seguidos; `obj/lt` tipo, número de puntos, alto y ancho (cm), variante
- `obj/c`  cables: modo (0 tres o más hilos, 1 trenzado, 2 remonte) y los dos apoyos (tipo, x, y, z, rumbo, escala)
`objetos.py` a secas calcula todo y cuenta; `pieza(i, j)` da las tablas de una pieza.
"""
import collections
import glob
import json
import math
import pickle
import re
import zlib

import numpy as np
import shapely
from scipy.ndimage import gaussian_filter1d, maximum_filter1d
from scipy.spatial import cKDTree
from shapely import LineString, Point

from suelo import roads, suelo
from terreno import T
from zona import *

_ts = (ROOT / 'src' / 'world' / 'mapa' / 'objetos.ts').read_text()
TIPOS, LINEAS = (re.search(rf"{n} = '([^']+)'", _ts)[1].split(' ') for n in ('TIPOS', 'LINEAS'))
CACHE = WORK / 'objetos.pkl'
numero = lambda v, d=None: float(m[0]) if (m := re.search(r'\d+(\.\d+)?', str(v or '').replace(',', '.'))) else d
azar = lambda *a: zlib.crc32(repr(a).encode()) / 2 ** 32


class Mundo:
    """Todo lo que hace falta saber para colocar cosas: carreteras, edificios, agua y país."""

    def __init__(self):
        self.nodos, self.vias = {}, {}
        for n in ('cat', 'mp'):
            d = pickle.loads((WORK / f'osm_{n}.pkl').read_bytes())
            self.nodos |= d['nodos']
            for i, v in d['vias'].items():
                if i not in self.vias or len(v[0]) > len(self.vias[i][0]):
                    self.vias[i] = v
        self.fr = shapely.geometry.shape(json.loads((WORK / 'pais.json').read_text())['FR'])
        self.zona = AREA_L.buffer(60)
        shapely.prepare(self.fr), shapely.prepare(self.zona)
        self.red = roads().red
        t = self.red['tramos']
        self.ini = np.r_[0, np.cumsum([len(q['x']) for q in t])]
        junto = lambda k: np.concatenate([q[k] for q in t])
        self.x, self.z, self.y, self.h, self.rum, self.per = (junto(k).astype(float) for k in ('x', 'z', 'y', 'medio', 'rumbo', 'peralte'))
        self.tramo = np.repeat(np.arange(len(t)), np.diff(self.ini))
        self.fin = np.zeros(len(self.x), bool)
        self.fin[self.ini[1:] - 1] = True
        self.arbol = cKDTree(np.column_stack([self.x, self.z]))
        edif = pickle.loads((WORK / 'edificios.pkl').read_bytes())
        self.edif = np.array([g for lst in edif.values() for g in map(self._poligono, self._planos(lst)) if g is not None], object)
        self.edif_t = shapely.STRtree(self.edif)
        self.edif_c = cKDTree(shapely.get_coordinates(shapely.centroid(self.edif)))
        agua, rios = [], []
        for f in glob.glob(str(WORK / 'bdtopo' / 'surface_hydrographique' / '*.json')):
            agua += [project(shapely.force_2d(shapely.geometry.shape(q['geometry']))) for q in json.loads(open(f).read())['features'] if q['geometry'] and q['properties'].get('position_par_rapport_au_sol') != '-1']
        for pts, tg in self.vias.values():
            cerrada = len(pts) > 3 and pts[0][0] == pts[-1][0]
            if cerrada and (tg.get('natural') == 'water' or tg.get('waterway') == 'riverbank' or tg.get('leisure') == 'swimming_pool'):
                agua.append(shapely.make_valid(shapely.Polygon(self.xy(pts))))
            elif tg.get('waterway') in ('river', 'canal') and tg.get('tunnel') is None and len(pts) > 1:
                rios.append(LineString(self.xy(pts)).buffer(4 if tg['waterway'] == 'river' else 1.5, 2))
        # Los ríos largos se parten en cuadros: medir la distancia a un polígono de miles de vértices es lentísimo.
        trozos = []
        for g in agua + rios:
            if not g.intersects(self.zona):
                continue
            if shapely.get_num_coordinates(g) < 80:
                trozos.append(g)
                continue
            x0, z0, x1, z1 = g.bounds
            cuadros = shapely.box(*np.meshgrid(np.arange(x0, x1, 120), np.arange(z0, z1, 120)), *np.meshgrid(np.arange(x0, x1, 120) + 120, np.arange(z0, z1, 120) + 120)).ravel()
            shapely.prepare(g)
            q = shapely.intersection(shapely.make_valid(g), cuadros[shapely.intersects(g, cuadros)])
            trozos += [v for v in q if not v.is_empty]
        self.agua_t = shapely.STRtree(np.array(trozos, object))

    @staticmethod
    def _planos(lst):
        for q in lst:
            if isinstance(q, dict):
                yield q
            else:
                yield from Mundo._planos(q)

    @staticmethod
    def _poligono(b):
        if 'c' not in b or len(b['c']) < 3:
            return None
        g = shapely.make_valid(shapely.Polygon(np.asarray(b['c'])[:, :2]))
        return g if not g.is_empty else None

    @staticmethod
    def xy(pts):
        return np.column_stack(ll_to_local(np.array([p[1] for p in pts]), np.array([p[2] for p in pts])))

    def borde(self, x, z, salvo=None):
        """Distancia al borde del asfalto más cercano (negativa dentro), muestra y punto del eje. `salvo`: tramo que no cuenta, por punto."""
        p = np.column_stack([np.atleast_1d(x), np.atleast_1d(z)]).astype(float)
        D, K = self.arbol.query(p, k=14, distance_upper_bound=60)
        mal = ~np.isfinite(D)
        K = np.where(mal, 0, K)
        best, who, pu = np.full(len(p), 99.0), np.zeros(len(p), int), np.zeros((len(p), 2))
        for s in (0, -1):
            a = np.maximum(K + s, 0)
            b = np.where(self.fin[a], a, a + 1)
            A, B = np.stack([self.x[a], self.z[a]], -1), np.stack([self.x[b], self.z[b]], -1)
            d = B - A
            u = np.clip(((p[:, None] - A) * d).sum(-1) / np.maximum((d * d).sum(-1), 1e-9), 0, 1)
            q = A + u[..., None] * d
            e = np.hypot(*np.moveaxis(p[:, None] - q, -1, 0)) - (self.h[a] * (1 - u) + self.h[b] * u)
            e = np.where(mal, 99, e)
            if salvo is not None:
                e = np.where(self.tramo[a] == np.asarray(salvo)[:, None], 99, e)
            m = e.argmin(1)
            r = np.arange(len(p))
            mejor = e[r, m] < best
            best = np.where(mejor, e[r, m], best)
            who = np.where(mejor, a[r, m], who)
            pu = np.where(mejor[:, None], q[r, m], pu)
        return best, who, pu

    def en_edificio(self, x, z, margen=0.0):
        i, _ = self.edif_t.query(shapely.points(np.atleast_1d(x), np.atleast_1d(z)), 'dwithin', max(margen, 1e-6))
        out = np.zeros(len(np.atleast_1d(x)), bool)
        out[i] = True
        return out

    def en_agua(self, x, z, margen=0.0):
        i, _ = self.agua_t.query(shapely.points(np.atleast_1d(x), np.atleast_1d(z)), 'dwithin', max(margen, 1e-6))
        out = np.zeros(len(np.atleast_1d(x)), bool)
        out[i] = True
        return out

    def casas(self, x, z, r):
        return np.array([len(v) for v in self.edif_c.query_ball_point(np.column_stack([np.atleast_1d(x), np.atleast_1d(z)]), r)])

    def frances(self, x, z):
        return shapely.contains_xy(self.fr, x, z)


class Lista:
    """Recoge objetos ya comprobados."""

    def __init__(self, mundo):
        self.m, self.puntos, self.lineas, self.cables, self.cuenta = mundo, [], [], [], collections.Counter()

    def punto(self, tipo, x, z, rumbo=None, variante=0, escala=1.0, libre=0.35, origen='osm', y=None, radio=0.3, mover=6.0):
        """Coloca algo fuera de la calzada, los edificios y el agua; lo aparta si hace falta y lo deja si no cabe. Sin rumbo, mira a la calle."""
        m = self.m
        d, k, eje = (v[0] for v in m.borde(x, z))
        x0, z0 = x, z
        if d < libre:
            n = np.array([x, z]) - eje
            L = math.hypot(*n)
            n = n / L if L > .05 else np.array([math.sin(m.rum[k]), math.cos(m.rum[k])])
            x, z = np.array([x, z]) + n * (libre - d)
            if m.en_edificio(x, z, radio)[0] or m.borde(x, z)[0][0] < libre - .05:
                x, z = eje - n * (m.h[k] + libre)
        if m.en_edificio(x, z, radio)[0]:
            i = m.edif_t.nearest(Point(x, z))
            b = m.edif[i].boundary if m.edif[i].geom_type == 'Polygon' else shapely.convex_hull(m.edif[i]).boundary
            q = b.interpolate(b.project(Point(x, z)))
            v = np.array([q.x - x, q.y - z]) * (1 if m.edif[i].contains(Point(x, z)) else -1)
            L = math.hypot(*v)
            if L > 1e-6:
                x, z = np.array([q.x, q.y]) + v / L * (radio + .15)
        if math.hypot(x - x0, z - z0) > mover + max(0, -d) or m.en_edificio(x, z, radio * .8)[0] or m.borde(x, z)[0][0] < min(libre, 0.15) or m.en_agua(x, z)[0]:
            self.cuenta['descartado: ' + tipo] += 1
            return None
        if rumbo is None:
            rumbo = math.atan2(-(eje[1] - z), eje[0] - x) if d < 60 else azar(round(x), round(z)) * 6.28
        return self.fijo(tipo, x, z, rumbo, variante, escala, origen, y)

    def fijo(self, tipo, x, z, rumbo, variante=0, escala=1.0, origen='osm', y=None):
        self.puntos.append([TIPOS.index(tipo), float(x), np.nan if y is None else float(y), float(z), (rumbo + math.pi) % (2 * math.pi) - math.pi, escala, int(variante)])
        self.cuenta[f'{tipo} ({origen})'] += 1
        return x, z, rumbo

    def linea(self, tipo, p, alto, ancho, variante=0, origen='osm', tol=0.05):
        """`p`: puntos (x, y, z). Se simplifica sin separarse más de `tol`."""
        p = np.asarray(p, float)
        if tipo in ('bionda', 'barandilla', 'pretil') and len(p) > 1:
            # Nunca dentro de una calzada a la misma altura: se corta donde la pisa.
            d = np.r_[0, np.cumsum(np.hypot(*np.diff(p[:, [0, 2]], axis=0).T))]
            u = np.union1d(d, np.arange(0, d[-1], 1.0))
            f = np.column_stack([np.interp(u, d, p[:, k]) for k in range(3)])
            e, quien, _ = self.m.borde(f[:, 0], f[:, 2])
            bien = ~((e < -.12) & (np.abs(self.m.y[quien] - f[:, 1]) < 2.5))
            if not bien.all():
                for a, b in tramos_de(bien, 2):
                    if u[b - 1] - u[a] > 2.5:
                        self._linea(tipo, f[a:b], alto, ancho, variante, origen, tol)
                return
        self._linea(tipo, p, alto, ancho, variante, origen, tol)

    def _linea(self, tipo, p, alto, ancho, variante, origen, tol):
        p = aligerar(p, tol)
        if len(p) < 2:
            return
        self.lineas.append((LINEAS.index(tipo), p, alto, ancho, int(variante)))
        self.cuenta[f'{tipo} ({origen}), m'] += int(np.hypot(*np.diff(p[:, [0, 2]], axis=0).T).sum())


def aligerar(p, tol):
    """Douglas-Peucker en tres dimensiones."""
    keep, pila = np.zeros(len(p), bool), [(0, len(p) - 1)]
    keep[[0, -1]] = True
    while pila:
        a, b = pila.pop()
        if b - a < 2:
            continue
        d = p[b] - p[a]
        L2 = float(d @ d)
        v = p[a + 1:b] - p[a]
        e = v - np.outer(v @ d / L2, d) if L2 > 1e-9 else v
        e = (e * e).sum(1)
        k = int(e.argmax())
        if e[k] > tol * tol:
            k += a + 1
            keep[k] = True
            pila += [(a, k), (k, b)]
    return p[keep]


def remuestrear(c, paso):
    c = np.asarray(c, float)
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(c, axis=0).T))]
    if d[-1] < .3:
        return None
    # Conserva los vértices: las esquinas de una tapia no se redondean.
    s = np.unique(np.concatenate([np.linspace(a, b, max(1, math.ceil((b - a) / paso)) + 1) for a, b in zip(d[:-1], d[1:]) if b > a]))
    return np.column_stack([np.interp(s, d, c[:, k]) for k in (0, 1)])


def en_zona(m, g):
    return m.zona.intersects(g)


# --- Puntos de OpenStreetMap y BD TOPO -------------------------------------------------------------------------------------------

def puntos_osm(m, L):
    usados = collections.defaultdict(list)
    rumbo = lambda t: math.radians(90 - float(t['direction'])) if re.fullmatch(r'\d+(\.\d+)?', t.get('direction', '')) else None
    casos = []
    for i, (lo, la, t) in m.nodos.items():
        casos.append((i, lo, la, t, None))
    for i, (pts, t) in m.vias.items():
        if len(pts) > 2 and any(t.get('amenity') == v for v in ('fountain', 'watering_place', 'lavoir', 'fuel', 'recycling', 'waste_disposal', 'shelter', 'bench')) or t.get('leisure') == 'playground' or t.get('historic') == 'memorial' or t.get('man_made') in ('mast', 'antenna'):
            c = np.mean([p[1:] for p in pts], 0)
            casos.append((i, *c, t, pts))
    X, Z = ll_to_local(np.array([c[1] for c in casos]), np.array([c[2] for c in casos]))
    dentro = shapely.contains_xy(m.zona, X, Z)
    for (i, _, _, t, pts), x, z in [(c, x, z) for c, x, z, d in zip(casos, X, Z, dentro) if d]:
        am, ba, hw, mm, hi, em, le = (t.get(k, '') for k in ('amenity', 'barrier', 'highway', 'man_made', 'historic', 'emergency', 'leisure'))
        P = lambda tipo, **k: L.punto(tipo, x, z, **{'rumbo': rumbo(t), **k})
        if am == 'bench':
            q = P('bancoPiedra' if t.get('material') == 'stone' or t.get('backrest') == 'no' else 'banco', radio=.5, libre=.7)
            if q and azar(i) < .25 and m.casas(x, z, 60)[0] > 3:
                L.punto('jardinera', q[0] + 1.6 * math.sin(q[2]), q[1] + 1.6 * math.cos(q[2]), q[2], radio=.4, origen='regla', mover=.5)
        elif am == 'waste_basket':
            P('papelera')
        elif am == 'recycling' and t.get('recycling_type') != 'centre' or am == 'waste_disposal':
            contenedores(L, x, z, am == 'recycling', i, m.frances(x, z))
        elif am == 'fountain':
            P('fuente', radio=.9, libre=1.1)
        elif am in ('drinking_water', 'water_point') or mm == 'water_tap':
            if m.borde(x, z)[0][0] < 60 and not any(math.hypot(x - a, z - b) < 6 for a, b in usados['agua']):
                usados['agua'].append((x, z))
                P('abrevadero' if m.casas(x, z, 50)[0] < 3 else 'fuente', escala=.8, radio=.9, libre=1)
        elif am == 'watering_place' or mm == 'watering_place':
            P('abrevadero', radio=1, libre=1)
        elif am == 'lavoir':
            # Si ya está dibujado como edificio, no se repite.
            if not m.en_edificio(x, z, 1)[0]:
                P('lavadero', radio=2.5, libre=3)
        elif am == 'post_box':
            P('buzon', radio=.25)
        elif hw == 'bus_stop' and t.get('shelter') == 'yes' or am == 'shelter' and t.get('shelter_type') == 'public_transport':
            if not m.en_edificio(x, z, .5)[0] and not any(math.hypot(x - a, z - b) < 15 for a, b in usados['bus']):
                usados['bus'].append((x, z))
                P('marquesina' if m.casas(x, z, 80)[0] > 14 else 'marquesinaPueblo', radio=1.3, libre=1.9, rumbo=None)
        elif hi == 'wayside_cross':
            usados['cruz'].append((x, z))
            P('cruz' if t.get('material') in (None, 'stone', 'granite', 'marble') and azar(i) < .6 else 'cruzHierro', radio=.5, libre=.9)
        elif mm == 'cross':
            usados['cruz'].append((x, z))
            P('cruzHierro', radio=.4, libre=.9)
        elif hi in ('memorial', 'monument') and t.get('memorial', 'war_memorial') in ('war_memorial', 'stele', 'obelisk') and t.get('support') != 'wall_mounted':
            if not any(math.hypot(x - a, z - b) < 20 for a, b in usados['memorial']):
                usados['memorial'].append((x, z))
                P('memorial', radio=1.1, libre=1.5)
        elif ba == 'bollard':
            P('bolardo', libre=.1)
        elif ba == 'block':
            P('bloque', radio=.6)
        elif ba in ('lift_gate', 'swing_gate'):
            d, k, eje = (v[0] for v in m.borde(x, z))
            if d < 3:  # al borde de su calle y levantada
                s = 1 if azar(i) < .5 else -1
                n = np.array([math.sin(m.rum[k]), math.cos(m.rum[k])]) * s
                q = eje + n * (m.h[k] + .5)
                L.punto('barreraElevadiza', *q, rumbo=m.rum[k] + (math.pi if s > 0 else 0), origen='osm', mover=2)
        elif ba in ('gate', 'wicket_gate'):
            d, k, eje = (v[0] for v in m.borde(x, z))
            tipo = 'verjaMadera' if t.get('material') == 'wood' or azar(i) < .4 else 'verjaMetal'
            if d < .8:  # abierta, arrimada a la cuneta
                n = np.array([math.sin(m.rum[k]), math.cos(m.rum[k])])
                L.punto(tipo, *(eje + n * (m.h[k] + 1)), rumbo=m.rum[k] + math.pi / 2, radio=.3, libre=.8, mover=3)
            elif d < 80:
                j = cerca_de_via(m, i, x, z)
                L.punto(tipo, x, z, rumbo=j if j is not None else None, libre=.6)
        elif hw == 'traffic_mirror':
            P('espejo', libre=.5)
        elif hw == 'traffic_signals':
            d, k, eje = (v[0] for v in m.borde(x, z))
            if d < 2:
                sentido = m.red['vias'][m.red['tramos'][m.tramo[k]]['via'][k - m.ini[m.tramo[k]]]]['sentido']
                for s in (1, -1) if not sentido else (sentido,):
                    u = np.array([math.cos(m.rum[k]), -math.sin(m.rum[k])]) * s  # marcha
                    der = np.array([-u[1], u[0]])
                    q = eje + der * (m.h[k] + .6) - u * 3
                    L.punto('semaforo', *q, rumbo=math.atan2(u[1], -u[0]), libre=.4, mover=2)
        elif em == 'fire_hydrant' and t.get('fire_hydrant:type', 'pillar') == 'pillar':
            P('hidrante')
        elif le == 'picnic_table':
            P('mesaPicnic', radio=1, libre=1.2)
        elif le == 'playground':
            a = azar(i) * 6.28
            L.punto('columpio', x - 2.2 * math.cos(a), z + 2.2 * math.sin(a), a, radio=1.8, libre=2.5)
            L.punto('tobogan', x + 2.6 * math.cos(a), z - 2.6 * math.sin(a), a + 1.2, radio=1.2, libre=2.5)
        elif mm == 'snow_cannon':
            P('canon', rumbo=azar(i) * 6.28, libre=1)
        elif am == 'fuel':
            gasolinera(m, L, x, z)
        elif am == 'charging_station':
            P('cargador', libre=.3)
        elif mm == 'street_cabinet' or t.get('power') == 'transformer' and t.get('location') not in ('indoor', 'rooftop', 'underground'):
            P('armario')
        elif mm in ('mast', 'antenna') or mm == 'tower' and t.get('tower:type') == 'communication':
            usados['antena'].append((x, z))
            h = numero(t.get('height'), 24 if t.get('tower:type') == 'communication' else 15)
            P('antena', escala=min(max(h, 8), 50) / 30, radio=1, rumbo=0, libre=2, mover=10)
        elif ba == 'height_restrictor':
            d, k, eje = (v[0] for v in m.borde(x, z))
            if d < 1:
                L.fijo('galibo', *eje, m.rum[k], escala=max(1, (m.h[k] + .4) / 2.6), y=m.y[k])
        elif hw == 'street_lamp':
            usados['farola'].append((x, z))
            P(tipo_farola(m, x, z), libre=.3)
    for f in glob.glob(str(WORK / 'bdtopo' / 'construction_ponctuelle' / '*.json')):
        for q in json.loads(open(f).read())['features']:
            p = q['properties']
            x, z = (float(v) for v in ll_to_local(*q['geometry']['coordinates'][:2]))
            if not shapely.contains_xy(m.zona, x, z):
                continue
            if p['nature'] in ('Croix', 'Calvaire') and p.get('nature_detaillee') != 'Oratoire' and not any(math.hypot(x - a, z - b) < 30 for a, b in usados['cruz']):
                usados['cruz'].append((x, z))
                # Las que caen sobre una iglesia son las de su campanario.
                if not m.en_edificio(x, z, .5)[0]:
                    L.punto('cruz' if p['nature'] == 'Calvaire' or azar(p['cleabs']) < .5 else 'cruzHierro', x, z, radio=.5, libre=.9, origen='bdtopo')
            elif p['nature'] == 'Antenne' and not any(math.hypot(x - a, z - b) < 40 for a, b in usados['antena']) and not m.en_edificio(x, z, .5)[0]:
                usados['antena'].append((x, z))
                L.punto('antena', x, z, 0, escala=min(max(p.get('hauteur') or 20, 8), 50) / 30, libre=2, origen='bdtopo', mover=10)
    return usados


def contenedores(L, x, z, reciclaje, i, frances):
    """Grupo en fila a lo largo de la calle: amarillo, azul, verde (vidrio) y resto."""
    m = L.m
    d, k, _ = (v[0] for v in m.borde(x, z))
    a = m.rum[k] if d < 40 else 0
    lote = [('contenedor', 9), ('contenedor', 10), ('iglu', 8), ('contenedor', 7)] if reciclaje else [('contenedor', 7), ('contenedor', 8)]
    if reciclaje and frances:
        lote = [('iglu', 8), ('contenedor', 9), ('iglu', 8)] if azar(i) < .6 else lote[:3]
    q = L.punto(lote[0][0], x, z, variante=lote[0][1], radio=.7, libre=.9)
    if not q:
        return
    for n, (tipo, v) in enumerate(lote[1:], 1):
        L.punto(tipo, q[0] + n * 1.6 * math.cos(a), q[1] - n * 1.6 * math.sin(a), q[2], variante=v, radio=.7, libre=.7, mover=1)


def gasolinera(m, L, x, z):
    if any(TIPOS[p[0]] == 'surtidor' and math.hypot(p[1] - x, p[3] - z) < 40 for p in L.puntos):
        return
    d, k, _ = (v[0] for v in m.borde(x, z))
    a = m.rum[k] if d < 60 else 0
    u, n = np.array([math.cos(a), -math.sin(a)]), np.array([math.sin(a), math.cos(a)])
    # Busca un hueco de 7 × 11 m cerca del punto.
    for r in (0, 3, 6, 9, 12, 15, 18):
        for b in range(8 if r else 1):
            c = np.array([x, z]) + r * (math.cos(b * .785) * u + math.sin(b * .785) * n)
            caja = shapely.Polygon([c + sx * 5.5 * u + sy * 3.5 * n for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
            esq = np.array(caja.exterior.coords)
            pies = np.array([c - 3.2 * u, c - 1.6 * u, c + 1.6 * u, c + 3.2 * u])
            if not len(m.edif_t.query(caja, 'intersects')) and m.borde(*esq.T)[0].min() > -1.5 and m.borde(*pies.T)[0].min() > .5:
                # El largo de la marquesina va a lo largo de la calle; surtidores entre los pilares.
                L.fijo('marquesinaGasolina', *c, a + math.pi / 2)
                for s in (-1.6, 1.6):
                    L.fijo('surtidor', *(c + u * s), a + math.pi / 2)
                return


def cerca_de_via(m, nodo, x, z):
    """Rumbo del camino o de la valla en la que está un nodo (para cruzar la puerta)."""
    if not hasattr(m, '_de'):
        m._de = {}
        for pts, t in m.vias.values():
            if 'highway' in t or 'barrier' in t:
                for k, p in enumerate(pts):
                    if p[0] in m.nodos and len(pts) > 1 and (p[0] not in m._de or 'highway' in t):
                        a, b = pts[max(0, k - 1)], pts[min(len(pts) - 1, k + 1)]
                        m._de[p[0]] = (a, b, 'highway' in t)
    if nodo not in m._de:
        return None
    a, b, camino = m._de[nodo]
    q = Mundo.xy([a, b])
    return math.atan2(-(q[1, 1] - q[0, 1]), q[1, 0] - q[0, 0]) + (0 if camino else math.pi / 2)


# --- Farolas por regla -----------------------------------------------------------------------------------------------------------

def tipo_farola(m, x, z):
    d, k, _ = (v[0] for v in m.borde(x, z))
    r = m.red['tramos'][m.tramo[k]]['rango'] if d < 30 else 3
    return 'farolaBrazo' if r >= 5 and m.h[k] >= 2.7 else 'farolaBaja' if m.frances(x, z) else 'farolaPueblo'


def farolas(m, L, mapeadas):
    """Supuesto: cada ~30 m en calles con lit=yes y en las de casco urbano sin dato, salvo donde OSM ya las tiene puestas."""
    hechas = list(mapeadas)
    mapa = cKDTree(np.array(mapeadas)) if mapeadas else None
    rejilla = collections.defaultdict(list)
    for a, b in hechas:
        rejilla[int(a // 20), int(b // 20)].append((a, b))
    libre = lambda x, z, r: not any(math.hypot(x - a, z - b) < r for i in (-1, 0, 1) for j in (-1, 0, 1) for a, b in rejilla[int(x // 20) + i, int(z // 20) + j])
    orden = sorted(range(len(m.red['tramos'])), key=lambda k: -m.red['tramos'][k]['rango'])
    for k in orden:
        t, a0 = m.red['tramos'][k], m.ini[k]
        n = len(t['x'])
        idx = np.arange(3, n - 2, 7)
        if not len(idx):
            continue
        casas = m.casas(t['x'][idx], t['z'][idx], 42)
        for c, (i, nc) in enumerate(zip(idx, casas)):
            via = m.red['vias'][t['via'][i]]
            luz, h = via['tags'].get('lit'), via['clase']
            if luz == 'no' or t['tunel'][i] or h in ('service', 'track', 'motorway', 'trunk') and luz in (None, 'no'):
                continue
            if luz is None and nc < (4 if h in ('residential', 'living_street') else 6):
                continue
            x, z, r, hw = t['x'][i], t['z'][i], t['rumbo'][i], t['medio'][i]
            if mapa is not None and mapa.query([x, z])[0] < 45:
                continue
            for s in ((1, -1) if k % 2 else (-1, 1)):
                nx, nz = s * math.sin(r), s * math.cos(r)
                px, pz = x + nx * (hw + .45), z + nz * (hw + .45)
                if not libre(px, pz, 17):
                    break
                # ¿Hay fachada pegada? Entonces, de pared.
                pared = m.edif_t.query(Point(px, pz), 'dwithin', 2.2)
                if len(pared) and not t['puente'][i]:
                    g = m.edif[min(pared, key=lambda q: m.edif[q].distance(Point(x, z)))]
                    q = g.boundary.interpolate(g.boundary.project(Point(x, z))) if g.geom_type == 'Polygon' else None
                    if q is None:
                        continue
                    d, _, _ = m.borde(q.x, q.y)
                    if d[0] < -.1 or math.hypot(q.x - x, q.y - z) < .5:
                        continue
                    L.fijo('farolaPared', q.x, q.y, math.atan2(-(z - q.y), x - q.x), origen='regla')
                elif m.borde(px, pz)[0][0] > .25 and not m.en_edificio(px, pz, .3)[0] and not t['puente'][i] and not m.en_agua(px, pz)[0]:
                    L.fijo(tipo_farola(m, px, pz), px, pz, math.atan2(nz, -nx), origen='regla')
                else:
                    continue
                rejilla[int(px // 20), int(pz // 20)].append((px, pz))
                break


# --- Líneas eléctricas y remontes ------------------------------------------------------------------------------------------------

def tendidos(m, L):
    pyl = []
    for f in glob.glob(str(WORK / 'bdtopo' / 'pylone' / '*.json')):
        for q in json.loads(open(f).read())['features']:
            pyl.append((*map(float, ll_to_local(*q['geometry']['coordinates'][:2])), q['properties'].get('hauteur') or 0))
    pyl = np.array(pyl)
    arbol, apoyos = cKDTree(pyl[:, :2]), {}
    for i, (pts, t) in sorted(m.vias.items(), key=lambda kv: -(numero(kv[1][1].get('voltage'), 0) or 0)):
        if t.get('power') not in ('line', 'minor_line') or t.get('location') == 'underground' or len(pts) < 2:
            continue
        xy = m.xy(pts)
        if not en_zona(m, LineString(xy)):
            continue
        v = numero(t.get('voltage'), 20000 if t['power'] == 'minor_line' else 63000)
        doble = (numero(t.get('cables'), 3) or 3) >= 6 or (numero(t.get('circuits'), 1) or 1) >= 2
        baja = v < 1000
        ant = None
        for k, (p, (x, z)) in enumerate(zip(pts, xy)):
            nt = m.nodos.get(p[0], (0, 0, {}))[2]
            if nt.get('power') not in ('tower', 'pole', 'terminal') and 0 < k < len(pts) - 1:
                continue
            if nt.get('power') in ('portal', None) and k in (0, len(pts) - 1) and p[0] not in apoyos:
                ant = None if k == 0 else ant
                continue
            if p[0] not in apoyos:
                a, b = xy[max(0, k - 1)], xy[min(len(xy) - 1, k + 1)]
                u = [w / max(math.hypot(*w), 1e-6) for w in (np.array([x, z]) - a, b - np.array([x, z])) if math.hypot(*w) > .1]
                u = sum(u)
                r = math.atan2(-u[1], u[0])
                d, j = arbol.query([x, z])
                alto = numero(nt.get('height')) or (pyl[j, 2] if d < 25 and pyl[j, 2] > 5 else None)
                fr = m.frances(x, z)
                if v >= 45000 and nt.get('power') != 'pole':
                    tipo, base = ('torreDoble', 28) if doble else ('torre', 25)
                    alto = alto or (30 if v > 120000 else 24)
                    s = min(max(alto / base, .6), 1.7)
                elif baja or nt.get('material') == 'wood' or fr and nt.get('material') is None and azar(i) < .35:
                    tipo, s = 'posteMadera', .85 if baja else 1.05
                elif fr and nt.get('material') not in ('steel', 'metal') and nt.get('power') == 'pole' or nt.get('material') == 'concrete':
                    tipo, s = 'posteHormigon', 1.05
                else:
                    tipo, s = 'posteCelosia', min(max((alto or 14) / 13.4, .8), 1.5)
                e = m.borde(x, z)[0][0]
                if 'poste' in tipo:
                    q = L.punto(tipo, x, z, r, escala=s, libre=.6, radio=.25, mover=5)
                else:
                    if 0 <= e < 2.8:
                        # La base no pisa la calzada: se aparta lo justo.
                        pu = m.borde(x, z)[2][0]
                        w = np.array([x, z]) - pu
                        x, z = np.array([x, z]) + w / max(math.hypot(*w), 1e-6) * (2.8 - e)
                    q = L.fijo(tipo, x, z, r, escala=s) if not e < 0 else None
                apoyos[p[0]] = None if q is None else (tipo, q[0], q[1], r, s)
            ap = apoyos[p[0]]
            if ap is None:
                continue
            if ant is not None and .5 < math.hypot(ap[1] - ant[1], ap[2] - ant[2]) < 1400:
                L.cables.append((1 if baja else 0, ant, ap))
                L.cuenta['vanos eléctricos'] += 1
            ant = ap


def remontes(m, L):
    clase = {'chair_lift': 'pilonaSilla', 'mixed_lift': 'pilonaSilla', 'gondola': 'pilonaCabina', 'cable_car': 'pilonaCabina', 'platter': 'pilonaArrastre', 't-bar': 'pilonaArrastre', 'drag_lift': 'pilonaArrastre', 'rope_tow': 'pilonaArrastre', 'j-bar': 'pilonaArrastre'}
    for pts, t in m.vias.values():
        tipo = clase.get(t.get('aerialway'))
        if tipo is None or len(pts) < 2:
            continue
        xy = m.xy(pts)
        if not en_zona(m, LineString(xy)):
            continue
        d = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
        s = [d[k] for k, p in enumerate(pts) if 0 < k < len(pts) - 1 and m.nodos.get(p[0], (0, 0, {}))[2].get('aerialway') == 'pylon']
        origen = 'osm'
        if not s:  # supuesto: un apoyo cada ~90 m (45 en los telesquís)
            paso = 45 if tipo == 'pilonaArrastre' else 90
            s = list(np.linspace(0, d[-1], max(2, int(d[-1] // paso)) + 1)[1:-1])
            origen = 'regla'
        todos = [3.0, *[v for v in s if 15 < v < d[-1] - 15], d[-1] - 3.0]
        u = (xy[-1] - xy[0]) / max(math.hypot(*(xy[-1] - xy[0])), 1)
        r, ant = math.atan2(-u[1], u[0]), None
        for k, v in enumerate(todos):
            x, z = (float(np.interp(v, d, xy[:, c])) for c in (0, 1))
            fin = k in (0, len(todos) - 1)
            e = .5 if fin else 1
            if fin or m.borde(x, z)[0][0] > .5:
                L.fijo(tipo, x, z, r, escala=e, origen='osm' if fin else origen)
                ap = (tipo, x, z, r, e)
                if ant:
                    L.cables.append((2, ant, ap))
                    L.cuenta['vanos de remonte'] += 1
                ant = ap


# --- Barreras, muros y vallas -----------------------------------------------------------------------------------------------------

def recortar(m, g, margen=.3, edificios=True):
    """Quita de una línea lo que cae en la calzada, en los edificios o muy cerca del borde."""
    c = remuestrear(np.array(g.coords), 1.0)
    if c is None:
        return []
    mal = m.borde(c[:, 0], c[:, 1])[0] < margen
    if edificios:
        mal |= m.en_edificio(c[:, 0], c[:, 1], .05)
    mal |= ~shapely.contains_xy(m.zona, c[:, 0], c[:, 1])
    out, a = [], None
    for k, v in enumerate([*mal, True]):
        if not v and a is None:
            a = k
        elif v and a is not None:
            if k - a > 2:
                out.append(c[a:k])
            a = None
    return out


def con_suelo(c, lisa=0.0):
    """Línea apoyada en el suelo; `lisa` suaviza la altura (en muestras) para que una tapia no copie cada bache."""
    y = suelo(c[:, 0], c[:, 1])
    if lisa and len(y) > 4:
        y = np.minimum(gaussian_filter1d(y, lisa, mode='nearest'), y + .25)
    return np.column_stack([c[:, 0], y, c[:, 1]])


def contencion(L, c, alto, i, origen):
    """Muro que sujeta un desnivel: la coronación sale del lado alto y la base, del bajo."""
    g = np.gradient(c, axis=0)
    n = np.column_stack([g[:, 1], -g[:, 0]]) / np.maximum(np.hypot(*g.T), 1e-6)[:, None]
    a, b = suelo(*(c + 1.5 * n).T), suelo(*(c - 1.5 * n).T)
    arriba = gaussian_filter1d(np.minimum(np.maximum(a, b), np.minimum(a, b) + 4.5), 5, mode='nearest') + .25
    abajo = gaussian_filter1d(np.minimum(a, b), 5, mode='nearest')
    h = min(max(alto or float(np.percentile(arriba - abajo, 70)), .7), 5)
    L.linea('contencion', np.column_stack([c[:, 0], arriba - h, c[:, 1]]), h, .5, azar(i) * 3, origen, .08)


def cierres(m, L):
    muros = []
    clase = {'wall': 'muro', 'city_wall': 'muro', 'retaining_wall': 'contencion', 'hedge': 'seto', 'fence': 'valla', 'handrail': 'barandilla', 'guard_rail': 'bionda'}
    for i, (pts, t) in m.vias.items():
        b = clase.get(t.get('barrier'))
        if b is None or len(pts) < 2:
            continue
        g = LineString(m.xy(pts))
        if not en_zona(m, g):
            continue
        muros.append(g)
        for c in recortar(m, g, .5 if b in ('seto', 'bionda') else .25):
            alto = numero(t.get('height'))
            if b == 'seto':
                h = min(alto or 1.3 + .7 * azar(i), 4)
                L.linea('seto', con_suelo(c[::2] if len(c) > 5 else c), h, .9, azar(i) * 3, tol=.12)
            elif b == 'barandilla':
                L.linea('barandilla', con_suelo(c), 1.0, .05, 2)
            elif b == 'bionda':
                L.linea('bionda', con_suelo(c), .73, .1)
            elif b == 'contencion':
                contencion(L, c, alto, i, 'osm')
            elif b == 'muro':
                seco = t.get('wall') == 'dry_stone' or alto is None and m.casas(*c.mean(0), 50)[0] < 2
                h = alto or (4.5 if t['barrier'] == 'city_wall' else 1 if seco else 1.35)
                L.linea('muroSeco' if seco else 'murete' if h < .7 else 'muro', con_suelo(c, 2), min(h, 7), .9 if t['barrier'] == 'city_wall' else .55 if seco else .4, azar(i) * 3, tol=.08)
            else:
                f = t.get('fence_type', '')
                if f in ('wood', 'post_and_rail', 'split_rail', 'pole', 'railing'):
                    tipo, h = 'vallaMadera', alto or 1.1
                elif f in ('wire', 'barbed_wire', 'electric') or not f and m.casas(*c.mean(0), 45)[0] < 2:
                    tipo, h = 'vallaAlambre', alto or 1.15
                else:
                    tipo, h = 'vallaMetal', alto or 1.6
                L.linea(tipo, con_suelo(c), min(h, 3), .05, azar(i) * 2, tol=.08)
    for f in glob.glob(str(WORK / 'bdtopo' / 'construction_lineaire' / '*.json')):
        for q in json.loads(open(f).read())['features']:
            if q['properties']['nature'] not in ('Mur de soutènement', 'Mur'):
                continue
            for g in shapely.get_parts(project(shapely.force_2d(shapely.geometry.shape(q['geometry'])))):
                if not en_zona(m, g) or any(g.hausdorff_distance(o) < 8 for o in muros if o.distance(g) < 4):
                    continue
                muros.append(g)
                for c in recortar(m, g, .3):
                    if q['properties']['nature'] == 'Mur':
                        L.linea('muro', con_suelo(c, 2), 1.8, .4, azar(q['id']) * 3, 'bdtopo', .08)
                    else:
                        contencion(L, c, None, q['id'], 'bdtopo')
    cementerios(m, L, muros)


def cementerios(m, L, muros):
    """Supuesto: tapia de 2 m alrededor de cada cementerio sin muro dibujado, con 3 m de entrada hacia la calle."""
    planos = []
    for pts, t in m.vias.values():
        if (t.get('landuse') == 'cemetery' or t.get('amenity') == 'grave_yard') and len(pts) > 3 and pts[0][0] == pts[-1][0]:
            planos.append(shapely.make_valid(shapely.Polygon(m.xy(pts))))
    for f in glob.glob(str(WORK / 'bdtopo' / 'cimetiere' / '*.json')):
        for q in json.loads(open(f).read())['features']:
            planos += list(shapely.get_parts(project(shapely.force_2d(shapely.geometry.shape(q['geometry'])))))
    hechos = []
    for g in planos:
        if g.geom_type != 'Polygon' or not en_zona(m, g) or not 60 < g.area < 20000 or any(g.intersects(o) for o in hechos):
            continue
        hechos.append(g)
        if sum(o.intersection(g.buffer(5)).length for o in muros if o.distance(g) < 5) > .4 * g.length:
            continue
        b = np.array(g.exterior.coords)[:, :2]
        c = remuestrear(b, 1.0)
        puerta = c[m.borde(c[:, 0], c[:, 1])[0].argmin()]
        resto = LineString(b).difference(Point(puerta).buffer(1.5))
        for p in shapely.get_parts(resto):
            for c in recortar(m, p, .4):
                L.linea('muro', con_suelo(c, 2), 1.9, .4, azar(round(g.area)) * 3, 'regla: cementerio', .08)


def barreras(m, L):
    """Supuesto: bionda donde a unos 5 m del borde el terreno cae más de 2 m (3,2 en las terciarias), o hay agua más de 1 m por debajo. En los puentes, barandilla o pretil."""
    otras = [LineString(m.xy(p)) for p, t in m.vias.values() if t.get('highway') in ('track', 'service', 'footway', 'steps', 'path') and t.get('footway') != 'sidewalk' and len(p) > 1]
    otras_t = shapely.STRtree(np.array(otras, object))
    ya = [g for g in (LineString(m.xy(p)) for p, t in m.vias.values() if t.get('barrier') in ('wall', 'guard_rail', 'retaining_wall', 'hedge', 'fence', 'handrail') and len(p) > 1)]
    ya_t = shapely.STRtree(np.array(ya, object))
    casas_todas = m.casas(m.x, m.z, 45)
    rango_m = np.array([t['rango'] for t in m.red['tramos']])[m.tramo]
    suelto = ~np.concatenate([t['puente'] | t['tunel'] for t in m.red['tramos']])
    for s in (1, -1):
        # Todo de una vez para las muestras de la red; luego, tramo a tramo.
        nx, nz = s * np.sin(m.rum), s * np.cos(m.rum)
        en = lambda d, q=slice(None): (m.x[q] + nx[q] * (m.h[q] + d), m.z[q] + nz[q] * (m.h[q] + d))
        orilla = m.y + m.per * s * m.h
        # Un cruce solo lo es si la otra vía va a la misma altura: sobre un paso inferior el pretil sigue.
        junto = [m.borde(*(v[i:i + 20000] for v in en(.5)), salvo=m.tramo[i:i + 20000])[:2] for i in range(0, len(m.x), 20000)]
        cruce_m = (np.concatenate([e for e, _ in junto]) < .9) & (np.abs(m.y[np.concatenate([w for _, w in junto])] - m.y) < 2.5)
        cae_m = np.maximum(orilla - T(*en(4)) - .4, orilla - T(*en(5.5)))
        agua_m, pegado = np.zeros(len(m.x), bool), np.zeros(len(m.x), bool)
        q = np.flatnonzero(suelto & (cae_m > 1.0))
        agua_m[q] = m.en_agua(*en(5, q), 1.5)
        q = np.flatnonzero(suelto & (cae_m > .2) & (rango_m >= 2))
        ox, oz = en(.5, q)
        pto = shapely.points(ox, oz)
        pegado[q] = m.en_edificio(ox, oz, .5)
        pegado[q[otras_t.query(pto, 'dwithin', 2.8)[0]]] = True
        pegado[q[ya_t.query(pto, 'dwithin', 2.0)[0]]] = True
        for k, t in enumerate(m.red['tramos']):
            n, rango = len(t['x']), t['rango']
            if n < 4:
                continue
            v = slice(m.ini[k], m.ini[k + 1])
            yb, cruce, cae, agua, casas = orilla[v], cruce_m[v], cae_m[v], agua_m[v], casas_todas[v]
            # Puentes.
            for a, b in tramos_de(t['puente'] & ~t['tunel'] & ~cruce, 1):
                a, b = max(0, a - 1), min(n, b + 1)
                largo = (b - a) * t['paso']
                x, z = en(.22, v)
                p = np.column_stack([x, yb, z])[a:b]
                if s < 0:
                    p = p[::-1]
                sitio = round(t['x'][a]), round(t['z'][a])  # el mismo azar a los dos lados
                if rango < 6 and largo < 45 and azar(sitio) < .6:
                    L.linea('pretil', p, .95, .36, azar(sitio) * 2, 'regla: puente', .04)
                else:
                    L.linea('barandilla', p, 1.05, .06, 2 if rango >= 6 else 1 if azar(sitio) < .5 else 0, 'regla: puente', .04)
                    if rango >= 7:
                        x, z = en(-.02, v)
                        q = np.column_stack([x, yb, z])[a:b]
                        L.linea('bionda', q if s > 0 else q[::-1], .73, .1, 0, 'regla: puente', .04)
            if rango < 2:
                continue
            # Las locales de montaña no suelen llevar: solo barandilla junto al agua en los pueblos.
            hondo = 2.0 if rango >= 6 else 3.2 if rango == 5 else 99
            quiere = (cae > hondo) | agua & (cae > (1.0 if rango >= 5 else 1.4)) & ((rango >= 5) | (casas > 7))
            quiere &= ~(t['puente'] | t['tunel'])
            # Rellena huecos cortos, quita trozos sueltos y alarga los extremos.
            for a, b in tramos_de(~quiere, 1):
                if a > 0 and b < n and b - a <= 6:
                    quiere[a:b] = True
            for a, b in tramos_de(quiere, 1):
                if b - a < 5:
                    quiere[a:b] = False
                else:
                    quiere[max(0, a - 2):b + 2] = True
            quiere &= ~(cruce | t['tunel'] | t['puente'] | pegado[v])
            x, z = en(.5, v)
            for a, b in tramos_de(quiere, 4):
                urbano = casas[a:b].mean() > 7
                c = np.column_stack([x, yb - .03, z])[a:b]
                if s < 0:
                    c = c[::-1]
                if urbano and rango < 7:
                    L.linea('barandilla', c, 1.0, .05, 1 if azar(round(c[0, 0])) < .4 else 0, 'regla: río o caída', .05)
                    continue
                # Extremos abatidos: el último tramo se entierra.
                c = c.copy()
                c[0, 1] -= .68
                c[-1, 1] -= .68
                L.linea('bionda', c, .73, .1, 0, 'regla: río o caída', .05)


def tramos_de(v, minimo):
    d = np.diff(np.r_[0, np.asarray(v).astype(int), 0])
    return [(a, b) for a, b in zip(np.flatnonzero(d == 1), np.flatnonzero(d == -1)) if b - a >= minimo]


# --- Ferrocarril -----------------------------------------------------------------------------------------------------------------

def ferrocarril(m, L):
    grupos = collections.defaultdict(list)
    for pts, t in m.vias.values():
        if t.get('railway') != 'rail' or len(pts) < 2 or t.get('tunnel') == 'yes':
            continue
        g = LineString(m.xy(pts))
        if en_zona(m, g):
            grupos[t.get('bridge') == 'yes', t.get('electrified') == 'contact_line', 'service' in t].append(g)
    vias = []
    for (puente, elec, serv), gs in grupos.items():
        for g in gs:
            vias.append((g, puente, elec, serv))
    # Altura: se resuelve por cadenas enteras, para que los puentes enlacen con los dos lados.
    cadenas = [p for p in shapely.get_parts(shapely.line_merge(shapely.union_all([v[0] for v in vias]))) if p.length > 8]
    arbol = shapely.STRtree(np.array([v[0] for v in vias], object))
    for g in cadenas:
        s = np.linspace(0, g.length, max(3, int(g.length // 4) + 1))
        c = shapely.get_coordinates(shapely.line_interpolate_point(g, s))
        q = arbol.query_nearest(shapely.points(c), all_matches=False)[1]
        puente, elec, serv = (np.array([vias[i][k] for i in q], bool) for k in (1, 2, 3))
        r = np.gradient(c, axis=0)
        r /= np.maximum(np.hypot(*r.T), 1e-6)[:, None]
        der = np.column_stack([-r[:, 1], r[:, 0]])
        # El LiDAR da la plataforma: el carril queda unos 28 cm por encima del balasto medido.
        y = np.median([T(*(c + der * o).T) for o in (-1.2, -.4, .4, 1.2)], 0) + .28
        d, k, _ = m.borde(*c.T)
        piso = (d < .3) & ~puente & (np.abs(m.y[k] - y) < 1.5)
        peso = np.where(maximum_filter1d(puente.astype('u1'), 5) > 0, 1e-6, 1.0)
        peso = np.where((d < .3) & ~piso, 1e-6, peso)  # la carretera pasa por arriba o por abajo
        y = np.where(piso, m.y[k] + .02, y)
        peso = np.where(piso, 40, peso)
        y = alisar(y, peso, 400)
        a = 0
        modo = np.where(piso, 2, np.where(puente, 1, 0))
        for k in range(1, len(c)):
            if k == len(c) - 1 or modo[k] != modo[a]:
                p = np.column_stack([c[:, 0], y, c[:, 1]])[a:k + 1]
                L.linea(['via', 'viaPuente', 'viaPaso'][modo[a]], p, .15, 2.5, 1 if serv[a] else 0, 'osm', .03)
                a = k
        # Catenaria de la línea de Toulouse a Bayona: poste cada 55 m por el lado libre.
        ant = None
        for k in range(4, len(c) - 1, 14):
            if not elec[k] or serv[k]:
                ant = None
                continue
            lado = next((l for l in (1, -1) if all(vias[j][0].distance(Point(c[k] + der[k] * l * 2.9)) > 1.6 for j in arbol.query(Point(c[k] + der[k] * l * 2.9), 'dwithin', 1.6))), None)
            if lado is None or puente[k]:
                continue
            x, z = c[k] + der[k] * lado * 2.9
            if m.borde(x, z)[0][0] < .6 or m.en_edificio(x, z, .3)[0]:
                continue
            rumbo = math.atan2(-r[k, 1], r[k, 0]) + (math.pi if lado > 0 else 0)
            L.fijo('catenaria', x, z, rumbo, y=y[k] - .5, origen='regla')
            ap = ('catenaria', x, z, rumbo, 1.0, y[k] - .5)
            if ant and math.hypot(ant[1] - x, ant[2] - z) < 140:
                L.cables.append((0, ant, ap))
            ant = ap
    pasos = 0
    for n, (lo, la, t) in m.nodos.items():
        x, z = (float(v) for v in ll_to_local(lo, la))
        if t.get('railway') == 'buffer_stop' and shapely.contains_xy(m.zona, x, z):
            i = arbol.query_nearest(Point(x, z))[0]
            g = vias[i][0]
            s = g.project(Point(x, z))
            a, b = g.interpolate(max(0, s - 3)), g.interpolate(min(g.length, s + 3))
            hacia = (b, a) if s > g.length / 2 else (a, b)
            L.fijo('tope', x, z, math.atan2(-(hacia[1].y - hacia[0].y), hacia[1].x - hacia[0].x))
        if t.get('railway') != 'level_crossing' or t.get('crossing:barrier') == 'no' or not shapely.contains_xy(m.zona, x, z):
            continue
        d, k, eje = (v[0] for v in m.borde(x, z))
        tr = m.red['tramos'][m.tramo[k]]
        if d > 0 or tr['rango'] < 3:
            continue
        if any(math.hypot(p[1] - x, p[3] - z) < 12 for p in L.puntos if TIPOS[p[0]] == 'barreraTren'):
            continue
        u0 = np.array([math.cos(m.rum[k]), -math.sin(m.rum[k])])
        for s in (1, -1):
            u = u0 * s
            # Busca, hacia atrás, el primer punto a más de 3,2 m de cualquier vía.
            at = next((v for v in np.arange(3.5, 25, .5) if not len(arbol.query(Point(eje - u * v), 'dwithin', 3.4))), None)
            if at is None:
                continue
            q = eje - u * at + np.array([-u[1], u[0]]) * (m.h[k] + .75)
            if L.punto('barreraTren', *q, rumbo=math.atan2(u[1], -u[0]), libre=.45, origen='osm', mover=2):
                pasos += 1
    L.cuenta['barreras de paso a nivel'] = pasos


def alisar(y, w, lam):
    """Curva suave de mínima curvatura (Whittaker)."""
    from scipy.sparse import diags
    from scipy.sparse.linalg import spsolve
    n = len(y)
    if n < 4:
        return y
    D = diags([1.0, -2.0, 1.0], [0, 1, 2], shape=(n - 2, n))
    return spsolve((diags(w) + lam * (D.T @ D)).tocsc(), w * y)


# --- Coches aparcados --------------------------------------------------------------------------------------------------------------

def coches(m, L):
    """Supuesto: uno de cada tres huecos ocupado, hasta 24 por aparcamiento. Solo en aparcamientos dibujados en OSM."""
    def pon(x, z, r, i):
        esq = np.array([[x + a * 2.3 * math.cos(r) + b * .95 * math.sin(r), z - a * 2.3 * math.sin(r) + b * .95 * math.cos(r)] for a in (-1, 0, 1) for b in (-1, 1)])
        if m.borde(*esq.T)[0].min() < .1 or m.en_edificio(*esq.T, .2).any() or m.en_agua(*esq.T).any():
            return False
        h = suelo(*esq.T)
        # En un talud no se aparca, y el coche va siempre horizontal: 30 cm de desnivel como mucho.
        if np.ptp(h) > .3:
            return False
        v = azar(i, round(x), round(z))
        tipo = 'cocheCompacto' if v < .42 else 'cocheFamiliar' if v < .68 else 'cocheTodoterreno' if v < .9 else 'furgoneta'
        L.fijo(tipo, x, z, r + (math.pi if azar(x, i) < .6 else 0), int(azar(z, i) * 8), origen='regla')
        return True
    huecos = []
    for i, (pts, t) in m.vias.items():
        if t.get('amenity') == 'parking_space' and len(pts) > 3:
            g = shapely.Polygon(m.xy(pts))
            if en_zona(m, g) and 7 < g.area < 30:
                huecos.append(g.centroid)
                if azar(i) < .36:
                    c = np.array(shapely.oriented_envelope(g).exterior.coords)
                    a, b = c[1] - c[0], c[2] - c[1]
                    u = a if math.hypot(*a) > math.hypot(*b) else b
                    pon(g.centroid.x, g.centroid.y, math.atan2(-u[1], u[0]), i)
    hechos = shapely.STRtree(np.array(huecos, object))
    for i, (pts, t) in m.vias.items():
        if t.get('amenity') != 'parking' or len(pts) < 4 or pts[0][0] != pts[-1][0] or t.get('parking', 'surface') not in ('surface', 'street_side', 'lane'):
            continue
        g = shapely.make_valid(shapely.Polygon(m.xy(pts)))
        if not en_zona(m, g) or g.geom_type != 'Polygon' or len(hechos.query(g, 'contains')) > 2:
            continue
        g = shapely.geometry.polygon.orient(g)
        c, puestos, lleno = np.array(g.exterior.coords), [], 24
        for a, b in zip(c[:-1], c[1:]):
            d = b - a
            E = math.hypot(*d)
            if E < 5:
                continue
            u = d / E
            n = np.array([-u[1], u[0]])
            fila = g.contains(Point((a + b) / 2 + n * 4.6)) and g.contains(Point((a + b) / 2 + n * .5))
            fondo, paso, r = (2.6, 2.6, math.atan2(-n[1], n[0])) if fila else (1.1, 5.6, math.atan2(-u[1], u[0]))
            for s in np.arange(paso * .7, E - paso * .5, paso):
                p = a + u * s + n * fondo
                if len(puestos) >= lleno or azar(i, round(s * 10), round(a[0])) > .34 or not g.contains(Point(p)) or any(math.hypot(*(p - q)) < 4.9 and (not fila or math.hypot(*(p - q)) < 2.5) for q in puestos):
                    continue
                if pon(*p, r, i):
                    puestos.append(p)


# --- Reparto en piezas ------------------------------------------------------------------------------------------------------------

def firma():
    fuentes = [WORK / 'red.pkl', WORK / 'edificios.pkl', WORK / 'T.npy', ROOT / 'tools' / 'mapa' / 'objetos.py', ROOT / 'src' / 'world' / 'mapa' / 'objetos.ts']
    return [round(f.stat().st_mtime, 2) for f in fuentes]


def calcular():
    import time
    m = Mundo()
    L = Lista(m)
    reloj = time.time()
    usados = None
    for nombre, f in (('puntos', lambda: puntos_osm(m, L)), ('farolas', lambda: farolas(m, L, usados['farola'])), ('tendidos', lambda: tendidos(m, L)), ('remontes', lambda: remontes(m, L)),
                      ('cierres', lambda: cierres(m, L)), ('barreras', lambda: barreras(m, L)), ('ferrocarril', lambda: ferrocarril(m, L)), ('coches', lambda: coches(m, L))):
        q = f()
        usados = usados or q
        print(f'  {nombre}: {time.time() - reloj:.0f} s', flush=True)
    p = np.array(L.puntos)
    # Las verjas que OSM pone en mitad de una calle del juego se dejan abiertas.
    e, quien, _ = m.borde(p[:, 1], p[:, 3])
    rango = np.array([t['rango'] for t in m.red['tramos']])[m.tramo[quien]]
    p = p[~(np.isin(p[:, 0], [TIPOS.index(t) for t in ('verjaMetal', 'verjaMadera')]) & (e < 2) & (rango >= 2))]
    falta = np.isnan(p[:, 2])
    p[falta, 2] = suelo(p[falta, 1], p[falta, 3])
    piezas = collections.defaultdict(lambda: dict(p=[], l=[], c=[]))
    for q in p:
        piezas[int(q[1] // TILE), int(q[3] // TILE)]['p'].append(q)
    for tipo, c, alto, ancho, v in L.lineas:
        for ij, tr in por_piezas(c):
            piezas[ij]['l'].append((tipo, tr, alto, ancho, v))
    base = {}
    for modo, a, b in L.cables:
        for ap in (a, b):
            base.setdefault(ap[1:3], ap[5] if len(ap) > 5 else None)
    libres = [k for k, v in base.items() if v is None]
    if libres:
        base.update(zip(libres, suelo(*np.array(libres).T)))
    for modo, a, b in L.cables:
        ij = int((a[1] + b[1]) / 2 // TILE), int((a[2] + b[2]) / 2 // TILE)
        piezas[ij]['c'].append((modo, *[v for ap in (a, b) for v in (TIPOS.index(ap[0]), ap[1], base[ap[1:3]], ap[2], ap[3], ap[4])]))
    return dict(piezas), L.cuenta


def por_piezas(c):
    """Corta una línea por los bordes de las piezas."""
    pts, ij = [c[0]], None
    out, actual = [], None
    for a, b in zip(c[:-1], c[1:]):
        cortes = [0.0, 1.0]
        for k in (0, 2):
            lo, hi = sorted((a[k], b[k]))
            cortes += [(v * TILE - a[k]) / (b[k] - a[k]) for v in range(math.floor(lo / TILE) + 1, math.ceil(hi / TILE)) if abs(b[k] - a[k]) > 1e-6]
        cortes = sorted(set(cortes))
        for u, v in zip(cortes[:-1], cortes[1:]):
            p, q = a + (b - a) * u, a + (b - a) * v
            n = (p + q) / 2
            k = int(n[0] // TILE), int(n[2] // TILE)
            if k != ij:
                actual = [p]
                out.append((k, actual))
                ij = k
            actual.append(q)
    return [(k, np.array(t)) for k, t in out if len(t) > 1]


_datos = None


def datos():
    global _datos
    if _datos is None:
        if CACHE.exists():
            d = pickle.loads(CACHE.read_bytes())
            if d['firma'] == firma():
                _datos = d['piezas']
        if _datos is None:
            f = firma()
            _datos, cuenta = calcular()
            tmp = CACHE.with_suffix('.tmp')
            tmp.write_bytes(pickle.dumps(dict(firma=f, piezas=_datos, cuenta=cuenta)))
            tmp.rename(CACHE)
    return _datos


def pieza(i, j) -> dict:
    d = datos().get((i, j))
    if not d:
        return {}
    ox, oz, out = i * TILE, j * TILE, {}
    cm = lambda v: np.round(np.asarray(v) * 100).astype('<i4')
    if d['p']:
        p = np.array(d['p'])
        x, z = p[:, 1] - ox, p[:, 3] - oz
        o = np.lexsort((z, np.floor(x / 64), p[:, 0]))
        out['obj/p'] = np.column_stack([p[:, 0].astype('<i4'), cm(x), cm(p[:, 2]), cm(z), np.round(p[:, 4] * 1000).astype('<i4'), cm(p[:, 5]), p[:, 6].astype('<i4')])[o]
    if d['l']:
        ls = sorted(d['l'], key=lambda l: l[0])
        out['obj/l'] = np.concatenate([cm(l[1] - [ox, 0, oz]) for l in ls])
        out['obj/lt'] = np.array([[l[0], len(l[1]), round(l[2] * 100), round(l[3] * 100), l[4]] for l in ls], '<i4')
    if d['c']:
        c = np.array(d['c'])
        f = lambda k: [c[:, k], *cm(np.column_stack([c[:, k + 1] - ox, c[:, k + 2], c[:, k + 3] - oz])).T, np.round(c[:, k + 4] * 1000), cm(c[:, k + 5])]
        out['obj/c'] = np.column_stack([c[:, 0], *f(1), *f(7)]).astype('<i4')
    return out


if __name__ == '__main__':
    from formato import pack
    todo = datos()
    for k, v in sorted(pickle.loads(CACHE.read_bytes())['cuenta'].items()):
        print(f'{v:8} {k}')
    pesos = {ij: len(pack(t)) for ij in todo if (t := pieza(*ij))}
    v = np.array(list(pesos.values()))
    print(f'{len(v)} piezas, {v.sum() / 1e6:.2f} MB; media {v.mean() / 1e3:.1f} KB, 95 % {np.percentile(v, 95) / 1e3:.1f} KB, máxima {v.max() / 1e3:.1f} KB {max(pesos, key=pesos.get)}')
