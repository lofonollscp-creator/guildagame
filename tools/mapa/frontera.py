"""Parte la zona en Francia y España por el límite administrativo de Overture (OpenStreetMap, ODbL)."""
import json
import os

import numpy as np
import pyarrow.compute as pc
import pyarrow.dataset as ds
import shapely
import shapely.ops
from pyarrow import fs

from zona import *

w, s, e, n = LONLAT[0] - .15, LONLAT[1] - .15, LONLAT[2] + .15, LONLAT[3] + .1
b = lambda k: pc.field('bbox', k)
t = ds.dataset('overturemaps-us-west-2/release/2026-12-16.0/theme=divisions/type=division_boundary/', format='parquet',
               filesystem=fs.S3FileSystem(anonymous=True, region='us-west-2', proxy_options=os.environ.get('HTTPS_PROXY'))).to_table(
    columns=['geometry', 'subtype'], filter=(b('xmin') < e) & (b('xmax') > w) & (b('ymin') < n) & (b('ymax') > s))
box = project(shapely.box(w, s, e, n))
line = shapely.unary_union([project(g) for g, k in zip(shapely.from_wkb(t['geometry'].to_pylist()), t['subtype'].to_pylist()) if k == 'country'])
parts = list(shapely.ops.polygonize(shapely.unary_union([line, box.exterior]))) if hasattr(shapely, 'ops') else []
luchon, vielha = (shapely.Point(ll_to_local(*p)) for p in ((.593, 42.79), (.795, 42.70)))
fr = next(p for p in parts if p.contains(luchon))
es = shapely.unary_union([p for p in parts if not p.contains(luchon)])
assert es.contains(vielha)
WORK.mkdir(parents=True, exist_ok=True)
(WORK / 'pais.json').write_text(json.dumps({k: shapely.geometry.mapping(g.simplify(1)) for k, g in (('FR', fr), ('ES', es))}))
print('FR', round((fr & AREA_L).area / 1e6), 'km2; ES', round((es & AREA_L).area / 1e6), 'km2')
