"""Señales: las reglas de colocación. Primero lo que dice OpenStreetMap; después lo que pide el reglamento."""
import collections
import json
import math
import re

import numpy as np
import shapely
from scipy.ndimage import gaussian_filter1d
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra

from senales_base import BORNE_R, BORNE_W, BORNE_Y, CABINA, J1, J3, RANGO, RURAL, angle, number, right, runs, vec
from senales_dibujo import flag_width
from zona import *

# Destinos fuera del mapa: por qué carretera se sale, cerca de qué punto y cuántos kilómetros quedan.
# N-230 y C-28: por sus hitos. Los demás son aproximados (recta entre pueblos × 1,3).
FUERA = [
    ('Lleida', 'N-230', (3759, 17983), 160, 3), ("Esterri d'Àneu", 'C-28', (16134, 17534), 28, 3),
    ('Toulouse', 'A 645', (-10450, -26826), 105, 3), ('Saint-Gaudens', 'D 817', (-12302, -26835), 13, 3),
    ('Arreau', 'D 618', (-13227, 5544), 27, 2), ('Aspet', 'D 618', (-3389, -15492), 13, 2), ('Aspet', 'D 44', (1185, -7338), 20, 2),
    ('Mauléon-Barousse', 'D 925', (-12384, -17323), 5, 2),
]
VERDES = {'Toulouse', 'Saint-Gaudens', 'Lerida', 'Lleida', 'Tarbes'}
POLOS = {'Vielha', 'Bagnères-de-Luchon', 'Montréjeau', 'Saint-Béat', 'Bossòst', 'Baqueira', 'Loures-Barousse'}


STEP = 4.0


def colocar(c):
    c.entradas = []
    nodos_osm(c)
    hitos(c)
    poblaciones(c)
    limites(c)
    J = cruces(c)
    prioridad(c, J)
    rotondas(c)
    destinos(c, J)
    sentido_unico(c, J)
    adelantar(c)
    peligros(c)
    restricciones(c)
    curvas(c)
    pasos(c)
    servicios(c)
    rios_y_puertos(c)
    frontera(c)


def pais(c, k, u):
    return c.red.tags(k, u)['pais']


# ---------- 1. OpenStreetMap ----------
ALIAS = {'R1': 'AB3a', 'R2': 'AB4', 'R3': 'AB6', 'R4': 'AB7', 'R305': 'B3', 'R502': 'B34', 'R500': 'B31', 'R101': 'B1', 'R100': 'B0', 'S13': 'C20a', 'S17': 'C1a', 'S19': 'C6', 'S11': 'C12',
         'P24': 'A15b', 'P23': 'A15a', 'P26': 'A19', 'P22': 'A21', 'P14A': 'A1c', 'P14B': 'A1d', 'P13A': 'A1a', 'P13B': 'A1b', 'P1': 'AB2', 'P2': 'AB1', 'P4': 'AB25', 'P15A': 'A2b', 'P20': 'A13b', 'P21': 'A13a',
         'AB3A': 'AB3a', 'AB4': 'AB4', 'AB6': 'AB6', 'AB2': 'AB2', 'B31': 'B31', 'A15B': 'A15b', 'A15A': 'A15a', 'B3': 'B3', 'B1': 'B1', 'B2A': None}


def codigos(text, c):
    """`ES:P-24,S-810[2 km]` → claves de dibujo. Devuelve una lista por poste (`;` o `,` separan placas del mismo)."""
    out = []
    for part in re.split(r'[;,](?![^\[]*\])', text):
        part = part.strip().split(':')[-1]
        m = re.match(r'([A-Za-z]+)-?(\d+)([a-zA-Z]?)(?:\[(.*)\])?$', part)
        if not m:
            continue
        code, arg = (m[1] + m[2] + m[3]).upper(), m[4]
        if code in ('R301', 'B14') and arg: out.append(f'{c}|B14|{int(number(arg))}')
        elif code in ('R501', 'B33') and arg: out.append(f'{c}|B33|{int(number(arg))}')
        elif code == 'S7' and arg: out.append(f'{c}|C4a|{int(number(arg))}')
        elif code == 'B30' and arg: out.append(f'{c}|B30|{int(number(arg))}')
        elif code in ('M9Z', 'M9') and arg: out.append(f'{c}|M|{arg.upper()}')
        elif code in ('M2', 'S810') and arg: out.append(f'{c}|M|{arg}|f')
        elif ALIAS.get(code): out.append(f'{c}|{ALIAS[code]}')
    return out


def nodos_osm(c):
    signs = [(i, x, z, t) for i, (x, z, t) in c.osm.nodos.items() if 'traffic_sign' in t or t.get('highway') in ('stop', 'give_way', 'speed_camera', 'speed_display', 'bus_stop', 'traffic_signals', 'mini_roundabout')]
    for i, x, z, t in signs:
        w = c.place_node(i)
        if w is None:
            continue
        k, u, on = w
        q = c.red.t[k]
        C = pais(c, k, u)
        ts, hw = t.get('traffic_sign', ''), t.get('highway')
        d = c.sentido(k, u, t, None if on else x, None if on else z)
        if ts.startswith('city_limit') or 'S500' in ts or 'S510' in ts:
            limite_osm(c, i, k, u, d, t, on, x, z)
            if 'B30' in ts and d:
                c.vial(k, u, d, [f'{C}|B30|30'], 'osm', avoid=2)
            continue
        plates, kw = codigos(ts, C), {}
        if hw in ('stop', 'give_way'):
            plates = [f'{C}|AB4' if hw == 'stop' else f'{C}|AB3a']
            d = d or hacia_cruce(c, k, u)
            if t.get('stop') == 'all' or str(t.get('direction')) == 'both':
                d = hacia_cruce(c, k, u)
        elif ts == 'maxspeed' and number(t.get('maxspeed')):
            plates = [f"{C}|B14|{int(number(t['maxspeed']))}"]
        elif 'R301' in ts and number(t.get('maxspeed')):
            plates = [f"{C}|B14|{int(number(t['maxspeed']))}"]
        elif ts == 'variable_message':
            plates, kw = [f'{C}|pmv'], dict(alto=2.3)
        elif ts == 'noexit':
            plates = [f'{C}|C13a']
        elif ts.startswith('E36a['):
            plates = [f"{C}|E36|{ts[5:-1]}"]
        elif hw == 'speed_display':
            plates, kw = [f'{C}|vel'], dict(alto=2.0)
        elif hw == 'bus_stop':
            if q['rango_m'][int(round(u))] < 3: continue
            plates, kw = [f'{C}|C6'], dict(alto=2.2)
        elif hw == 'traffic_signals':
            plates, kw = [f'{C}|sem'], dict(alto=2.2)
        elif hw == 'speed_camera':
            d = d or 1
            p, h, half, y, _ = c.red.at(k, u)
            h = h if d > 0 else h + math.pi
            pos = np.array([x, z]) if not on else p + right(h) * (half + 1.5)
            if c.red.clear(pos) < .8:
                pos = p + right(h) * (half + 1.5)
            c.pon(pos, h, [], 'osm', False, y, solid=CABINA)
            c.cuenta['cabina de radar', C, 'osm'] += 1
            continue
        if not plates:
            continue
        both = [d] if d else [1, -1]
        if hw in ('traffic_signals',) and not d:
            both = [1, -1]
        for e in both:
            code = plates[0].split('|')[1]
            if q['flujo'][int(round(u))] == -e and code not in ('B1', 'B0'):
                continue
            head = q['rumbo'][int(round(u))] + (0 if e > 0 else math.pi)
            p = np.array([x, z])
            urb = bool(q['urbano'][int(round(u))])
            # Nodo fuera de la calzada: su sitio real, si cabe.
            if not on and hw not in ('stop', 'give_way') and not c.libre(p, head, .5, .25):
                if not c.hay(p, head, {code}, 2):
                    c.pon(p, head - .05, plates, 'osm', urb, c.red.at(k, u)[3], **kw)
                continue
            if c.hay(p, head, {code}, 12 if hw != 'bus_stop' else 20):
                continue
            back = 0
            if hw in ('stop', 'give_way') and on:
                # La señal va en la línea o un poco antes; el nodo marca la línea.
                kw['slide'] = 12
            c.vial(k, u - e * back, e, plates, 'osm', avoid=2.5, urb=urb, **kw)
            if 'B3' in code and 'overtak' in str(t) and RANGO.get(c.red.tags(k, u)['clase'], 0) >= 6:
                c.vial(k, u, e, plates, 'osm', lado=-1, avoid=2.5, urb=urb)


def hacia_cruce(c, k, u):
    """Sin etiqueta de sentido: la señal habla a quien va hacia el cruce más próximo."""
    q = c.red.t[k]
    best = None
    for v in c.cruces_de(k):
        if best is None or abs(v - u) < abs(best - u):
            if abs(v - u) > .3:
                best = v
    if best is None:
        best = q['n'] - 1 if u > q['n'] / 2 else 0
    return 1 if best > u else -1


def limite_osm(c, i, k, u, d, t, on, x, z):
    """Señal de población de OSM: la entrada mira hacia fuera del lugar; `end`, hacia dentro."""
    name = t.get('name')
    if not name:
        return
    name = {'Estenos': 'Esténos'}.get(name, name)
    L = [l for l in c.lugares if l[2]['name'] == name or l[2].get('name:oc') == name]
    C = pais(c, k, u)
    p, h, *_ = c.red.at(k, u)
    end = t.get('city_limit') == 'end' or 'S510' in t.get('traffic_sign', '')
    if L:
        g = min(L, key=lambda l: math.hypot(l[0] - p[0], l[1] - p[1]))
        # El rumbo de entrada se mira 60 m más allá, para no engañarse con una curva.
        q = c.red.t[k]
        a, b = c.red.at(k, u + 60 / q['paso'])[0], c.red.at(k, u - 60 / q['paso'])[0]
        inward = 1 if math.hypot(a[0] - g[0], a[1] - g[1]) < math.hypot(b[0] - g[0], b[1] - g[1]) else -1
        d = -inward if end else inward
        oc = g[2].get('name:oc')
    else:
        oc = None
        if not d:
            return
    poner_poblacion(c, k, u, d, name, oc, end, 'osm', t.get('place', 'village'))
    if t.get('traffic_sign:direction') == 'both':
        poner_poblacion(c, k, u, -d, name, oc, True, 'osm')
        c.entradas.append((p, name, True, -d))
    c.entradas.append((p, name, end, d))


def ref_de(c, k, u):
    r = c.red.tags(k, u)['tags'].get('ref', '').split(';')[0].strip()
    return r if re.match(r'^(N|D|A|C|LV)[ -]?\d', r) else None


def poner_poblacion(c, k, u, d, name, oc, end, src, place='village', slide=40):
    C = pais(c, k, u)
    q = c.red.t[k]
    i = min(max(int(round(u)), 0), q['n'] - 1)
    h = q['rumbo'][i] + (0 if d > 0 else math.pi)
    tipo = 'EB20' if end else 'EB10'
    if c.hay(c.red.at(k, u)[0], h, {tipo}, 60):
        return None
    ref = ref_de(c, k, u)
    plates = ([f'FR|cart|{ref}'] if C == 'FR' and ref else []) + [f'{C}|{tipo}|{name}']
    if C == 'FR' and oc:
        oc = re.sub(r'\s*\(.*\)', '', oc)
        if oc.upper() != name.upper():
            plates.append(f"FR|{'fin_occ' if end else 'occ'}|{oc}")
    return c.vial(k, u, d, plates, src, slide=slide, urb=False, avoid=7)


# ---------- 2. hitos ----------
def puntos_ign():
    """Puntos de referencia de las carreteras francesas (BD TOPO, IGN); se bajan la primera vez."""
    f = WORK / 'senales' / 'point_de_repere.json'
    if not f.exists():
        import requests
        r = requests.get('https://data.geopf.fr/wfs/ows', timeout=120, params=dict(
            SERVICE='WFS', VERSION='2.0.0', REQUEST='GetFeature', TYPENAMES='BDTOPO_V3:point_de_repere', SRSNAME='EPSG:4326',
            OUTPUTFORMAT='application/json', COUNT=5000, BBOX='42.66,0.53,43.10,1.00,urn:ogc:def:crs:EPSG::4326'))
        r.raise_for_status()
        if not r.json()['features']:
            raise RuntimeError('la BD TOPO no devuelve puntos de referencia')
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(r.text)
    return json.loads(f.read_text())['features']


def hitos(c):
    """Kilómetros: OSM en Aran; puntos de referencia de la BD TOPO en Francia."""
    for i, (x, z, t) in c.osm.nodos.items():
        if t.get('highway') != 'milestone' or not number(t.get('distance')) and t.get('distance') != '0' or 'Camino' in t.get('ref', ''):
            continue
        w = c.place_node(i)
        if not w:
            continue
        k, u, on = w
        ref = t.get('ref') or ref_de(c, k, u)
        if not ref or pais(c, k, u) != 'ES':
            continue
        d = c.sentido(k, u, t) or 1
        c.vial(k, u, d, [f"ES|hito|{ref}|{t['distance']}"], 'osm', alto=.5, both=True, urb=False, avoid=3, slide=20)
    for q in puntos_ign():
        p = q['properties']
        if p['type_de_pr'] != 'PR' or not str(p['numero']).isdigit() or p['route'][0] not in 'ND':
            continue
        x, z = map(float, ll_to_local(*q['geometry']['coordinates'][:2]))
        if not shapely.contains_xy(AREA_L, x, z):
            continue
        ref = re.sub(r'^([ND])', r'\1 ', p['route'])
        near = c.red.nearest(x, z, 25, 4)
        if not near or pais(c, *near[:2]) != 'FR':
            continue
        col = BORNE_R if ref[0] == 'N' else BORNE_Y
        h = c.red.at(*near[:2])[1]
        if c.hay(np.array([x, z]), h, {'hito'}, 150) or c.hay(np.array([x, z]), h + math.pi, {'hito'}, 150):
            continue
        c.vial(near[0], near[1], 1, [f"FR|hito|{ref}|{p['numero']}"], 'bdtopo', alto=0, both=True, urb=False, avoid=3, slide=20, solid=col)


# ---------- 3. poblaciones ----------
def poblaciones(c):
    """Entrada y salida donde una carretera cruza el contorno edificado, si OSM no las tiene ya."""
    for k, q in enumerate(c.red.t):
        if q['rango'] < 4 or q['cerrado']:
            continue
        s = q['sitio']
        R = runs(s)
        for n, (a, b, v) in enumerate(R):
            if v < 0:
                continue
            x, z, t, C = c.sitios[v]
            name, place = t['name'].split(' / ')[0], t['place']
            if (b - a) * q['paso'] < 90:
                continue
            for d, i, edge in ((1, a, n > 0), (-1, b - 1, n < len(R) - 1)):
                if not edge or q['rango_m'][i] < 4 or q['tunel'][i]:
                    continue
                other = R[n - 1][2] if d > 0 else R[n + 1][2]
                same = other >= 0
                # Dos núcleos pegados: en Aran OSM ya los tiene; en Francia basta la entrada del siguiente, si los dos son pueblos.
                if same and (C == 'ES' or q['rango_m'][i] < 5 or place == 'hamlet' or c.sitios[other][2]['place'] == 'hamlet'
                             or min(b - a, R[n - 1][1] - R[n - 1][0] if d > 0 else R[n + 1][1] - R[n + 1][0]) * q['paso'] < 300):
                    continue
                p, h, *_ = c.red.at(k, i)
                hd = h + (0 if d > 0 else math.pi)
                known = lambda end: any(e[1] == name and e[2] == end and math.hypot(*(e[0] - p)) < 450 for e in c.entradas)
                hamlet = C == 'FR' and place == 'hamlet'
                if hamlet:
                    # Un caserío francés no es «agglomération»: panel E31.
                    if not same and q['rango_m'][i] >= 5 and not c.hay(p, hd, {'E31'}, 300):
                        c.vial(k, i, d, [f'FR|E31|{name}'], 'supuesta', slide=40, urb=False)
                    continue
                if not known(False):
                    poner_poblacion(c, k, i, d, name, t.get('name:oc'), False, 'supuesta')
                if not known(True) and not (same and C == 'FR'):
                    # Si OSM sitúa la entrada, el final va enfrente de ella; si esa entrada es de otra calle, no se pone.
                    e = min((e for e in c.entradas if e[1] == name and not e[2] and math.hypot(*(e[0] - p)) < 450),
                            key=lambda e: math.hypot(*(e[0] - p)), default=None)
                    j = i
                    if e is not None:
                        far = np.hypot(q['x'] - e[0][0], q['z'] - e[0][1])
                        j = int(far.argmin())
                        if far[j] > 15:
                            continue
                    poner_poblacion(c, k, j, -d, name, t.get('name:oc'), True, 'supuesta')


# ---------- 4. velocidad ----------
def limites(c):
    """Un disco donde cambia el límite para cada sentido. La entrada de población ya dice 50; su salida, el límite general."""
    V = lambda C, v, z: f'{C}|B30|{v}' if z else f'{C}|B14|{v}'
    for k, q in enumerate(c.red.t):
        if q['rango'] < 3 or q['cerrado'] or q['n'] * q['paso'] < 80:
            continue
        for d in (1, -1):
            o = slice(None, None, d)
            vel, said, zone = q['vel'][d][o], q['dicho'][d][o], q['zona30'][o]
            key = vel * 2 + zone
            R = [r for r in runs(key)]
            idx = np.arange(q['n'])[o]
            for (a0, b0, v0), (a, b, v) in zip(R[:-1], R[1:]):
                i = idx[a]
                if q['flujo'][i] == -d or q['rango_m'][i] < 3 or (b - a) * q['paso'] < 60:
                    continue
                C = pais(c, k, i)
                old, new, z0, z1 = int(vel[b0 - 1]), int(vel[a]), zone[b0 - 1], zone[a]
                if not said[a] and not said[b0 - 1]:
                    continue
                p, h, *_ = c.red.at(k, i)
                hd = h + (0 if d > 0 else math.pi)
                near = lambda t, r: c.hay(p, hd, t, r)
                if z1:
                    sign = [V(C, new, True)]
                elif z0 and q['urbano'][i]:
                    sign = [f'{C}|B51|{old}']
                elif new == old:
                    continue
                elif new == 50 and near({'EB10'}, 160) or new == RURAL[C] and near({'EB20'}, 160):
                    continue
                elif new < 20 or new > 110:
                    continue
                elif new == RURAL[C] and not q['urbano'][i]:
                    sign = [f'{C}|B33|{old}'] if old < new else [V(C, new, False)]
                else:
                    sign = [V(C, new, False)]
                t = sign[0].split('|')[1]
                if near({t}, 220 if t != 'B30' else 60) or c.hay(p, hd, {'B14', 'B30', 'B33'}, 45):
                    continue
                c.vial(k, i, d, sign, 'osm' if said[a] else 'supuesta', slide=24)
            # Recuerdo cada 1,5 km en carreteras principales.
            if q['rango'] >= 6:
                for a, b, v in R:
                    L = (b - a) * q['paso']
                    for m in range(1, int(L // 1500) + (L % 1500 > 700)):
                        i = idx[int(a + m * 1500 / q['paso'])]
                        C, new = pais(c, k, i), int(vel[int(a + m * 1500 / q['paso'])])
                        if not said[a] or new == RURAL[C] or new == 50 and q['urbano'][i] or q['flujo'][i] == -d or new > 110:
                            continue
                        p, h, *_ = c.red.at(k, i)
                        if not c.hay(p, h + (0 if d > 0 else math.pi), {'B14'}, 400):
                            c.vial(k, i, d, [f'{C}|B14|{new}'] + (['FR|M|RAPPEL'] if C == 'FR' else []), 'supuesta', slide=40)


# ---------- 5. cruces ----------
class Brazo:
    """Rama de un cruce: tramo, muestra, sentido de salida, rumbo de salida, rango y vía."""
    __slots__ = ('k', 'u', 'd', 'h', 'rango', 'v', 'half', 'sale', 'entra', 'largo', 'ref', 'urb')

    def __init__(self, c, k, u, d):
        q = c.red.t[k]
        m = 3.0
        i = int(round(min(max(u + d * m, 0), q['n'] - 1)))
        self.k, self.u, self.d = k, u, d
        a, b = c.red.at(k, u + d * 1.5)[0], c.red.at(k, u + d * 4.5)[0]
        v = b - a
        self.h = math.atan2(-v[1], v[0]) if np.hypot(*v) > .5 else q['rumbo'][i] + (0 if d > 0 else math.pi)
        self.rango, self.v, self.half = int(q['rango_m'][i]), c.red.v[q['via'][i]], float(q['medio'][i])
        f = q['flujo'][i]
        self.sale, self.entra = f in (0, d), f in (0, -d)
        self.largo = ((q['n'] - 1 - u) if d > 0 else u) * q['paso']
        self.ref = self.v['tags'].get('ref', '').split(';')[0] or None
        self.urb = bool(q['urbano'][i])


def cruces(c):
    """Nudos con tres brazos o más, fuera de las glorietas."""
    out = []
    for node, L in c.red.n.items():
        if len(L) < 2 or any(c.red.t[k]['cerrado'] for k, _ in L):
            continue
        arms = []
        for k, u in L:
            n = c.red.t[k]['n']
            if u > .6: arms.append(Brazo(c, k, u, -1))
            if u < n - 1.6: arms.append(Brazo(c, k, u, 1))
        arms = [a for a in arms if a.largo > 6]
        if len(arms) >= 3:
            out.append((node, c.red.at(*L[0])[0], arms))
    return out


def prioridad(c, J):
    """STOP o ceda en la vía menor que entra en una carretera, si OSM no dice nada; y prioridad en la principal."""
    marks = [(x, z) for x, z, t in c.osm.nodos.values() if t.get('highway') in ('stop', 'give_way', 'traffic_signals')]
    from scipy.spatial import cKDTree
    M = cKDTree(marks)
    for node, p, arms in J:
        top = max(a.rango for a in arms)
        if top < 5:
            continue
        main = [a for a in arms if a.rango == top]
        if len(main) == 1:
            continue
        minor = [a for a in arms if a.rango < top]
        if not minor and len(arms) == 3 and top < 7:
            # Tres ramas iguales: cede la que llega de lado.
            dev = [min(abs(abs(angle(a.h - b.h)) - math.pi) for b in arms if b is not a) for a in arms]
            stem = int(np.argmax(dev))
            if dev[stem] > .7:
                minor = [arms[stem]]
                main = [a for a in arms if a is not minor[0]]
        for a in minor:
            if a.rango < (3 if top >= 6 or a.urb else 4) or not a.entra or a.v['enlace'] and a.largo < 40:
                continue
            i = a.u + a.d * (max(m.half for m in main) + 2.5) / c.red.t[a.k]['paso']
            q, h, *_ = c.red.at(a.k, i)
            hd = a.h + math.pi
            if len(M.query_ball_point(q, 22)) or c.hay(q, hd, {'AB4', 'AB3a'}, 30):
                continue
            C = a.v['pais']
            stop = top >= 6 and not a.v['enlace']
            c.vial(a.k, i, -a.d, [f"{C}|{'AB4' if stop else 'AB3a'}"], 'supuesta', slide=8, avoid=3, back=False)
            # Aviso en la principal, fuera de poblado: 150 m antes.
            if top >= 6 and a.rango >= 4 and not a.urb:
                for m in main:
                    if not m.entra or m.urb or m.largo < 170:
                        continue
                    j = m.u + m.d * 150 / c.red.t[m.k]['paso']
                    w, g, *_ = c.red.at(m.k, j)
                    if not c.hay(w, g + (0 if m.d < 0 else math.pi), {'AB2', 'AB6', 'AB1'}, 500):
                        c.vial(m.k, j, -m.d, [f"{m.v['pais']}|AB2"], 'supuesta', slide=40)
            # Balizas J3 en las dos esquinas del cruce (Francia, fuera de poblado).
            if C == 'FR' and not a.urb and a.rango >= 4:
                for lado in (1, -1):
                    s = a.half + 1.6
                    w = p + vec(a.h) * (max(m.half for m in main) + 1.3) + right(a.h) * lado * s
                    if c.red.clear(w) > .6 and not c.libre(w, a.h, .2, .5) and not c.vecinos(w, 2.5):
                        c.pon(w, a.h, [], 'supuesta', False, c.red.at(a.k, a.u)[3], solid=J3)
                        c.cuenta['baliza J3', 'FR', 'supuesta'] += 1
    # Carácter prioritario: a la salida de cada población y cada 5 km en nacionales y departamentales principales.
    for k, q in enumerate(c.red.t):
        if q['rango'] < 6 or q['cerrado']:
            continue
        for d in (1, -1):
            o = np.arange(q['n'])[::d]
            last = -9e9
            for n, i in enumerate(o):
                if q['rango_m'][i] < 6 or q['urbano'][i] or q['flujo'][i] == -d or c.red.v[q['via'][i]]['clase'] == 'motorway' or c.red.v[q['via'][i]]['enlace']:
                    continue
                s = n * q['paso']
                if s - last > 5000 and s > 60:
                    if c.vial(k, i, d, [f'{pais(c, k, i)}|AB6'], 'supuesta', slide=60):
                        last = s


def rotondas(c):
    """Glorietas: ceda en cada entrada, aviso a 150 m (campo) y flecha o disco en el anillo central."""
    for k, q in enumerate(c.red.t):
        if not q['cerrado']:
            continue
        ctr = np.array([q['x'].mean(), q['z'].mean()])
        rad = float(np.hypot(q['x'] - ctr[0], q['z'] - ctr[1]).mean())
        for node, L in c.red.n.items():
            ring = [u for a, u in L if a == k]
            if not ring:
                continue
            for a, u in L:
                if a == k or c.red.t[a]['cerrado']:
                    continue
                n = c.red.t[a]['n']
                for d in ([1] if u < 1 else [-1] if u > n - 2 else [1, -1]):
                    b = Brazo(c, a, u, d)
                    if not b.entra or b.rango < 3:
                        continue
                    C, paso = b.v['pais'], c.red.t[a]['paso']
                    i = u + d * (q['medio'][0] + 2) / paso
                    p, h, *_ = c.red.at(a, i)
                    hd = h + (0 if d < 0 else math.pi)
                    if not c.hay(p, hd, {'AB3a', 'AB4'}, 28):
                        c.vial(a, i, -d, [f'{C}|AB3a'], 'supuesta', slide=8, avoid=3, back=False)
                    if rad > 6:
                        # En la isla, frente a quien entra.
                        w = ctr + (c.red.at(a, u)[0] - ctr) / rad * (rad - q['medio'][0] - 1.4)
                        hw = math.atan2(-(ctr - w)[1], (ctr - w)[0])
                        if not c.hay(w, hw, {'B21', 'J4'}, 5) and c.red.clear(w) > .4:
                            c.pon(w, hw, [f'{C}|B21'], 'supuesta', True, c.red.at(a, u)[3], alto=1.0)
                    if b.rango >= 5 and b.largo > 120:
                        m = 150 if not b.urb else 60
                        j = u + d * min(m, b.largo * .8) / paso
                        w, g, *_ = c.red.at(a, j)
                        if not c.hay(w, g + (0 if d < 0 else math.pi), {'AB25'}, 250):
                            c.vial(a, j, -d, [f'{C}|AB25'], 'supuesta', slide=40)


# ---------- 6. destinos ----------
class Grafo:
    """Red de nudos para saber qué población hay detrás de cada rama y a cuánto."""

    def __init__(self, c):
        self.c = c
        ids = {}
        self.at = collections.defaultdict(list)
        for node, L in c.red.n.items():
            keep = len(L) > 1 or any(u < .01 or u > c.red.t[k]['n'] - 1.01 for k, u in L)
            if keep:
                ids[node] = len(ids)
                for k, u in L:
                    self.at[k].append((u, ids[node]))
        self.ids = ids
        self.extra = len(ids)
        E = []
        for k, L in self.at.items():
            q = c.red.t[k]
            L.sort()
            pairs = list(zip(L[:-1], L[1:])) + ([((L[-1][0] - q['n'] + 1, L[-1][1]), L[0])] if q['cerrado'] and len(L) > 1 else [])
            for (a, i), (b, j) in pairs:
                m = (b - a) * q['paso']
                r = q['rango_m'][int(min(max((a + b) / 2, 0), q['n'] - 1))]
                E.append((i, j, max(m, .1), max(m, .1) / {9: 30, 8: 25, 7: 22, 6: 17, 5: 14, 4: 9, 3: 6, 2: 4}.get(r, 2.5)))
        self.P = np.zeros((len(ids), 2))
        for node, i in ids.items():
            self.P[i] = c.red.at(*c.red.n[node][0])[0]
        self.places = []
        for x, z, t in c.lugares:
            C = c.pais((x, z))
            imp = 3 if t['name'] in POLOS else 2 if t['place'] in ('village', 'town') or C == 'ES' else 1
            j = self.near(x, z, 4 if imp > 1 else 2)
            if j is not None:
                self.places.append((t['name'].split(' / ')[0], j, 0.0, imp, C))
        for name, ref, (x, z), km, imp in FUERA:
            j = self.near(x, z, 5)
            if j is not None:
                self.places.append((name, j, km * 1000.0, imp, 'ES' if name in ('Lleida', "Esterri d'Àneu") else 'FR'))
        e = np.array(E)
        n = len(ids)
        best = {}
        for i, j, m, s in E:
            key = (min(i, j), max(i, j))
            if key not in best or s < best[key][1]:
                best[key] = (m, s)
        ij = np.array(list(best)); w = np.array([v[1] for v in best.values()])
        self.len = {k: v[0] for k, v in best.items()}
        G = coo_matrix((w, (ij[:, 0], ij[:, 1])), (n, n)).tocsr()
        self.cost, self.pred = dijkstra(G, directed=False, indices=[p[1] for p in self.places], return_predecessors=True)
        self.dist = np.full(self.cost.shape, np.inf)
        for a in range(len(self.places)):
            d, pr = self.dist[a], self.pred[a]
            for i in np.argsort(self.cost[a]):
                if not np.isfinite(self.cost[a, i]): break
                d[i] = 0 if pr[i] < 0 else d[pr[i]] + self.len[(min(i, pr[i]), max(i, pr[i]))]

    def near(self, x, z, rank):
        d = np.hypot(self.P[:, 0] - x, self.P[:, 1] - z)
        for i in np.argsort(d)[:40]:
            if d[i] > 900: break
            if any(self.c.red.t[k]['rango'] >= rank for k, L in ((k, None) for k, u in self._arms(i))):
                return int(i)
        return None

    def _arms(self, i):
        if not hasattr(self, 'rev'):
            self.rev = {v: k for k, v in self.ids.items()}
        return self.c.red.n[self.rev[i]]

    def next(self, k, u, d):
        """Nudo siguiente al salir por el tramo `k`."""
        L = self.at[k]
        if d > 0:
            r = [n for v, n in L if v > u + .01]
            return r[0] if r else (L[0][1] if self.c.red.t[k]['cerrado'] else None)
        r = [n for v, n in L if v < u - .01]
        return r[-1] if r else None

    def por(self, node, k, u, d):
        """Destinos cuyo mejor camino desde el nudo sale por esa rama: [(nombre, metros, importancia, país)]."""
        i, j = self.ids[node], self.next(k, u, d)
        if j is None:
            return []
        out = []
        for a, (name, at, more, imp, C) in enumerate(self.places):
            if self.pred[a, i] == j and np.isfinite(self.dist[a, i]):
                out.append((name, self.dist[a, i] + more, imp, C))
        return sorted(out, key=lambda q: q[1])


def km(m):
    """Distancia como en los carteles: kilómetros enteros, con medio por debajo de 2."""
    v = m / 1000
    return None if v < .45 else ('0,5' if v < .75 else '1' if v < 1.25 else '1,5' if v < 1.75 else str(round(v)))


NOMBRE_FR = {'Lleida': 'Lerida', 'Lérida': 'Lerida', 'Vielha': 'Vielha', 'Saint-Béat-Lez': 'Saint-Béat-Lez'}


def rotulos(c, g, node, a, C, most=2):
    """Destinos de una rama: los de las etiquetas `destination*` de OSM o, si no hay, los de la red."""
    t, q = a.v['tags'], c.red.t[a.k]
    i = int(round(min(max(a.u + a.d * 3, 0), q['n'] - 1)))
    way = 'forward' if (a.d > 0) != bool(q['inverso'][i]) else 'backward'
    text = t.get(f'destination:{way}') or (t.get('destination') if a.v['sentido'] else None)
    net = g.por(node, a.k, a.u, a.d)
    if text:
        known = {n.lower(): (m, imp) for n, m, imp, _ in net}
        out = []
        for name in re.split(r'[;,]', text)[:3]:
            name = name.strip()
            if not name or re.match(r'^A ?\d', name) or len(name) > 30:
                continue
            m = known.get(name.lower()) or known.get({'luchon': 'bagnères-de-luchon', 'saint-béat-lez': 'saint-béat', 'baquèira': 'baqueira', 'lerida': 'lleida', 'lérida': 'lleida', 'saint béat': 'saint-béat'}.get(name.lower(), ''))
            out.append((name, km(m[0]) if m else None, 'osm'))
        return out
    far = [q for q in net if q[1] > 350]
    if not far:
        return []
    first = next((q for q in far if q[2] >= 2), None) or far[0]
    if first[1] > 15000 and a.rango < 6:
        return []
    out = [first]
    if far[0] is not first and far[0][1] < first[1] * .6 and a.rango <= 5:
        out = [far[0], first][:most]
    pole = next((q for q in far if q[2] == 3 and q not in out), None)
    if pole and a.rango >= 5 and len(out) < most:
        out.append(pole)
    return [(NOMBRE_FR.get(n, n) if C == 'FR' else n, km(m), 'red') for n, m, *_ in out]


def clase_destino(c, C, name, g):
    if C != 'FR':
        return 'b'
    if name in VERDES:
        return 'v'
    place = next((t['place'] for _, _, t in c.lugares if t['name'] == name), 'village')
    return 'l' if place == 'hamlet' and c.pais(next((x, z) for x, z, t in c.lugares if t['name'] == name)) == 'FR' else 'b'


def flechas(c, C, groups):
    """Grupo de flechas con ancho común. `groups`: [(lado, rótulos)]."""
    rows = []
    for side, L in groups:
        for name, dist, src in L:
            rows.append((name, dist or '', side, clase_destino(c, C, name, None)))
    if not rows:
        return []
    # Un grupo no mezcla flechas con y sin distancia.
    if any(not r[1] for r in rows):
        rows = [(n, '', s, k) for n, _, s, k in rows]
    seen, out = set(), []
    for r in rows:
        if (r[0], r[2]) not in seen:
            seen.add((r[0], r[2])); out.append(r)
    w = math.ceil(max(flag_width(C, n, d, k) for n, d, _, k in out) * 10) / 10
    w = max(w, .9)
    return [f'{C}|D21|{n}|{d}|{s}|{k}|{w:.1f}' for n, d, s, k in out[:5]]


def destinos(c, J):
    """Flechas de posición en los cruces de carretera: en la esquina, frente a quien llega y delante de la rama señalada."""
    g = c.grafo = Grafo(c)
    for node, p, arms in J:
        if node not in g.ids:
            continue
        road = [a for a in arms if a.rango >= 4]
        if len(road) < 3 or max(a.rango for a in road) < 5:
            continue
        named = [a for a in road if a.sale]
        labels = {id(a): rotulos(c, g, node, a, a.v['pais']) for a in named}
        big = max(a.half for a in road if a.rango == max(b.rango for b in road))
        for m in road:
            if not m.entra or m.rango < 4 or m.v['enlace'] and m.largo < 30:
                continue
            hin = m.h + math.pi
            C = m.v['pais']
            side = {'d': [], 'i': [], 'f': []}
            for a in named:
                if a is m or not labels[id(a)]:
                    continue
                t = angle(a.h - hin)
                side['f' if abs(t) < .6 else 'i' if t > 0 else 'd'].append(a)
            if not side['d'] and not side['i']:
                continue
            src = lambda A: 'osm' if all(x[2] == 'osm' for a in A for x in labels[id(a)]) else 'supuesta'
            fwd, r = vec(hin), right(hin)
            y = c.red.at(m.k, m.u)[3]
            if not any(abs(angle(a.h - hin)) < .6 for a in arms if a is not m):
                # Llega de lado: un solo grupo enfrente.
                P = flechas(c, C, [('i', x) for a in side['i'] for x in [labels[id(a)]]] + [('d', x) for a in side['d'] for x in [labels[id(a)]]])
                if P:
                    buscar(c, p, fwd, r, [(big + 1.4, 0), (big + 2.4, 0), (big + 1.4, 3), (big + 1.4, -3), (big + 3.5, 0), (big + 2, 5)], hin, P, src(side['i'] + side['d']), m.urb, y)
                continue
            for s, sg in (('d', 1), ('i', -1)):
                for a in side[s][:1]:
                    if a.rango < 4:
                        continue
                    P = flechas(c, C, [(s, labels[id(a)])])
                    if not P:
                        continue
                    # Esquina de salida: más allá de la rama, fuera de la calzada que sigue.
                    ahead = a.half + 1.0
                    buscar(c, p, fwd, r, [(ahead + f, sg * (big + .8 + o)) for f, o in ((0, .8), (1.5, 1), (3, .8), (5, 1), (1.5, 3), (4, 3), (8, 1))], hin, P, src([a]), m.urb, y)
        presenal(c, g, node, p, road, labels)
    for k, q in enumerate(c.red.t):
        if q['cerrado']:
            glorieta_destinos(c, g, k, q)


def buscar(c, p, fwd, r, spots, h, plates, src, urb, y, alto=None):
    from senales_dibujo import tamano
    w = max(tamano(x, urb)[0] for x in plates)
    for f, o in spots:
        o = o + math.copysign(w / 2, o) if o else 0
        q = p + fwd * f + r * o
        if any(math.hypot(*(s['p'] - q)) < (w / 2 + .8 if s['tipos'] != {'solido'} else 1) for s in c.vecinos(q, 4)):
            continue
        if c.libre(q, h, w, .35) is None:
            return c.pon(q, h, plates, src, urb, y, alto)
    c.fallos['D21', 'no cabe'] += 1
    return None


def presenal(c, g, node, p, road, labels):
    """Preseñalización por renglones 120-150 m antes de un cruce entre carreteras de la red principal, fuera de poblado."""
    if sorted(a.rango for a in road)[-3] < 5 or max(a.rango for a in road) < 6:
        return
    for m in road:
        if not m.entra or m.rango < 6 or m.urb or m.largo < 200:
            continue
        hin, rows = m.h + math.pi, []
        for a in road:
            if a is m or not labels.get(id(a)):
                continue
            t = angle(a.h - hin)
            ang = 90 if abs(t) < .6 else 180 if t > 0 else 0
            for name, _, src in labels[id(a)][:2]:
                rows.append((ang, clase_destino(c, m.v['pais'], name, g), name, src))
        if len({r[0] for r in rows}) < 2:
            continue
        rows.sort(key=lambda r: {90: 0, 180: 1, 0: 2}[r[0]])
        j = m.u + m.d * 140 / c.red.t[m.k]['paso']
        q, h, *_ = c.red.at(m.k, j)
        if c.hay(q, h + (0 if m.d < 0 else math.pi), {'D43', 'D42'}, 120):
            continue
        C = m.v['pais']
        c.vial(m.k, j, -m.d, [f"{C}|D43|" + '^'.join(f'{a}~{k}~{n}' for a, k, n, _ in rows[:5])], 'osm' if all(r[3] == 'osm' for r in rows) else 'supuesta', slide=48, avoid=12)


def glorieta_destinos(c, g, k, q):
    """Flecha en cada salida y croquis antes de cada entrada principal."""
    ctr = np.array([q['x'].mean(), q['z'].mean()])
    exits = []
    for node, L in c.red.n.items():
        ring = [u for a, u in L if a == k]
        if not ring or node not in g.ids:
            continue
        for a, u in L:
            if a == k or c.red.t[a]['cerrado']:
                continue
            n = c.red.t[a]['n']
            for d in ([1] if u < 1 else [-1] if u > n - 2 else [1, -1]):
                b = Brazo(c, a, u, d)
                p = c.red.at(k, ring[0])[0]
                out = p - ctr
                exits.append((math.atan2(-out[1], out[0]), b, p, node))
    exits.sort(key=lambda e: e[0])
    lab = [(a, b, p, rotulos(c, g, node, b, b.v['pais'])) for a, b, p, node in exits if b.sale and b.rango >= 4]
    lab = [e for e in lab if e[3]]
    if len(lab) < 2 or max(e[1].rango for e in lab) < 5:
        return
    C = lab[0][1].v['pais']
    for a, b, p, L in lab:
        P = flechas(c, C, [('d', L)])
        # Quien circula por el anillo (a izquierdas) llega con el rumbo de la tangente; la flecha va pasada la salida.
        h = a + math.pi / 2
        src = 'osm' if all(x[2] == 'osm' for x in L) else 'supuesta'
        buscar(c, p, vec(h), right(h), [(b.half + f, q['medio'][0] + o) for f, o in ((1.2, 1), (2.5, 1.5), (4, 2), (5.5, 2.5), (3, 4), (6, 5))], h, P, src, b.urb, c.red.at(b.k, b.u)[3], alto=1.2 if C == 'ES' else 1.0)
    def rumbo_ramal(b):
        """Rumbo del ramal visto desde el centro, a 20 m: el enganche al anillo de una calzada desdoblada engaña."""
        t = c.red.t[b.k]
        f = c.red.at(b.k, min(max(b.u + b.d * 20 / t['paso'], 0), t['n'] - 1))[0] - ctr
        return math.atan2(-f[1], f[0])
    for _, b, p, node in exits:
        a = rumbo_ramal(b)
        if not b.entra or b.rango < 5 or b.largo < 90:
            continue
        arms, seen = [], set()
        for _, b2, p2, L in sorted(lab, key=lambda e: -e[1].rango):
            a2 = rumbo_ramal(b2)
            # Ni el ramal por el que se llega ni su otra calzada.
            if abs(angle(a2 - a)) < .5 or L[0][0] in seen:
                continue
            seen.add(L[0][0])
            t = angle(a2 - (a + math.pi))  # 0 = de frente, positivo a la izquierda
            arms.append((int(round(-math.degrees(t))), clase_destino(c, C, L[0][0], g), L[0][0], L[0][2]))
        if len(arms) < 2:
            continue
        m = 150 if not b.urb else 70
        if b.largo < m + 20:
            m = int(b.largo * .7) // 10 * 10
        j = b.u + b.d * (m + 12) / c.red.t[b.k]['paso']
        q2, h, *_ = c.red.at(b.k, j)
        if c.hay(q2, h + (0 if b.d < 0 else math.pi), {'D42'}, 200):
            continue
        # Ángulos de 15 en 15: menos dibujos distintos y croquis más limpio.
        arms = sorted({(int(round(t / 15)) * 15, kd, n) for t, kd, n, _ in arms})
        c.vial(b.k, j, -b.d, [f'{C}|D42|{m} m|' + '^'.join(f'{t}~{kd}~{n}' for t, kd, n in arms[:5])], 'supuesta', slide=40, avoid=9)


# ---------- 7. sentido único ----------
def sentido_unico(c, J):
    """Flecha en la boca de una calle de sentido único y prohibida la entrada en la salida."""
    for node, p, arms in J:
        for a in arms:
            if a.v['sentido'] == 0 or a.rango < 2 or a.largo < 45 or a.v['enlace'] or a.v['rotonda'] or a.rango >= 6 or c.red.t[a.k]['cerrado']:
                continue
            # Si enfrente sigue la misma calle con el mismo sentido, no hace falta repetir.
            if any(b is not a and b.v['sentido'] and abs(abs(angle(a.h - b.h)) - math.pi) < .5 and b.sale != a.sale for b in arms):
                continue
            C, paso = a.v['pais'], c.red.t[a.k]['paso']
            if sum(b.entra for b in arms if b is not a) == 0:
                continue
            i = a.u + a.d * (max(b.half for b in arms if b is not a) + 3) / paso
            w, h, *_ = c.red.at(a.k, i)
            t = 'C12' if a.sale else 'B1'
            if not c.hay(w, a.h, {t}, 12):
                c.vial(a.k, i, a.d, [f'{C}|{t}'], 'osm', slide=8, back=False, avoid=3)


# ---------- 8. adelantamiento, peligros y restricciones por vía ----------
def por_tramo(c, test, gap, short, rank=4):
    """Trozos seguidos en que se cumple `test(etiquetas, adelante)`: (tramo, sentido, principio, fin, valor)."""
    from senales_base import runs_fill
    for k, q in enumerate(c.red.t):
        if q['rango'] < rank or q['cerrado']:
            continue
        for d in (1, -1):
            val = np.empty(q['n'], object)
            for w in np.unique(q['via']):
                m = q['via'] == w
                for inv in (False, True):
                    val[m & (q['inverso'] == inv)] = test(c.red.v[w]['tags'], 'forward' if (d > 0) != inv else 'backward')
            on = np.array([v is not None for v in val])
            if not on.any():
                continue
            on = runs_fill(on, int(gap / q['paso']), int(short / q['paso']))
            idx = np.arange(q['n'])[::d]
            for a, b, v in runs(on[::d]):
                if v and q['flujo'][idx[a]] != -d:
                    yield k, d, int(idx[a]), int(idx[b - 1]), next(x for x in val[::d][a:b] if x is not None), (b - a) * q['paso'], a > 0, b < q['n']


def adelantar(c):
    for k, d, a, b, v, L, pre, post in por_tramo(c, lambda t, w: True if t.get(f'overtaking:{w}', t.get('overtaking')) == 'no' else None, 160, 120, 5):
        C = pais(c, k, a)
        p, h, *_ = c.red.at(k, a)
        if not c.hay(p, h + (0 if d > 0 else math.pi), {'B3'}, 250):
            c.vial(k, a + d * 2, d, [f'{C}|B3'], 'osm', slide=32)
        p, h, *_ = c.red.at(k, b)
        if post and not c.hay(p, h + (0 if d > 0 else math.pi), {'B34', 'B31'}, 250):
            c.vial(k, b, d, [f'{C}|B34'], 'osm', slide=32)


def peligros(c):
    def extent(C, L):
        return [] if L < 900 else [f"{C}|M|{str(round(L / 1000, 1 if L < 2000 else None)).replace('.', ',').replace(',0', '')} km|f"]
    for key, sign in (('deer', 'A15b'), ('animal', 'A15b'), ('cow', 'A15a'), ('cattle', 'A15a'), ('rock', 'A19')):
        def test(t, w):
            s = t.get('hazard', '') + ' ' + t.get('hazard:animal', '').replace('moose', 'deer')
            return True if key in s and not (key == 'animal' and ('cow' in s or 'deer' in s)) else None
        for k, d, a, b, v, L, pre, post in por_tramo(c, test, 250, 100, 4):
            C = pais(c, k, a)
            p, h, *_ = c.red.at(k, a)
            if not c.hay(p, h + (0 if d > 0 else math.pi), {sign}, 1200):
                c.vial(k, a + d * 3, d, [f'{C}|{sign}'] + extent(C, L), 'osm', slide=60)
    # Pendiente: 9 % o más de media en 400 m seguidos de carretera; solo la bajada.
    for k, q in enumerate(c.red.t):
        if q['rango'] < 5 or q['cerrado'] or q['n'] * q['paso'] < 450:
            continue
        g = gaussian_filter1d(q['pendiente'], 25, mode='nearest')
        for d in (1, -1):
            steep = (-g * d)[::d] > .088
            idx = np.arange(q['n'])[::d]
            for a, b, v in runs(steep):
                L = (b - a) * q['paso']
                if not v or L < 400:
                    continue
                i = idx[a]
                C = pais(c, k, i)
                p, h, *_ = c.red.at(k, i)
                pct = int(round(float((-g * d)[::d][a:b].mean()) * 100))
                if not q['urbano'][i] and not c.hay(p, h + (0 if d > 0 else math.pi), {'A16'}, 2500):
                    c.vial(k, i, d, [f'{C}|A16|{pct}|b'] + extent(C, L), 'supuesta', slide=60)


def restricciones(c):
    """Peso, altura y anchura, en la boca del trozo limitado; zonas de encuentro; túneles."""
    for key, sign, unit in (('maxweight', 'B13', 't'), ('maxweightrating', 'B13', 't'), ('maxheight', 'B12', 'm'), ('maxwidth', 'B11', 'm')):
        def test(t, w):
            v = number(t.get(key, ''))
            return None if v is None or t.get(key + ':signed') == 'no' or v > 40 else v
        for k, d, a, b, v, L, pre, post in por_tramo(c, test, 60, 1, 3):
            C = pais(c, k, a)
            p, h, *_ = c.red.at(k, a)
            text = f'{v:g}'.replace('.', ',') + (' ' if C == 'ES' else '') + unit
            if not c.hay(p, h + (0 if d > 0 else math.pi), {sign}, 60):
                c.vial(k, a, d, [f'{C}|{sign}|{text}'], 'osm', slide=20)
    for k, d, a, b, v, L, pre, post in por_tramo(c, lambda t, w: True if t.get('highway') == 'living_street' else None, 30, 30, 2):
        C = pais(c, k, a)
        p, h, *_ = c.red.at(k, a)
        if not c.hay(p, h + (0 if d > 0 else math.pi), {'B52'}, 90):
            c.vial(k, a + d * 2, d, [f'{C}|B52'], 'osm', slide=12)
    for k, q in enumerate(c.red.t):
        if q['rango'] < 4:
            continue
        for a, b, v in runs(q['tunel']):
            if not v or (b - a) * q['paso'] < 90:
                continue
            for d, i in ((1, a), (-1, b - 1)):
                j = i - d * 45 / q['paso']
                if not 0 <= j < q['n'] or q['flujo'][i] == -d:
                    continue
                p, h, *_ = c.red.at(k, j)
                if not c.hay(p, h + (0 if d > 0 else math.pi), {'C111'}, 120):
                    c.vial(k, j, d, [f'{pais(c, k, i)}|C111'], 'osm', slide=24)


# ---------- 9. curvas ----------
def curvas(c):
    """Radio medido en el trazado. Aviso en carreteras, panel de galones en las cerradas y balizas J1 (Francia) por fuera."""
    for k, q in enumerate(c.red.t):
        if q['rango'] < 4 or q['cerrado'] or q['n'] < 15:
            continue
        r = q['rango']
        h = gaussian_filter1d(q['rumbo'], 1.5, mode='nearest')
        kap = np.gradient(h) / q['paso']
        lim = 1 / (110 if r >= 6 else 60 if r == 5 else 28)
        L = []
        for s in (1, -1):
            for a, b, v in runs(kap * s > lim):
                if not v:
                    continue
                turn = abs(h[b - 1] - h[a])
                if turn < (.5 if r >= 5 else 1.3) or q['urbano'][a:b].mean() > .4 or q['tunel'][a:b].any():
                    continue
                R = 1 / np.percentile(np.abs(kap[a:b]), 75)
                # Solo las que obligan a frenar: a menos de lo que pide la velocidad.
                L.append((a, b, s, R, turn))
        if not L:
            continue
        L.sort()
        for a, b, s, R, turn in L:
            mid = (a + b) // 2
            C = pais(c, k, mid)
            # Panel de galones: por fuera, en la prolongación del carril de quien entra.
            if r >= 5 and (R < 62 and turn > .8 or R < 30):
                for d in (1, -1):
                    if q['flujo'][mid] == -d:
                        continue
                    i0 = a if d > 0 else b - 1
                    target = h[i0] + (0 if d > 0 else math.pi)
                    j = i0
                    while 0 <= j + d < q['n'] and abs(h[j] - h[i0]) < min(.6, turn * .45):
                        j += d
                    ext = 1 if s > 0 else -1          # fuera = derecha del tramo si gira a la izquierda
                    flip = 'i' if s * d > 0 else 'd'
                    for back in (0, 1, 2, 3):
                        p, hh, half, y, _ = c.red.at(k, j - d * back)
                        w = p + right(hh) * ext * (half + 1.8)
                        hv = angle(hh + (0 if d > 0 else math.pi) - .35 * s * d)
                        if c.hay(w, hv, {'J4'}, 14):
                            break
                        if c.libre(w, hv, 1.0, .5) is None and not c.vecinos(w, 2.6):
                            c.pon(w, hv, [f'{C}|J4|3|{flip}'], 'supuesta', half < 2.6, y, alto=.9 if C == 'FR' else .8)
                            break
            if C == 'FR' and r >= 5 and R < 95 and turn > .6:
                ext = 1 if s > 0 else -1
                gap = 12 if R < 60 else 18
                n = min(int((b - a) * q['paso'] / gap) + 1, 10)
                for m in range(n):
                    i = a + (b - 1 - a) * (m + .5) / n
                    p, hh, half, y, j = c.red.at(k, i)
                    if q['puente'][j]:
                        continue
                    w = p + right(hh) * ext * (half + 1.3)
                    if c.libre(w, hh, .2, .6) is None and not c.vecinos(w, 2.5):
                        c.pon(w, hh, [], 'supuesta', False, y, solid=J1)
                        c.cuenta['baliza J1', 'FR', 'supuesta'] += 1
        # Aviso adelantado, agrupando las curvas a menos de 140 m.
        groups = [[L[0]]]
        for q0 in L[1:]:
            (groups[-1].append(q0) if (q0[0] - groups[-1][-1][1]) * q['paso'] < 140 else groups.append([q0]))
        for G in groups:
            hard = min(x[3] for x in G)
            if hard > (75 if r >= 6 else 40 if r == 5 else 20) or r == 4 and max(x[4] for x in G) < 2.2:
                continue
            for d in (1, -1):
                S = G if d > 0 else G[::-1]
                i0 = S[0][0] if d > 0 else S[0][1]
                if q['flujo'][min(i0, q['n'] - 1)] == -d:
                    continue
                lead = {7: 130, 6: 120, 5: 80}.get(r, 60)
                j = i0 - d * lead / q['paso']
                if not 2 <= j < q['n'] - 2:
                    continue
                left = S[0][2] * d > 0
                C = pais(c, k, j)
                one = len(S) == 1
                sign = f"{C}|A1{('b' if left else 'a') if one else ('d' if left else 'c')}"
                p, hh, *_ = c.red.at(k, j)
                if c.hay(p, hh + (0 if d > 0 else math.pi), {'A1a', 'A1b', 'A1c', 'A1d'}, 300 if r >= 5 else 500):
                    continue
                span = abs(S[-1][1] - S[0][0]) * q['paso']
                extra = [f"{C}|M|{str(round(span / 1000, 1)).replace('.', ',').replace(',0', '')} km|f"] if len(S) > 3 and span > 600 else []
                c.vial(k, j, d, [sign] + extra, 'supuesta', slide=40)


# ---------- 10. pasos, servicios ----------
def pasos(c):
    """Pasos de peatones, resaltos y pasos a nivel."""
    for i, (x, z, t) in c.osm.nodos.items():
        hw, rail, calm = t.get('highway'), t.get('railway'), t.get('traffic_calming')
        if i not in c.red.n:
            continue
        k, u = max(c.red.n[i], key=lambda a: c.red.t[a[0]]['rango'])
        q = c.red.t[k]
        j = min(int(round(u)), q['n'] - 1)
        r, C = q['rango_m'][j], pais(c, k, u)
        p, h, *_ = c.red.at(k, u)
        for d in (1, -1):
            if q['flujo'][j] == -d:
                continue
            hd = h + (0 if d > 0 else math.pi)
            if hw == 'crossing' and t.get('crossing') not in ('unmarked', 'no') and r >= 5:
                if not c.hay(p, hd, {'C20a'}, 60):
                    c.vial(k, u - d * .5, d, [f'{C}|C20a'], 'osm', slide=8, avoid=3)
            if calm in ('hump', 'table', 'cushion') and r >= 4:
                if not c.hay(p, hd, {'A2b', 'B30'}, 120) and not q['zona30'][j]:
                    c.vial(k, u - d * 25 / q['paso'], d, [f'{C}|A2b'], 'osm', slide=20)
            if calm in ('choker', 'chicane') and r >= 4:
                if not c.hay(p, hd, {'A3', 'B15', 'C18'}, 90):
                    c.vial(k, u - d * 25 / q['paso'], d, [f'{C}|A3'], 'osm', slide=20)
            if rail == 'level_crossing' and r >= 3:
                if c.hay(p, hd, {'A7'}, 160):
                    continue
                m = 150 if not q['urbano'][j] else 50
                s = c.vial(k, u - d * m / q['paso'], d, [f'{C}|A7'] + ([f'{C}|J10|3|d'] if m > 100 else []), 'osm', slide=32, alto=.1 if m > 100 else None)
                if m > 100:
                    for n, f in ((2, .66), (1, .33)):
                        c.vial(k, u - d * m * f / q['paso'], d, [f'{C}|J10|{n}|d'], 'supuesta', slide=8, alto=.1)


def servicios(c):
    """Aparcamientos, gasolineras (señal genérica, sin marca), hospital y túneles."""
    for cen, t in [(shapely.centroid(shapely.LineString(a)).coords[0], t) for a, t in c.osm.vias.values()] + [((x, z), t) for x, z, t in c.osm.nodos.values()]:
        kind = t.get('amenity')
        if kind not in ('parking', 'fuel', 'hospital') or t.get('access') in ('private', 'no', 'permit') or t.get('parking') == 'street_side' or not shapely.contains_xy(AREA_L, *cen):
            continue
        near = c.red.nearest(*cen, 60, 3 if kind == 'parking' else 4)
        if not near:
            continue
        k, u, off = near
        q = c.red.t[k]
        j = min(int(round(u)), q['n'] - 1)
        C = pais(c, k, u)
        sign = {'parking': f'{C}|C1a', 'fuel': f'{C}|CE15', 'hospital': f"{C}|CE2|{'H' if C == 'ES' else ''}"}[kind]
        for d in ((1,) if off > 0 else (-1,)) if kind == 'parking' else (1, -1):
            if q['flujo'][j] == -d:
                d = -d
            p, h, *_ = c.red.at(k, u)
            if c.hay(p, h + (0 if d > 0 else math.pi), {sign.split('|')[1]}, 130):
                continue
            c.vial(k, u - d * (15 if kind == 'parking' else 120 if q['rango_m'][j] >= 6 else 40) / q['paso'], d, [sign], 'osm', slide=20)


def rios_y_puertos(c):
    lines = [(g, t['name'].split(' / ')[0], t['waterway']) for g, t in c.rios if t.get('name')]
    tree = shapely.STRtree([g for g, *_ in lines])
    for k, q in enumerate(c.red.t):
        if q['rango'] < 5 or q['cerrado']:
            continue
        for a, b, v in runs(q['puente']):
            if not v:
                continue
            a0, b0 = max(a - 2, 0), min(b + 1, q['n'] - 1)
            g = shapely.LineString(np.column_stack([q['x'][a0:b0 + 1], q['z'][a0:b0 + 1]]))
            hit = tree.query(g, predicate='intersects')
            if not len(hit):
                continue
            n = min(hit, key=lambda i: (lines[i][2] != 'river', i))
            name = lines[n][1]
            for d, i in ((1, a0), (-1, b0)):
                if q['flujo'][i] == -d:
                    continue
                C = pais(c, k, i)
                j = i - d * 12 / q['paso']
                p, h, *_ = c.red.at(k, j)
                if 0 < j < q['n'] - 1 and not c.hay(p, h + (0 if d > 0 else math.pi), {'E32'}, 150):
                    c.vial(k, j, d, [f'{C}|E32|{name}'], 'osm', slide=32, urb=False)
    for i, (x, z, t) in c.osm.nodos.items():
        if t.get('mountain_pass') != 'yes' or not t.get('name'):
            continue
        near = c.red.nearest(x, z, 30, 4)
        if not near:
            continue
        k, u, _ = near
        ele = str(int(number(t['ele']))) if t.get('ele') else ''
        names = t['name'].split(' / ')
        for d in (1, -1):
            C = pais(c, k, max(u - d * 8, 0))
            c.vial(k, u, d, [f'{C}|col|{names[0] if C == "FR" else names[-1]}|{ele}'], 'osm', slide=40, urb=False)


def frontera(c):
    """Entrada en cada país donde una carretera cruza el límite (E39 y S-920). En Pont de Rei ya están."""
    for k, q in enumerate(c.red.t):
        if q['rango'] < 4:
            continue
        fr = shapely.contains_xy(c.fr, q['x'], q['z'])
        for i in np.flatnonzero(fr[1:] != fr[:-1]):
            if not 25 < i < q['n'] - 25 or len({bool(v) for v in fr[i - 20:i + 1]}) > 1 or len({bool(v) for v in fr[i + 1:i + 20]}) > 1:
                continue
            for d in (1, -1):
                into = fr[i + 1] if d > 0 else fr[i]
                C = 'FR' if into else 'ES'
                c.vial(k, i + (8 if d > 0 else -7), d, [f"{C}|E39|{'FRANCE' if into else 'ESPAÑA'}"], 'supuesta', slide=40, urb=False)
