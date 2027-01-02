"""Baja los edificios de la Val d'Aran del Catastro (INSPIRE) a data/raw/mapa/catastro/. Se puede repetir: salta lo ya bajado.
`python edificios_catastro.py [minutos]`: con límite de tiempo deja sin pedir las partes más alejadas de la carretera.

Dos pasos: edificios por recuadro (uso, año, viviendas) y, con su referencia, las partes de cada uno (plantas). Cuatro peticiones a la vez como mucho.
"""
import json
import pickle
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import requests

from descarga import AGENT, roads
from zona import *

URL = 'https://ovc.catastro.meh.es/INSPIRE/wfsBU.aspx?service=wfs&version=2.0.0&request=getfeature&srsname=EPSG::25831&'
DIR = WORK / 'catastro'
SIDE = 400
LIMIT = time.time() + 60 * float(sys.argv[1]) if len(sys.argv) > 1 else float('inf')
tag = lambda t, s: (re.findall(rf'<[\w-]+:{t}[^>]*>([^<]+)<', s) or [None])[0]


def fetch(query):
    for k in range(4):
        try:
            r = requests.get(URL + query, headers=AGENT, timeout=180)
            if r.status_code == 200 and '</gml:FeatureCollection>' in r.text[-200:]:
                return r.text
        except requests.RequestException:
            pass
        time.sleep(5 * (k + 1))
    return None


def rings(s):
    """Anillos exteriores con sus huecos: [[exterior, hueco, …], …] en EPSG:25831."""
    out = []
    for patch in re.findall(r'<gml:PolygonPatch>(.*?)</gml:PolygonPatch>', s, re.S):
        rs = []
        for p in re.findall(r'<gml:posList[^>]*>([^<]+)<', patch):
            v = [float(q) for q in p.split()]
            rs.append([[v[i], v[i + 1]] for i in range(0, len(v) - 1, 2)])
        if rs:
            out.append(rs)
    return out


def cell(c):
    x, y = c
    path = DIR / 'b' / f'{x}_{y}.json'
    if not path.exists():
        t = fetch(f'typenames=BU.BUILDING&bbox={x},{y},{x + SIDE},{y + SIDE}')
        if t is None:
            print('FALLO', c, flush=True)
            return []
        out = [dict(ref=tag('localId', s), uso=tag('currentUse', s), anyo=(tag('beginning', s) or '')[:4], viviendas=tag('numberOfDwellings', s), estado=tag('conditionOfConstruction', s),
                    poligonos=rings(s)) for s in re.findall(r'<bu-ext2d:Building .*?</bu-ext2d:Building>', t, re.S)]
        path.write_text(json.dumps(out))
    return [(b['ref'], b['poligonos'][0][0][0]) for b in json.loads(path.read_text()) if b['poligonos']]


def parts(ref):
    path = DIR / 'p' / f'{ref}.json'
    if path.exists() or time.time() > LIMIT:
        return
    t = fetch(f'STOREDQUERIE_ID=GETBUILDINGPARTBYPARCEL&refcat={ref}')
    if t is None:
        print('FALLO', ref, flush=True)
        return
    path.write_text(json.dumps([dict(plantas=int(tag('numberOfFloorsAboveGround', s) or 0), poligonos=rings(s))
                                for s in re.findall(r'<bu-ext2d:BuildingPart .*?</bu-ext2d:BuildingPart>', t, re.S)]))


if __name__ == '__main__':
    for d in 'bp':
        (DIR / d).mkdir(parents=True, exist_ok=True)
    es = shapely.geometry.shape(json.loads((WORK / 'pais.json').read_text())['ES'])
    near = shapely.unary_union(shapely.buffer(roads(), 200, quad_segs=3))
    osm = [shapely.Point(ll_to_local(*p[0][1:])).buffer(30) for p, t in pickle.loads((WORK / 'osm_cat.pkl').read_bytes())['vias'].values() if 'building' in t]
    near = shapely.unary_union([near, *osm]) & AREA_L & es.buffer(40)
    shapely.prepare(near)
    a = near.bounds
    (e0, n0), (e1, n1) = local_to_utm(a[0], a[3]), local_to_utm(a[2], a[1])
    cells = []
    for x in range(int(e0 // SIDE * SIDE), int(e1) + 1, SIDE):
        for y in range(int(n0 // SIDE * SIDE), int(n1) + 1, SIDE):
            b = shapely.box(*utm_to_local(x, y + SIDE), *utm_to_local(x + SIDE, y))
            if near.intersects(b):
                cells.append((x, y))
    print(len(cells), 'recuadros', flush=True)
    t = time.time()
    with ThreadPoolExecutor(4) as pool:
        refs = {r: utm_to_local(*c) for q in pool.map(cell, cells) for r, c in q}
        net = shapely.unary_union(roads())
        refs = sorted(refs, key=lambda r: net.distance(shapely.Point(refs[r])))
        print(len(refs), 'edificios', round(time.time() - t), 's', flush=True)
        list(pool.map(parts, refs))
    print('partes', len(list((DIR / 'p').iterdir())), round(time.time() - t), 's', flush=True)
