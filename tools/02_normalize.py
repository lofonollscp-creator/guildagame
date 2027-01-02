"""Pasa todos los relieves e imágenes a EPSG:25831 y mide el desfase de altitud entre países."""
import json

import numpy as np
import rasterio
import shapely
from PIL import Image
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject
from scipy.ndimage import gaussian_filter

from common import BOX, FAR, OUT, RAW, WORK, Raster, project, smooth_step, write_json

WORK.mkdir(parents=True, exist_ok=True)
boxes = json.loads((RAW / 'boxes.json').read_text())


def warp(a, src, src_crs, box, size, nodata=None, how=Resampling.bilinear):
    out = np.full((size, size), np.nan, 'f4')
    reproject(a.astype('f4'), out, src_transform=src, src_crs=src_crs, dst_transform=from_bounds(*box, size, size),
              dst_crs='EPSG:25831', resampling=how, src_nodata=nodata, dst_nodata=np.nan)
    return out


def bil(name, box):
    a = np.fromfile(RAW / 'relieve' / f'{name}.bil', '<f4')
    n = int(round(a.size ** 0.5))
    return a.reshape(n, n), from_bounds(*box, n, n)


def image(name, box, crs, to, size):
    im = np.asarray(Image.open(RAW / 'orto' / name).convert('RGB'))
    t = from_bounds(*box, im.shape[1], im.shape[0])
    return np.stack([warp(im[:, :, c], t, crs, to, size) for c in range(3)], -1)


# Recuadro detallado: un único levantamiento LiDAR a los dos lados de la frontera.
near = {}
for k in ('MNT', 'MNS', 'MNH'):
    a, t = bil(f'fr_{k}', boxes['near'])
    near[k] = warp(a, t, 'EPSG:2154', BOX, BOX[2] - BOX[0])
    assert np.isfinite(near[k]).all(), f'{k}: faltan datos'
    np.save(WORK / f'{k}.npy', near[k])
assert near['MNT'].min() > 500

# Contraste con el relieve español, solo donde es llano: su malla es de metros enteros.
with rasterio.open(RAW / 'relieve' / 'es_cerca.tif') as r:
    es = warp(r.read(1), r.transform, r.crs, BOX, near['MNT'].shape[0], nodata=0)
gy, gx = np.gradient(near['MNT'])
soft = gaussian_filter(near['MNT'], 2.5)
flat = (np.hypot(gx, gy) < 0.06) & np.isfinite(es) & (near['MNH'] < 0.3)
diff = (soft - es)[flat]
stats = dict(celdas=int(flat.sum()), mediana=round(float(np.median(diff)), 2), media=round(float(diff.mean()), 2), desviacion=round(float(diff.std()), 2))
write_json(WORK / 'desfase.json', stats)
print('altitud, LiDAR francés menos relieve español, en llano:', stats)

# Relieve lejano: cada país con el suyo, fundidos en una franja de 300 m.
N = 1000
a, t = bil('fr_lejos', boxes['far'])
fr = warp(np.where(a < -100, np.nan, a), t, 'EPSG:2154', FAR, N, nodata=np.nan)
with rasterio.open(RAW / 'relieve' / 'es_lejos.tif') as r:
    sp = warp(r.read(1), r.transform, r.crs, FAR, N, nodata=0)
print('lejos: Francia cubre', round(float(np.isfinite(fr).mean()), 3), 'España', round(float(np.isfinite(sp).mean()), 3))
from scipy.ndimage import distance_transform_edt
has = np.isfinite(fr) & (fr > 100)
w = smooth_step(0, 300, distance_transform_edt(has) * (FAR[2] - FAR[0]) / N)
far = np.where(has, np.nan_to_num(fr) * w + np.where(np.isfinite(sp), np.nan_to_num(sp), np.nan_to_num(fr)) * (1 - w), sp)
print('huecos', int((~np.isfinite(far)).sum()), 'altura', np.nanmin(far), np.nanmax(far))
if not np.isfinite(far).all():
    idx = distance_transform_edt(~np.isfinite(far), return_distances=False, return_indices=True)
    far = far[tuple(idx)]
np.save(WORK / 'lejos.npy', far.astype('f4'))

# Imagen lejana: ICGC donde llega y BD ORTHO en el resto, igualando color en la zona común.
SIZE = 2048
cat = image('lejos_cat.jpg', FAR, 'EPSG:25831', FAR, SIZE)
bd = image('lejos_fr.jpg', boxes['far'], 'EPSG:2154', FAR, SIZE)
void = lambda im: ~np.isfinite(im).all(-1) | (np.nan_to_num(im).min(-1) > 250) | (np.nan_to_num(im).max(-1) < 3)
vc, vb = gaussian_filter(void(cat).astype('f4'), 1) > 0.5, gaussian_filter(void(bd).astype('f4'), 1) > 0.5
both = ~vc & ~vb
print('imagen lejana: ICGC', round(float((~vc).mean()), 3), 'BD ORTHO', round(float((~vb).mean()), 3), 'común', round(float(both.mean()), 3))
bd = np.nan_to_num(bd)
for c in range(3):
    q = np.linspace(1, 99, 50)
    bd[:, :, c] = np.interp(bd[:, :, c], np.percentile(bd[both, c], q), np.percentile(cat[both, c], q))
w = smooth_step(0, 40, distance_transform_edt(~vc))[..., None]
w[vb] = 1
mix = np.nan_to_num(cat) * w + bd * (1 - w)
bad = vc & vb
if bad.any():
    idx = distance_transform_edt(bad, return_distances=False, return_indices=True)
    mix = mix[tuple(idx)]
OUT.mkdir(parents=True, exist_ok=True)
Image.fromarray(np.clip(mix, 0, 255).astype('u1')).save(OUT / 'lejos.jpg', quality=82)
