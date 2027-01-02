"""Descarga el relieve, la ortofoto, las copas y los edificios de la zona a data/raw/mapa/. Se puede repetir: salta lo ya bajado."""
import json
import pickle
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import requests
import shapely
from pyproj import Transformer

from zona import *

AGENT = {'User-Agent': 'guildagame-datatools/1.0'}
WMS_FR, WFS_FR = 'https://data.geopf.fr/wms-r/wms', 'https://data.geopf.fr/wfs/ows'
WMS_CAT = 'https://geoserveis.icgc.cat/servei/catalunya/orto-territorial/wms'
WCS_ES = 'https://servicios.idee.es/wcs-inspire/mdt'
DRIVE = ('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'road', 'pedestrian')
L93 = Transformer.from_crs(2154, 25831, always_xy=True)
session = requests.Session()
session.mount('https://', requests.adapters.HTTPAdapter(pool_maxsize=16))


def roads():
    """Carreteras de la zona en metros locales, para saber dónde hace falta detalle."""
    lines = {}
    for n in ('cat', 'mp'):
        for i, (pts, t) in pickle.loads((WORK / f'osm_{n}.pkl').read_bytes())['vias'].items():
            h = t.get('highway', '')
            if (h in DRIVE or h.removesuffix('_link') in DRIVE) and len(pts) > 1:
                lines[i] = shapely.LineString([p[1:] for p in pts])
    g = project(np.array(list(lines.values()), dtype=object))
    return g[shapely.intersects(g, AREA_L)]


def get(url, params, path, kind, tries=5):
    if path.exists() and path.stat().st_size > 200:
        return 0
    err = ''
    for k in range(tries):
        try:
            r = session.get(url, params=params, headers=AGENT, timeout=90)
            if r.status_code == 200 and kind in r.headers.get('content-type', ''):
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp = path.with_suffix('.tmp')
                tmp.write_bytes(r.content)
                tmp.rename(path)
                return len(r.content)
            err = f'{r.status_code} {r.text[:160]}'
        except requests.RequestException as e:
            err = type(e).__name__
        time.sleep(2 * (k + 1))
    print('FALLO', path.name, err, flush=True)
    return -1


def wms(url, layer, crs, box, size, fmt):
    return url, dict(SERVICE='WMS', VERSION='1.3.0', REQUEST='GetMap', LAYERS=layer, STYLES='', CRS=crs,
                     BBOX=','.join(map(str, box)), WIDTH=size, HEIGHT=size, FORMAT=fmt)


def blocks(geom, to_local, box, side):
    """Cuadros de `side` metros de una proyección que tocan la geometría."""
    near = geom
    shapely.prepare(near)
    for x in range(int(box[0] // side * side), int(box[2]) + side, side):
        for y in range(int(box[1] // side * side), int(box[3]) + side, side):
            c = np.array([[x, y], [x + side, y], [x + side, y + side], [x, y + side]], float)
            if near.intersects(shapely.Polygon(np.column_stack(to_local(c[:, 0], c[:, 1])))):
                yield x, y


def jobs(what):
    near = shapely.unary_union(shapely.buffer(roads(), 420, quad_segs=4)).simplify(20)
    fr_local = lambda x, y: utm_to_local(*L93.transform(x, y))
    a = near.bounds
    utm = (*local_to_utm(a[0], a[3]), *local_to_utm(a[2], a[1]))
    l93 = Transformer.from_crs(25831, 2154, always_xy=True).transform_bounds(*utm)
    border = json.loads((WORK / 'pais.json').read_text())
    fr, es = (shapely.geometry.shape(border[k]) for k in ('FR', 'ES'))
    bil = 'image/x-bil;bits=32'
    if what in ('MNT', 'MNH'):
        for x, y in blocks(near & fr.buffer(60), fr_local, l93, 1000):
            yield (*wms(WMS_FR, f'IGNF_LIDAR-HD_{what}_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93', 'EPSG:2154', (x, y, x + 1000, y + 1000), 1000, bil), WORK / what / f'{x}_{y}.bil', 'bil')
    if what == 'RGE':
        for x, y in blocks(near & fr.buffer(60), fr_local, l93, 1000):
            yield (*wms(WMS_FR, 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES', 'EPSG:2154', (x, y, x + 1000, y + 1000), 500, bil), WORK / what / f'{x}_{y}.bil', 'bil')
    if what == 'orto_fr':
        for x, y in blocks(near & fr.buffer(60), fr_local, l93, 1000):
            yield (*wms(WMS_FR, 'ORTHOIMAGERY.ORTHOPHOTOS.BDORTHO', 'EPSG:2154', (x, y, x + 1000, y + 1000), 2000, 'image/jpeg'), WORK / what / f'{x}_{y}.jpg', 'jpeg')
    if what == 'orto_es':
        for x, y in blocks(near & es.buffer(60), utm_to_local, utm, 1000):
            yield (*wms(WMS_CAT, 'ortofoto_25cm_color_2025', 'EPSG:25831', (x, y, x + 1000, y + 1000), 2000, 'image/jpeg'), WORK / what / f'{x}_{y}.jpg', 'jpeg')
    if what == 'cobertes':
        for x, y in blocks(near & es.buffer(60), utm_to_local, utm, 1000):
            yield (*wms('https://geoserveis.icgc.cat/servei/catalunya/cobertes-sol/wms', 'cobertes_2024', 'EPSG:25831', (x, y, x + 1000, y + 1000), 500, 'image/png'), WORK / what / f'{x}_{y}.png', 'png')
    if what == 'MDT':
        for i, j in blocks(near & es.buffer(300), lambda a, b: ll_to_local(np.asarray(a) / 1e4, np.asarray(b) / 1e4), (5000, 426000, 10400, 431300), 200):
            q = [('SERVICE', 'WCS'), ('VERSION', '2.0.1'), ('REQUEST', 'GetCoverage'), ('COVERAGEID', 'Elevacion4258_2'), ('FORMAT', 'application/asc'),
                 ('subset', f'Long({i/1e4 - .0005:.4f},{i/1e4 + .0205:.4f})'), ('subset', f'Lat({j/1e4 - .0005:.4f},{j/1e4 + .0205:.4f})')]
            yield WCS_ES, q, WORK / what / f'{i}_{j}.asc', 'multipart'
    if what == 'lejos':
        # Relieve y foto de conjunto, con 10 km de margen para las cumbres.
        for x in range(486000, 552000, 6000):
            for y in range(6166000, 6232000, 6000):
                yield (*wms(WMS_FR, 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES', 'EPSG:2154', (x, y, x + 6000, y + 6000), 600, bil), WORK / what / f'mnt_{x}_{y}.bil', 'bil')
                yield (*wms(WMS_FR, 'ORTHOIMAGERY.ORTHOPHOTOS.BDORTHO', 'EPSG:2154', (x, y, x + 6000, y + 6000), 1500, 'image/jpeg'), WORK / what / f'orto_{x}_{y}.jpg', 'jpeg')
        for x in range(294000, 348000, 6000):
            for y in range(4714000, 4774000, 6000):
                yield (*wms(WMS_CAT, 'ortofoto_color_vigent', 'EPSG:25831', (x, y, x + 6000, y + 6000), 1500, 'image/jpeg'), WORK / what / f'cat_{x}_{y}.jpg', 'jpeg')
        q = [('SERVICE', 'WCS'), ('VERSION', '2.0.1'), ('REQUEST', 'GetCoverage'), ('COVERAGEID', 'Elevacion25830_25'), ('FORMAT', 'application/asc'),
             ('subset', 'x(780000,842000)'), ('subset', 'y(4716000,4778000)')]
        yield WCS_ES, q, WORK / what / 'es.asc', 'multipart'
    if what == 'bdtopo':
        w, s, e, n = AREA.bounds
        for t, step in (('batiment', .03), ('troncon_de_route', .05), ('surface_hydrographique', .1), ('zone_de_vegetation', .05), ('construction_lineaire', .1), ('construction_ponctuelle', .2), ('ligne_orographique', .2), ('terrain_de_sport', .2), ('cimetiere', .2), ('pylone', .2), ('ligne_electrique', .2), ('troncon_de_voie_ferree', .2)):
            x = w
            while x < e:
                y = s
                while y < n:
                    yield WFS_FR, dict(SERVICE='WFS', VERSION='2.0.0', REQUEST='GetFeature', TYPENAMES=f'BDTOPO_V3:{t}', OUTPUTFORMAT='application/json', SRSNAME='EPSG:4326',
                                       BBOX=f'{y},{x},{min(n, y + step)},{min(e, x + step)},urn:ogc:def:crs:EPSG::4326', COUNT=5000), WORK / what / t / f'{x:.3f}_{y:.3f}.json', 'json'
                    y += step
                x += step


if __name__ == '__main__':
    for what in sys.argv[1:]:
        t, todo = time.time(), list(jobs(what))
        with ThreadPoolExecutor(6) as pool:
            got = list(pool.map(lambda j: get(*j), todo))
        print(what, len(todo), 'piezas,', got.count(-1), 'fallos,', round(sum(g for g in got if g > 0) / 1e6), 'MB,', round(time.time() - t), 's', flush=True)
