"""Huellas de edificios a 1 m (`E.npy`), para que ni árboles ni aceras se metan en ellos."""
import json

import numpy as np
import shapely
from rasterio.features import rasterize
from rasterio.transform import Affine

from mosaico import NX, NZ, X0, Z0, create, opened
from red import load_osm
from zona import *

if __name__ == '__main__':
    create('E', (NZ, NX), 'u1')
    _, ways = load_osm()
    g = [shapely.Polygon([p[1:] for p in pts]) for pts, t in ways.values() if 'building' in t and len(pts) > 3 and t['building'] not in ('no', 'roof')]
    for p in (WORK / 'bdtopo' / 'batiment').glob('*.json'):
        g += [shapely.force_2d(shapely.geometry.shape(f['geometry'])) for f in json.loads(p.read_text())['features'] if f['geometry']]
    g = project(np.array(g, dtype=object))
    g = g[shapely.intersects(g, AREA_L.buffer(600))]
    a = opened('E')
    H = 4096
    tree = shapely.STRtree(g)
    for z in range(0, NZ, H):
        for x in range(0, NX, H):
            h, w = min(H, NZ - z), min(H, NX - x)
            q = tree.query(shapely.box(X0 + x, Z0 + z, X0 + x + w, Z0 + z + h))
            if len(q):
                a[z:z + h, x:x + w] = rasterize(g[q], (h, w), transform=Affine(1, 0, X0 + x - .5, 0, 1, Z0 + z - .5))
    print(len(g), 'huellas')
