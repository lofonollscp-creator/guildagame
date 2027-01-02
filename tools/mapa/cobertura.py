"""Qué cubre el suelo, a 2 m: bosque por tipos, matorral, prado, roca, pueblo y agua (`C.npy`). Aran: ICGC. Francia: BD TOPO."""
import json

import numpy as np
import shapely
from PIL import Image
from rasterio.features import rasterize
from rasterio.transform import Affine

from mosaico import NX, NZ, X0, Z0, create, opened, warp
from zona import *

NADA, CONIF, CADUC, CONIF_CLARO, CADUC_CLARO, RIBERA, MATORRAL, PRADO, ROCA, PUEBLO, AGUA = range(11)
ICGC = {(51, 204, 51): CONIF, (102, 255, 51): CADUC, (25, 230, 30): CONIF_CLARO, (180, 255, 155): CADUC_CLARO, (0, 255, 155): RIBERA, (150, 125, 95): MATORRAL,
        (195, 195, 160): PRADO, (255, 255, 0): PRADO, (204, 255, 51): PRADO, (121, 121, 122): ROCA, (255, 150, 50): ROCA,
        (255, 0, 125): PUEBLO, (255, 83, 205): PUEBLO, (255, 164, 226): PUEBLO, (115, 0, 85): PUEBLO,
        (0, 0, 100): AGUA, (0, 0, 220): AGUA, (110, 110, 255): AGUA}
BD = {'Forêt fermée de feuillus': CADUC, 'Forêt fermée mixte': CADUC, 'Forêt fermée de conifères': CONIF, 'Forêt ouverte': CADUC_CLARO, 'Bois': CADUC,
      'Haie': CADUC, 'Peupleraie': RIBERA, 'Lande ligneuse': MATORRAL, 'Verger': CADUC_CLARO, 'Zone arborée': CADUC}

if __name__ == '__main__':
    create('C', (NZ // 2, NX // 2), 'u1')
    keys = np.array(list(ICGC)); vals = np.array(list(ICGC.values()), 'u1')
    for p in sorted((WORK / 'cobertes').glob('*.png')):
        x, y = map(int, p.stem.split('_'))
        im = np.asarray(Image.open(p).convert('RGB')).astype(int)
        d = np.abs(im[:, :, None] - keys[None, None]).sum(-1)
        c = np.where(d.min(-1) < 12, vals[d.argmin(-1)], 0).astype('f4')
        warp(c, 'utm', (x, y, x + 1000, y + 1000), 'C', 2, order=0)
    C = opened('C')
    fr = shapely.geometry.shape(json.loads((WORK / 'pais.json').read_text())['FR'])
    shapes, kinds = [], set()
    seen = set()
    for p in sorted((WORK / 'bdtopo' / 'zone_de_vegetation').glob('*.json')):
        for f in json.loads(p.read_text())['features']:
            q = f['properties']
            if q['cleabs'] in seen or not f['geometry']:
                continue
            seen.add(q['cleabs']); kinds.add(q['nature'])
            shapes.append((project(shapely.force_2d(shapely.geometry.shape(f['geometry']))) & fr, BD.get(q['nature'], 0)))
    m = rasterize([(g, v) for g, v in shapes if v and not g.is_empty], C.shape, transform=Affine(2, 0, X0, 0, 2, Z0), dtype='u1')
    C[m > 0] = m[m > 0]
    print(kinds, np.bincount(np.asarray(C).ravel(), minlength=11) * 4e-6)
