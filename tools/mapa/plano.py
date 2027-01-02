"""Plano para orientarse: public/mundo/mapa/plano.json, todo de OpenStreetMap (ODbL). Coordenadas en metros locales."""
import gzip
import json
import math
import pickle

import numpy as np
import shapely
from shapely import LineString, Point

from zona import AREA, AREA_L, OUT, WORK, ll_to_local, project

CLASES = {'motorway': 0, 'trunk': 0, 'primary': 0, 'secondary': 1, 'tertiary': 2, 'unclassified': 3, 'road': 3, 'residential': 4, 'living_street': 4, 'pedestrian': 4}
RANGO = {'city': 0, 'town': 0, 'village': 1, 'hamlet': 2, 'suburb': 3, 'neighbourhood': 3}
TOLERANCIA = (3, 3, 3, 4, 4)  # metros que puede apartarse la línea simplificada, por clase
# Nombre que se enseña, nodo `place` de OSM si se llama de otra forma, carretera (ref) de salida y hacia dónde mira el coche.
SALIDAS = [
    ('Montréjeau', None, None, 'Gourdan-Polignan'), ('Gourdan-Polignan', None, None, 'Labroquère'), ('Labroquère', None, None, 'Barbazan'),
    ('Barbazan', None, None, 'Bertren'), ('Saint-Bertrand-de-Comminges', None, None, 'Valcabrère'), ('Loures-Barousse', None, None, 'Bertren'),
    ('Chaum', None, None, 'Marignac'), ('Cierp-Gaud', None, None, 'Bagnères-de-Luchon'), ('Bagnères-de-Luchon', None, 'D 618', 'Bossòst'),
    ('Marignac', None, None, 'Saint-Béat'), ('Saint-Béat', None, None, 'Fos'), ('Arlos', None, 'N 125', 'Fos'), ('Fos', None, 'N 125', 'Les'),
    ('Pont de Rei', (20, 0), 'N-230', 'Les'), ('Canejan', None, None, 'Pontaut'), ('Les', None, 'N-230', 'Bossòst'), ('Bossòst', None, 'N-230', 'Vielha'),
    ('Còth de Portilhon', 'puerto', 'N-141', 'Bossòst'), ('Era Bordeta', None, 'N-230', 'Vielha'), ('Es Bòrdes', None, 'N-230', 'Vielha'),
    ("Eth Pònt d'Arròs", None, 'N-230', 'Vielha'), ('Vilac', None, None, 'Vielha'), ('Vielha', None, 'N-230', 'Betren'), ('Betren', None, 'C-28', 'Baqueira'),
    ('Escunhau', None, 'C-28', 'Baqueira'), ('Casarilh', None, 'C-28', 'Baqueira'), ('Garòs', None, 'C-28', 'Baqueira'), ('Arties', None, 'C-28', 'Baqueira'),
    ('Gessa', None, 'C-28', 'Baqueira'), ('Salardú', None, 'C-28', 'Baqueira'), ('Unha', None, None, 'Bagergue'), ('Bagergue', None, None, 'Unha'),
    ('Tredòs', None, None, 'Baqueira'), ('Baqueira', None, 'C-28', 'Salardú'),
]


def leer():
    nodos, vias, rels = {}, {}, {}
    for n in ('cat', 'mp'):
        d = pickle.loads((WORK / f'osm_{n}.pkl').read_bytes())
        nodos |= d['nodos']
        for i, v in d['vias'].items():
            if i not in vias or len(v[0]) > len(vias[i][0]):
                vias[i] = v
        rels |= d['relaciones']
    return nodos, vias, rels


def linea(pts):
    return LineString(np.column_stack(ll_to_local([p[1] for p in pts], [p[2] for p in pts])))


def partes(g):
    return [p for p in shapely.get_parts(g) if p.geom_type == 'LineString' and len(p.coords) > 1]


def unir(lineas):
    return partes(shapely.line_merge(shapely.union_all(lineas)))


def codificar(c):
    """Primer punto y diferencias, en metros enteros."""
    c = np.round(np.asarray(c)[:, :2]).astype(int)
    c = c[np.r_[True, np.any(np.diff(c, axis=0) != 0, axis=1)]]
    return np.r_[c[:1], np.diff(c, axis=0)].ravel().tolist() if len(c) > 1 else None


def main():
    nodos, vias, rels = leer()
    pais = {k: shapely.geometry.shape(v) for k, v in json.loads((WORK / 'pais.json').read_text()).items()}  # ya en metros locales
    borde = AREA_L.buffer(250)
    shapely.prepare(borde)

    # Carreteras: se juntan los tramos con la misma clase, número y nombre.
    grupos, sueltas, usos = {}, [], {}
    for i, (pts, t) in vias.items():
        h = t.get('highway', '').removesuffix('_link')
        if h not in CLASES or len(pts) < 2 or t.get('area') == 'yes':
            continue
        g = linea(pts)
        if not borde.intersects(g):
            continue
        clase, enlace = CLASES[h], t['highway'].endswith('_link')
        ref = t.get('ref', '').split(';')[0].strip()
        ref = '' if ref.startswith('GR') else ref  # senderos
        nombre = t.get('name:oc' if pais['ES'].contains(g.centroid) and 'name:oc' in t else 'name', '')
        grupos.setdefault((clase, ref, nombre), []).append(g)
        sueltas.append((g, clase, ref, enlace, t))
        for p in pts:
            usos[p[0]] = usos.get(p[0], 0) + (1 if p[0] in (pts[0][0], pts[-1][0]) else 2)
    textos = sorted({x for _, r, n in grupos for x in (r, n)})
    indice = {x: k for k, x in enumerate(textos)}
    carreteras, metros = [], 0
    for (clase, ref, nombre), gs in sorted(grupos.items()):
        for p in partes(shapely.intersection(shapely.union_all(unir(gs)), borde)) if len(gs) > 1 else partes(gs[0].intersection(borde)):
            metros += p.length
            c = codificar(p.simplify(TOLERANCIA[clase]).coords)
            if c:
                carreteras.append([clase, indice[ref], indice[nombre], *c])

    rios = {}
    for pts, t in vias.values():
        if t.get('waterway') in ('river', 'canal') and len(pts) > 1:
            g = linea(pts)
            if borde.intersects(g):
                rios.setdefault((t.get('waterway') == 'river', t.get('name:oc') if pais['ES'].contains(g.centroid) and t.get('name:oc') else t.get('name', '')), []).append(g)
    agua = [[int(r), n, c] for (r, n), gs in sorted(rios.items()) for p in partes(shapely.intersection(shapely.union_all(unir(gs)), borde)) if p.length > 60 and (c := codificar(p.simplify(6).coords))]
    lagos = []
    for pts, t in vias.values():
        if (t.get('natural') == 'water' or t.get('landuse') == 'reservoir') and len(pts) > 3 and pts[0][0] == pts[-1][0] and t.get('water') != 'river':
            g = linea(pts)
            if borde.intersects(g) and shapely.Polygon(g).area > 4000 and (c := codificar(g.simplify(5).coords)):
                lagos.append(c)

    comun = pais['FR'].buffer(1).boundary.intersection(pais['ES'].buffer(30)).intersection(borde)
    frontera = [c for p in partes(shapely.line_merge(comun) if comun.geom_type != 'LineString' else comun) if p.length > 200 and (c := codificar(p.simplify(5).coords))]

    pueblos, sitio, vistos = [], {}, []
    for i, (lo, la, t) in sorted(nodos.items(), key=lambda kv: (RANGO.get(kv[1][2].get('place'), 9), kv[0])):
        if t.get('place') not in RANGO or 'name' not in t or not AREA.contains(Point(lo, la)):
            continue
        x, z = (float(v) for v in ll_to_local(lo, la))
        nombre = t['name']  # en Aran, OSM ya lleva el nombre oficial aranés
        if any(n == nombre and math.hypot(x - a, z - b) < 800 for n, a, b in vistos):
            continue
        vistos.append((nombre, x, z))
        es = pais['ES'].contains(Point(x, z))
        pob = int(t['population']) if t.get('population', '').isdigit() else 0
        rango = RANGO[t['place']] if pob < 1000 else 0
        sitio.setdefault(nombre, (x, z))
        pueblos.append([nombre, round(x), round(z), rango, pob, int(es)])

    for lo, la, t in nodos.values():
        if t.get('mountain_pass') == 'yes' and t.get('name:oc') == 'Eth Portilhon':
            sitio['puerto'] = tuple(float(v) for v in ll_to_local(lo, la))
    cruces = {k for k, n in usos.items() if n > 2}
    cruce_xy = [[], []]
    for pts, t in vias.values():
        for r, lo, la in pts:
            if r in cruces:
                cruce_xy[0].append(lo), cruce_xy[1].append(la)
    cruce_arbol = shapely.STRtree(shapely.points(*ll_to_local(cruce_xy[0], cruce_xy[1])))

    salidas = []
    for nombre, clave, ref, hacia in SALIDAS:
        xz = clave if isinstance(clave, tuple) else sitio[clave or nombre]
        p = Point(xz)
        cerca = [(g, c, t) for g, c, r, enlace, t in sueltas
                 if g.distance(p) < 900 and not enlace and t.get('junction') is None and not t.get('tunnel') and not t.get('bridge') and (r == ref if ref else c < 5)]
        if not cerca:
            raise SystemExit(f'{nombre}: ninguna carretera {ref or ""} cerca; hay {sorted({r for g, _, r, _, _ in sueltas if g.distance(p) < 900})}')
        mejor, h = None, sitio[hacia]
        for g, c, t in cerca:
            for s in np.arange(6, g.length - 6, 8):
                q = g.interpolate(s)
                d = q.distance(p) + (0 if ref else (0, 30, 60, 160, 400)[c])
                d += max(0, 25 - q.distance(cruce_arbol.geometries[cruce_arbol.nearest(q)])) * 8
                if t.get('oneway') == 'yes':  # en calzadas separadas, la del sentido de la marcha
                    a, b = g.interpolate(s - 5), g.interpolate(s + 5)
                    d += 120 * ((b.x - a.x) * (h[0] - q.x) + (b.y - a.y) * (h[1] - q.y) < 0)
                if mejor is None or d < mejor[0]:
                    mejor = d, g, s, t
        _, g, s, t = mejor
        a, b = g.interpolate(max(0, s - 5)), g.interpolate(min(g.length, s + 5))
        q, dx, dz = g.interpolate(s), b.x - a.x, b.y - a.y
        if t.get('oneway') == '-1' or (t.get('oneway') != 'yes' and dx * (h[0] - q.x) + dz * (h[1] - q.y) < 0):
            dx, dz = -dx, -dz
        salidas.append(dict(nombre=nombre, hacia=hacia, via=t.get('ref', '').split(';')[0] or t.get('name', ''), x=round(q.x, 1), z=round(q.y, 1),
                            rumbo=round(math.atan2(-dz, dx), 4), pais='ES' if pais['ES'].contains(Point(q.x, q.y)) else 'FR'))

    b = [round(v) for v in AREA_L.bounds]
    plano = dict(caja=b, textos=textos, carreteras=carreteras, rios=agua, lagos=lagos, frontera=frontera, zona=codificar(AREA_L.exterior.coords), pueblos=pueblos, salidas=salidas)
    OUT.mkdir(parents=True, exist_ok=True)
    datos = json.dumps(plano, ensure_ascii=False, separators=(',', ':')).encode()
    (OUT / 'plano.json').write_bytes(datos)
    print(f'plano.json: {len(datos) / 1e3:.0f} KB ({len(gzip.compress(datos)) / 1e3:.0f} comprimido), {len(carreteras)} líneas de carretera ({metros / 1000:.0f} km), '
          f'{len(agua)} ríos, {len(lagos)} lagos, {len(frontera)} tramos de frontera, {len(pueblos)} pueblos, {len(salidas)} salidas')
    for s in salidas:
        print(f"  {s['nombre']:30} {s['via']:12} {s['x']:9} {s['z']:9} {math.degrees(s['rumbo']):6.0f}° {s['pais']}")


if __name__ == '__main__':
    main()
