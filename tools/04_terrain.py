"""Malla única del terreno: densa junto a la carretera y suelta a lo lejos, sin saltos entre niveles.

Los bordes de la calzada son vértices de la malla, así que el suelo llega exactamente hasta el asfalto.
"""
import gzip
import json
import struct

import numpy as np
import pyarrow.parquet as pq
import shapely
from PIL import Image
from scipy.ndimage import binary_dilation, gaussian_filter, map_coordinates
from scipy.spatial import Delaunay, cKDTree

from common import BOX, FAR, H0, K, OUT, RAW, WORK, Raster, load, project, smooth_step, to_local, to_utm

rng = np.random.default_rng(1)
T, H, L = load('MNT'), load('MNH'), load('lejos', FAR)
ax = np.load(WORK / 'eje.npz')
x, y, z, heading, bank, width, bridge = (ax[k] for k in ('x', 'y', 'z', 'heading', 'bank', 'width', 'bridge'))
vias = json.loads((OUT / 'vias.json').read_text())
nrm = np.column_stack([np.sin(heading), np.cos(heading)])  # hacia la derecha
centre = np.column_stack([x, z])


def edge(side):
    o = side * width / 2
    return np.column_stack([centre + nrm * o[:, None], y + bank * o])


left, right = edge(-1), edge(1)
road = shapely.Polygon(np.vstack([left[:, :2], right[::-1, :2]]))
shapely.prepare(road)
tree = cKDTree(centre)


def road_info(p):
    """Distancia al borde, altura de ese borde y si está en el puente."""
    d, i = tree.query(p)
    r = ((p - centre[i]) * nrm[i]).sum(1)
    return d - width[i] / 2, y[i] + bank[i] * np.clip(r, -width[i] / 2, width[i] / 2), bridge[i], i


def height(p):
    e, n = to_utm(p[:, 0], p[:, 1])
    inside = np.minimum.reduce([e - BOX[0], BOX[2] - e, n - BOX[1], BOX[3] - n])
    near = T.at(e, n)
    w = smooth_step(0, 60, inside)
    return near * w + L.at(e, n) * (1 - w) - H0


def grid(step, box, jitter=0.0):
    a = np.arange(box[0], box[2], step)
    b = np.arange(box[1], box[3], step)
    g = np.stack(np.meshgrid(a, b), -1).reshape(-1, 2).astype(float)
    g[:, 0] += (np.round((g[:, 1] - box[1]) / step) % 2) * step / 2
    return g + rng.uniform(-jitter, jitter, g.shape) * step


x0, z1 = to_local(BOX[0], BOX[1]); x1, z0 = to_local(BOX[2], BOX[3])
fx0, fz1 = to_local(FAR[0] + 30, FAR[1] + 30); fx1, fz0 = to_local(FAR[2] - 30, FAR[3] - 30)
NEAR = (float(x0), float(z0), float(x1), float(z1))
margin = lambda p, b: np.minimum.reduce([p[:, 0] - b[0], b[2] - p[:, 0], p[:, 1] - b[1], b[3] - p[:, 1]])
road_box = (x.min() - 50, z.min() - 50, x.max() + 50, z.max() + 50)

# Anillos de densidad decreciente. Cada uno se queda fuera del anterior.
layers = []
g = grid(1.0, road_box); d = road_info(g)[0]; layers.append(g[(d > 0.9) & (d < 11)])
g = grid(2.0, road_box, 0.1); d = road_info(g)[0]; layers.append(g[(d >= 11.5) & (d < 42)])
g = grid(4.5, NEAR, 0.15); d = road_info(g)[0]; layers.append(g[(d >= 44) & (d < 170)])
g = grid(9.0, NEAR, 0.15); d = road_info(g)[0]; layers.append(g[(d >= 174) & (margin(g, NEAR) > 0)])
g = grid(40.0, (-2600, -2600, 2600, 2600), 0.2); m = margin(g, NEAR); layers.append(g[m < -12])
g = grid(110.0, (float(fx0), float(fz0), float(fx1), float(fz1)), 0.2); layers.append(g[margin(g, (-2640, -2640, 2640, 2640)) < 0])
free = np.vstack(layers)
free = free[~shapely.contains_xy(road, free[:, 0], free[:, 1])]

solid = ~bridge
rim = np.vstack([left[solid], right[solid]])
pts = np.vstack([rim[:, :2], free])
h = np.empty(len(pts))
h[:len(rim)] = rim[:, 2]
f = height(free)
d, edge_h, over, i = road_info(free)
span = np.flatnonzero(bridge)
depth = np.where(over, np.minimum(i - span[0], span[-1] - i) + 1, 0)  # metros dentro del puente
near = (d < 4) & (depth < 5)
# Junto al borde, el terreno arranca a la altura del asfalto y vuelve al LiDAR en 3 m.
k = (1 - smooth_step(0.5, 3.5, d[near])) * (1 - smooth_step(2, 5, depth[near]))
f[near] = f[near] * (1 - k) + (edge_h[near] - 0.04 - 0.02 * np.clip(d[near], 0, 2)) * k
rows = vias['tableros'][0]['filas']
ring = [centre[i] + nrm[i] * o for i, o, _ in rows] + [centre[i] + nrm[i] * o for i, _, o in rows[::-1]]
deck = shapely.Polygon(ring)
np.save(WORK / 'tablero.npy', np.array(ring))
under = shapely.contains_xy(deck, free[:, 0], free[:, 1])
f[under] = np.minimum(f[under], edge_h[under] - 0.06 - 0.84 * smooth_step(2, 5, depth[under]))
h[len(rim):] = f

tri = Delaunay(pts).simplices
q = pts[tri].mean(1)
n = len(rim)
inner = (tri < n).all(1) & shapely.contains_xy(road, q[:, 0], q[:, 1])
# Los tramos de borde deben ser aristas de la malla; si no, habría rendijas.
tri = tri[~inner]
edges = {tuple(sorted(e)) for t in tri[(tri < n).sum(1) >= 2] for e in ((t[0], t[1]), (t[1], t[2]), (t[0], t[2]))}
idx = np.flatnonzero(solid)
m = len(idx)
miss = sum((a + o, a + o + 1) not in edges for o in (0, m) for a in range(m - 1) if idx[a + 1] == idx[a] + 1)
print('aristas de borde que faltan:', miss)
assert miss == 0
a, b, c = pts[tri[:, 0]], pts[tri[:, 1]], pts[tri[:, 2]]
area = (b[:, 0] - a[:, 0]) * (c[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (c[:, 0] - a[:, 0])
tri[area > 0] = tri[area > 0][:, [0, 2, 1]]  # cara vista hacia arriba
tri = tri[np.abs(area) > 1e-6]
# Sin los triángulos que cierran el contorno: cruzarían todo el mapa como un muro.
longest = np.max([np.hypot(*(pts[tri[:, i]] - pts[tri[:, j]]).T) for i, j in ((0, 1), (1, 2), (0, 2))], 0)
tri = tri[longest < 400]

# Trozos: cuadros de 250 m cerca y de 2 km lejos, para no dibujar lo que no se ve.
q = pts[tri].mean(1)
close = (margin(q, NEAR) > 0)
key = np.where(close, (np.floor(q[:, 0] / 250) + 50) * 1000 + np.floor(q[:, 1] / 250) + 50,
               1e6 + (np.floor(q[:, 0] / 4000) + 50) * 1000 + np.floor(q[:, 1] / 4000) + 50)
order = np.argsort(key, kind='stable')
tri, key = tri[order], key[order]
_, first = np.unique(key, return_index=True)
count = np.diff(np.append(first, len(tri)))
chunks = np.column_stack([first, count, (key[first] >= 1e6).astype(int)]).astype('<u4')
pos = np.column_stack([pts[:, 0], h, pts[:, 1]]).astype('<f4')
blob = struct.pack('<4sIII', b'GTER', len(pos), len(tri), len(chunks)) + chunks.tobytes() + pos.tobytes() + tri.astype('<u4').tobytes()
e, nn = to_utm(pts[:, 0], pts[:, 1])
q = tri[close[order]]
c = pts[q].mean(1); ce, cn = to_utm(c[:, 0], c[:, 1])
dist = road_info(c)[0]
err = np.abs(h[q].mean(1) + H0 - T.at(ce, cn))
for lo, hi in ((4, 11), (11, 42), (42, 170)):
    v = err[(dist > lo) & (dist < hi)]
    print(f'error de la malla entre {lo} y {hi} m de la calzada: mediana {np.median(v)*100:.0f} cm, 95 % {np.percentile(v,95)*100:.0f} cm')
print(len(pos), 'vértices,', len(tri), 'triángulos,', len(chunks), 'trozos')

# Máscara del suelo, 1 m por píxel: rojo agua, verde grava y roca, azul bajo el bosque.
S = T.a.shape[0]
def paint(polys):
    from rasterio.features import rasterize
    from rasterio.transform import from_bounds
    polys = [p for p in polys if not p.is_empty]
    return rasterize(polys, (S * 2, S * 2), transform=from_bounds(*BOX, S * 2, S * 2)).reshape(S, 2, S, 2).mean((1, 3)) if polys else np.zeros((S, S))
water = [project(shapely.from_wkb(r['geometry'])) for r in pq.read_table(RAW / 'overture' / 'water.parquet').to_pylist()]
water = [g for g in water if g.geom_type in ('Polygon', 'MultiPolygon')]
fr = [project(shapely.force_2d(shapely.from_geojson(json.dumps(f['geometry'])))) for f in json.loads((RAW / 'ign' / 'surface_hydrographique.json').read_text())['features']]
W = np.clip(paint(water + fr), 0, 1)
im = np.asarray(Image.open(RAW / 'orto' / 'cerca.jpg').convert('RGB')).astype('f4') / 255
small = im.reshape(S, im.shape[0] // S, S, im.shape[1] // S, 3).mean((1, 3))
lum, sat = small.mean(-1), small.max(-1) - small.min(-1)
open_ = H.a < 0.5
bare = open_ * smooth_step(0.3, 0.45, lum) * (1 - smooth_step(0.1, 0.2, sat)) * (1 - W)
lanes = paint([shapely.LineString([to_utm(*p) for p in c['puntos']]).buffer(c['ancho'] / 2 * 0.9) for c in vias['caminos'] if c['clase'] in ('service', 'track', 'residential', 'unclassified')])
bare = np.maximum(gaussian_filter(bare, 0.8), lanes * (1 - W))
wood = gaussian_filter((H.a > 2.5).astype('f4'), 1.2)
mask = (np.stack([gaussian_filter(W, 0.6), np.clip(bare, 0, 1), wood], -1) * 255).astype('u1')
Image.fromarray(mask).save(OUT / 'mascara.jpg', quality=88, subsampling=0)
np.save(WORK / 'agua.npy', mask[:, :, 0])
# Un octeto por vértice para la física: cuánta grava hay debajo.
gravel = np.clip(Raster(mask[:, :, 1].astype('f4'), BOX).at(*to_utm(pts[:, 0], pts[:, 1])), 0, 255)
e, nn = to_utm(pts[:, 0], pts[:, 1])
gravel[(e < BOX[0]) | (e > BOX[2]) | (nn < BOX[1]) | (nn > BOX[3])] = 0
(OUT / 'terreno.bin').write_bytes(gzip.compress(blob + gravel.astype('u1').tobytes(), 9, mtime=0))
print('agua', round(float(W.mean()), 3), 'grava', round(float(bare.mean()), 3), 'bosque', round(float(wood.mean()), 3))

# Ortofoto sin sombras duras ni calzada: lo tapado se rellena con el suelo despejado de alrededor.
two = lambda a: np.kron(a, np.ones((2, 2), a.dtype))
rows = np.vstack([left[:, :2], right[::-1, :2]])
strip = paint([shapely.Polygon(np.column_stack(to_utm(rows[:, 0], rows[:, 1]))).buffer(0.7)]) > 0.2
lum2 = gaussian_filter(im.mean(-1), 1)
ee, nn = np.meshgrid(BOX[0] + np.arange(S) + 0.5, BOX[3] - np.arange(S) - 0.5)
close = (tree.query(np.column_stack(to_local(ee.ravel(), nn.ravel())))[0] < 45).reshape(S, S)
bad = two(strip) | ((lum2 < 0.17) & two((H.a < 2.5) & (W < 0.2) & close))
bad = binary_dilation(bad, iterations=1)
good = (~bad & two(H.a < 2.5) & two(W < 0.1)).astype('f4')
fill = np.zeros_like(im); got = np.zeros(bad.shape, 'f4')
for sg in (3, 9, 30, 90):
    w = gaussian_filter(good, sg)
    for c in range(3):
        v = gaussian_filter(im[:, :, c] * good, sg) / np.maximum(w, 1e-6)
        fill[:, :, c] = np.where(got > 0, fill[:, :, c], v)
    got = np.maximum(got, (w > 0.06).astype('f4'))
soft = gaussian_filter(bad.astype('f4'), 1.2)[..., None]
out = im * (1 - soft) + fill * soft
Image.fromarray((np.clip(out, 0, 1) * 255).astype('u1')).save(OUT / 'suelo.jpg', quality=80)
