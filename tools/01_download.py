"""Descarga las fuentes de la zona en data/raw/ y anota su origen en data/SOURCES.json."""
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date

import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.parquet as pq
import requests
from pyarrow import fs
from pyproj import Transformer

from common import BOX, FAR, RAW, ROOT

AGENT = {'User-Agent': 'guildagame-datatools/1.0'}
OVERTURE = '2026-12-16.0'
WMS_FR = 'https://data.geopf.fr/wms-r/wms'
WFS_FR = 'https://data.geopf.fr/wfs/ows'
WMS_CAT = 'https://geoserveis.icgc.cat/servei/catalunya/orto-territorial/wms'
WCS_ES = 'https://servicios.idee.es/wcs-inspire/mdt'
IGN_FR = ('IGN Francia', 'Licence Ouverte Etalab 2.0')
ICGC = ('Institut Cartogràfic i Geològic de Catalunya', 'CC BY 4.0')
IGN_ES = ('Instituto Geográfico Nacional de España', 'CC BY 4.0')
OSM = ('Colaboradores de OpenStreetMap, Overture Maps Foundation', 'ODbL 1.0')


def l93(box, pad=0):
    """Recuadro Lambert-93 de 10 en 10 m que contiene al UTM."""
    a = Transformer.from_crs(25831, 2154, always_xy=True).transform_bounds(*box)
    x, y = int(a[0] // 10 * 10) - pad, int(a[1] // 10 * 10) - pad
    side = int(max(a[2] - x, a[3] - y) // 100 * 100 + 100) + pad
    return x, y, x + side, y + side


def wms(url, layer, crs, box, size, fmt):
    return url, dict(SERVICE='WMS', VERSION='1.3.0', REQUEST='GetMap', LAYERS=layer, STYLES='', CRS=crs,
                     BBOX=','.join(map(str, box)), WIDTH=size, HEIGHT=size, FORMAT=fmt)


def wcs(cover, box):
    a = Transformer.from_crs(25831, 25830, always_xy=True).transform_bounds(*box)
    return WCS_ES, [('SERVICE', 'WCS'), ('VERSION', '2.0.1'), ('REQUEST', 'GetCoverage'), ('COVERAGEID', cover),
                    ('FORMAT', 'image/tiff'), ('subset', f'x({a[0]:.0f},{a[2]:.0f})'), ('subset', f'y({a[1]:.0f},{a[3]:.0f})')]


def jobs():
    near, far = l93(BOX), l93(FAR)
    n, bil = near[2] - near[0], 'image/x-bil;bits=32'
    lidar = 'IGNF_LIDAR-HD_{}_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93'
    meta = {'near': near, 'far': far}
    (RAW / 'boxes.json').write_text(json.dumps(meta))
    for k in ('MNT', 'MNS', 'MNH'):
        yield f'relieve/fr_{k}.bil', IGN_FR, f'LiDAR HD {k}, 1 m', *wms(WMS_FR, lidar.format(k), 'EPSG:2154', near, n, bil)
    yield 'relieve/fr_lejos.bil', IGN_FR, 'RGE ALTI', *wms(WMS_FR, 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES', 'EPSG:2154', far, 1000, bil)
    yield 'relieve/es_cerca.tif', IGN_ES, 'MDT, solo para contrastar altitudes', *wcs('Elevacion25830_5', BOX)
    yield 'relieve/es_lejos.tif', IGN_ES, 'MDT25', *wcs('Elevacion25830_25', FAR)
    yield 'orto/cerca.jpg', ICGC, 'Ortofoto 25 cm, 2025', *wms(WMS_CAT, 'ortofoto_25cm_color_2025', 'EPSG:25831', BOX, 2600, 'image/jpeg')
    yield 'orto/lejos_cat.jpg', ICGC, 'Ortofoto 25 cm, 2025', *wms(WMS_CAT, 'ortofoto_color_vigent', 'EPSG:25831', FAR, 2048, 'image/jpeg')
    yield 'orto/lejos_fr.jpg', IGN_FR, 'BD ORTHO', *wms(WMS_FR, 'ORTHOIMAGERY.ORTHOPHOTOS.BDORTHO', 'EPSG:2154', far, 2048, 'image/jpeg')
    w, s, e, nn = Transformer.from_crs(25831, 4326, always_xy=True).transform_bounds(*BOX)
    yield 'osm/mapa.osm', ('Colaboradores de OpenStreetMap', 'ODbL 1.0'), 'OpenStreetMap, señales', 'https://api.openstreetmap.org/api/0.6/map', dict(bbox=f'{w},{s},{e},{nn}')
    for t in ('batiment', 'surface_hydrographique', 'zone_de_vegetation'):
        yield f'ign/{t}.json', IGN_FR, f'BD TOPO, {t}', WFS_FR, dict(
            SERVICE='WFS', VERSION='2.0.0', REQUEST='GetFeature', TYPENAMES=f'BDTOPO_V3:{t}', OUTPUTFORMAT='application/json',
            SRSNAME='EPSG:4326', BBOX=f'{s},{w},{nn},{e},urn:ogc:def:crs:EPSG::4326', COUNT=5000)


def fetch(job):
    name, (author, licence), what, url, params = job
    r = requests.get(url, params=params, headers=AGENT, timeout=90)
    kind = r.headers.get('content-type', '')
    if r.status_code != 200 or ('xml' in kind and not name.endswith('.osm')):
        raise RuntimeError(f'{name}: {r.status_code} {r.text[:300]}')
    path = RAW / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(r.content)
    return dict(file=name, source=what, author=author, licence=licence, url=r.url, date=str(date.today()))


def overture(theme_type):
    theme, kind = theme_type.split('/')
    w, s, e, n = Transformer.from_crs(25831, 4326, always_xy=True).transform_bounds(*BOX)
    s3 = fs.S3FileSystem(anonymous=True, region='us-west-2', proxy_options=os.environ.get('HTTPS_PROXY'))
    path = f'overturemaps-us-west-2/release/{OVERTURE}/theme={theme}/type={kind}/'
    b = lambda k: pc.field('bbox', k)
    table = ds.dataset(path, filesystem=s3, format='parquet').to_table(
        filter=(b('xmin') < e) & (b('xmax') > w) & (b('ymin') < n) & (b('ymax') > s))
    out = RAW / 'overture' / f'{kind}.parquet'
    out.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(table, out)
    return dict(file=f'overture/{kind}.parquet', source=f'Overture {OVERTURE}, {kind}', author=OSM[0], licence=OSM[1],
                url=f's3://{path}', date=str(date.today()))


if __name__ == '__main__':
    RAW.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(5) as pool:
        a = pool.map(fetch, list(jobs()))
        b = pool.map(overture, ['transportation/segment', 'buildings/building', 'base/water', 'divisions/division_boundary'])
        done = [*a, *b]
    (ROOT / 'data' / 'SOURCES.json').write_text(json.dumps(done, ensure_ascii=False, indent=1) + '\n')
    print(len(done), 'fuentes', file=sys.stderr)
