"""Edificios y árboles con la altura medida por LiDAR."""
import gzip
import json
import struct

import numpy as np
import pyarrow.parquet as pq
import shapely
from PIL import Image
from scipy.ndimage import gaussian_filter, maximum_filter
from scipy.spatial import cKDTree

from common import BOX, FAR, H0, OUT, RAW, ROOT, WORK, load, project, to_local, write_json

T, H = load('MNT'), load('MNH')
ax = np.load(WORK / 'eje.npz')
tree = cKDTree(np.column_stack([ax['x'], ax['z']]))

# Edificios: Overture (OSM y huellas abiertas) y BD TOPO, sin repetir.
polys = [(r['id'], project(shapely.from_wkb(r['geometry']))) for r in pq.read_table(RAW / 'overture' / 'building.parquet').to_pylist()]
for f in json.loads((RAW / 'ign' / 'batiment.json').read_text())['features']:
    polys.append((f['id'], project(shapely.force_2d(shapely.from_geojson(json.dumps(f['geometry']))))))
out, kept = [], []
frame = shapely.box(*BOX).buffer(-10)
for key, g in polys:
    for part in shapely.get_parts(g):
        if not frame.contains(part) or part.area < 12 or any(part.intersection(k).area > 0.3 * part.area for k in kept):
            continue
        a, b, c, d = part.bounds
        gx, gy = np.meshgrid(np.arange(a, c, 0.5), np.arange(b, d, 0.5))
        m = shapely.contains_xy(part.buffer(-0.4), gx, gy)
        v = H.at(gx[m], gy[m]) if m.any() else np.zeros(1)
        if np.median(v) < 2:
            print('descartado: sin volumen en el LiDAR', key, round(part.area), 'm2')
            continue
        kept.append(part)
        q = shapely.get_coordinates(shapely.oriented_envelope(part))[:4]
        lx, lz = to_local(q[:, 0], q[:, 1])
        p = np.column_stack([lx, lz])
        u, w = p[1] - p[0], p[2] - p[1]
        if np.hypot(*u) < np.hypot(*w):
            u, w = w, u
        mid = p.mean(0)
        eave, ridge = float(np.percentile(v, 30)), float(np.percentile(v, 95))
        ground = float(np.median(T.at(gx[m], gy[m]))) - H0
        # La fachada mira hacia la carretera; `rumbo` gira alrededor de la vertical.
        ang = float(np.arctan2(-u[1], u[0]))
        facing = np.array([np.sin(ang), np.cos(ang)])
        near = np.array([ax['x'], ax['z']]).T[tree.query(mid)[1]]
        if facing @ (near - mid) < 0:
            ang += np.pi
        out.append(dict(id=key, x=round(float(mid[0]), 2), y=round(ground, 2), z=round(float(mid[1]), 2), rumbo=round(ang, 4),
                        frente=round(float(np.hypot(*u)), 2), fondo=round(float(np.hypot(*w)), 2),
                        alero=round(max(eave, 2.2), 2), tejado=round(float(np.clip(ridge - eave, 0.5, 4)), 2)))
        print('edificio', key[:18], f"{out[-1]['frente']} x {out[-1]['fondo']} m, alero {eave:.1f}, cumbrera {ridge:.1f}")
write_json(OUT / 'edificios.json', dict(licencia='ODbL 1.0', fuente='© colaboradores de OpenStreetMap, Overture Maps Foundation; alturas: IGN Francia, LiDAR HD', edificios=out))

# Recuadros de las imágenes, para el sombreador del terreno.
corners = lambda b: [round(float(v), 2) for v in (*to_local(b[0], b[3]), *to_local(b[2], b[1]))]
write_json(ROOT / 'src' / 'world' / 'extents.json', dict(cerca=corners(BOX), lejos=corners(FAR)))

# Árboles: cada copa es un máximo local de la altura de vegetación.
soft = gaussian_filter(H.a, 0.8)
size = soft.shape[0]
peak = np.zeros_like(soft, bool)
for lo, hi, win in ((2.5, 8, 3), (8, 16, 5), (16, 60, 7)):
    peak |= (soft == maximum_filter(soft, size=win)) & (soft >= lo) & (soft < hi)
r, c = np.nonzero(peak)
e, n = BOX[0] + c + 0.5, BOX[3] - r - 0.5
x, z = to_local(e, n)
d, i = tree.query(np.column_stack([x, z]))
edge = d - ax['width'][i] / 2
blocked = shapely.union_all([k.buffer(1.5) for k in kept]) if kept else shapely.Point()
vias = json.loads((OUT / 'vias.json').read_text())
decks = [shapely.Polygon(np.load(WORK / 'tablero.npy'))] + [
    shapely.Polygon([(f[0], f[1]) for f in t['filas']] + [(f[2], f[3]) for f in t['filas'][::-1]]) for t in vias['tableros'] if t['tipo'] == 'camino']
keep = (edge > 1.6) & ~shapely.contains_xy(blocked, e, n) & ~shapely.contains_xy(shapely.union_all(decks).buffer(1), x, z) & (H.a[r, c] < 45)
keep &= np.load(WORK / 'agua.npy')[r, c] < 100
ortho = np.asarray(Image.open(RAW / 'orto' / 'cerca.jpg').convert('RGB')).astype('f4')
k = ortho.shape[0] // size
ortho = np.stack([gaussian_filter(ortho.reshape(size, k, size, k, 3).mean((1, 3))[:, :, q], 1.5) for q in range(3)], -1)
# Especie: la ortofoto de verano muestra bosque caducifolio. Solo es conífera donde BD TOPO lo dice.
fir = np.zeros(len(e), bool)
for f in json.loads((RAW / 'ign' / 'zone_de_vegetation.json').read_text())['features']:
    if 'conif' in (f['properties'].get('nature') or '').lower():
        fir |= shapely.contains_xy(project(shapely.force_2d(shapely.from_geojson(json.dumps(f['geometry'])))), e, n)
rec = np.zeros(int(keep.sum()), dtype=[('x', '<i2'), ('y', '<i2'), ('z', '<i2'), ('h', 'u1'), ('kind', 'u1'), ('rgb', 'u1', 3), ('pad', 'u1')])
rec['x'], rec['z'] = np.round(x[keep] * 10), np.round(z[keep] * 10)
rec['y'] = np.round((T.at(e, n)[keep] - H0) * 10)
rec['h'] = np.clip(np.round(H.a[r, c][keep] * 5), 0, 255)
rec['kind'] = ~fir[keep]
rec['rgb'] = ortho[r, c][keep]
(OUT / 'arboles.bin').write_bytes(gzip.compress(struct.pack('<4sI', b'GARB', len(rec)) + rec.tobytes(), 9, mtime=0))
print(len(rec), 'árboles; altura mediana', np.median(H.a[r, c][keep]).round(1), 'm; coníferas', int(fir[keep].sum()))
