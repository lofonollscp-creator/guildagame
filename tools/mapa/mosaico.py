"""Lleva relieve, copas y ortofoto a mallas continuas en metros locales (data/raw/mapa/*.npy)."""
import json
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely
from PIL import Image
from pyproj import Transformer
from rasterio.features import rasterize
from rasterio.transform import Affine
from scipy.ndimage import binary_dilation, binary_erosion, binary_opening, distance_transform_edt, gaussian_filter, map_coordinates, median_filter

from zona import *

X0, Z0, NX, NZ = -31 * TILE, -54 * TILE, 74 * TILE, 92 * TILE
# Recuadro lejano, a 16 m.
FX0, FZ0, FNX, FNZ, FRES = -26112, -33792, 3760, 3968, 16
L93 = Transformer.from_crs(25831, 2154, always_xy=True)


def opened(name, mode='r+'):
    return np.load(WORK / f'{name}.npy', mmap_mode=mode)


def create(name, shape, dtype, fill=None):
    a = np.lib.format.open_memmap(WORK / f'{name}.npy', 'w+', dtype, shape)
    if fill is not None:
        a[:] = fill


def fit(fn, x0, x1, z0, z1):
    """Aproxima una proyección por un polinomio de segundo grado en el recuadro: error de milímetros."""
    u, v = np.meshgrid(np.linspace(-1, 1, 7), np.linspace(-1, 1, 7))
    base = lambda u, v: np.stack([np.ones_like(u), u, v, u * u, u * v, v * v, u ** 3, u * u * v, u * v * v, v ** 3], -1)
    cx, cz, hx, hz = (x0 + x1) / 2, (z0 + z1) / 2, max((x1 - x0) / 2, 1), max((z1 - z0) / 2, 1)
    a, b = fn(cx + u.ravel() * hx, cz + v.ravel() * hz)
    M = np.linalg.lstsq(base(u.ravel(), v.ravel()), np.column_stack([a, b]), rcond=None)[0]

    def go(xs, zs):
        U, V = np.meshgrid((xs - cx) / hx, (zs - cz) / hz)
        q = base(U, V) @ M
        return q[..., 0], q[..., 1]
    return go


TO = {'l93': lambda x, z: L93.transform(*local_to_utm(x, z)), 'utm': local_to_utm,
      'll': lambda x, z: TO_UTM.transform(*local_to_utm(x, z), direction='INVERSE')}


def warp(src, crs, box, name, res, origin=None, order=1):
    """Pega un bloque (`box` en su proyección, fila 0 al norte) en la malla `name` de paso `res`."""
    ox, oz = origin or (X0, Z0)
    dst = opened(name)
    inv = {'l93': lambda a, b: utm_to_local(*L93.transform(a, b, direction='INVERSE')), 'utm': utm_to_local, 'll': ll_to_local}[crs]
    cx, cz = inv(np.array([box[0], box[2], box[2], box[0]]), np.array([box[1], box[1], box[3], box[3]]))
    half = 0.5 * res if dst.ndim == 3 else 0
    c0, c1 = max(0, int((cx.min() - ox) / res) - 1), min(dst.shape[1], int((cx.max() - ox) / res) + 2)
    r0, r1 = max(0, int((cz.min() - oz) / res) - 1), min(dst.shape[0], int((cz.max() - oz) / res) + 2)
    if c1 <= c0 or r1 <= r0:
        return
    xs, zs = ox + np.arange(c0, c1) * res + half, oz + np.arange(r0, r1) * res + half
    a, b = fit(TO[crs], xs[0], xs[-1], zs[0], zs[-1])(xs, zs)
    ok = (a >= box[0]) & (a < box[2]) & (b >= box[1]) & (b < box[3])
    col = (a - box[0]) / (box[2] - box[0]) * src.shape[1] - 0.5
    row = (box[3] - b) / (box[3] - box[1]) * src.shape[0] - 0.5
    out = dst[r0:r1, c0:c1]
    if src.ndim == 3:
        for k in range(3):
            v = map_coordinates(src[:, :, k], [row[ok], col[ok]], order=1, mode='nearest')
            out[:, :, k][ok] = v
    else:
        v = map_coordinates(src, [row[ok], col[ok]], order=order, mode='nearest')
        good = np.isfinite(v)
        t = np.array(out[ok]); t[good] = v[good]; out[ok] = t.astype(dst.dtype)


def asc(path):
    raw = path.read_bytes()
    raw = raw[raw.index(b'ncols'):]
    head, rows = {}, raw.split(b'\n', 7)
    for i in range(7):
        q = rows[i].split()
        if len(q) != 2 or not q[0].isalpha() and q[0] != b'NODATA_value':
            break
        head[q[0].decode().lower()] = float(q[1])
    skip = len(head)
    text = b'\n'.join(rows[skip:]).split(b'--wcs')[0]
    a = np.array(text.split(), 'f4').reshape(int(head['nrows']), int(head['ncols']))
    dx = head.get('cellsize', head.get('dx'))
    dy = head.get('dy', dx)
    x, y = head['xllcorner'], head['yllcorner']
    a[a < -50] = np.nan
    return a, (x, y, x + dx * a.shape[1], y + dy * a.shape[0])


def clean(a, p):
    """El LiDAR trae copas y tejados tomados por suelo: donde sobresalen del RGE ALTI, manda este."""
    r = np.fromfile(WORK / 'RGE' / p.name, '<f4').reshape(500, 500)
    r = gaussian_filter(np.kron(np.where(r > 1, r, np.nan), np.ones((2, 2), 'f4')), 1)
    d = a - r
    near = median_filter(np.nan_to_num(d[::8, ::8]), 9)          # diferencia normal entre los dos, en la zona
    near = np.kron(near, np.ones((8, 8), 'f4'))[:1000, :1000]
    bump = binary_dilation(binary_opening((d - near > 1.6) | (d - near < -6), iterations=1), iterations=4)
    w = np.clip(gaussian_filter(bump.astype('f4'), 1.5) * 1.4, 0, 1)
    out = a * (1 - w) + (r + near) * w
    return np.where(np.isfinite(out), out, a)


def one(job):
    kind, path = job
    p = WORK / kind / path
    if kind in ('MNT', 'MNH'):
        x, y = map(int, p.stem.split('_'))
        a = np.fromfile(p, '<f4').reshape(1000, 1000)
        a[a < -50] = np.nan
        if kind == 'MNT':
            a[a == 0] = np.nan
            a = clean(a, p)
            warp(a, 'l93', (x, y, x + 1000, y + 1000), 'T_fr', 1)
        else:
            warp(np.clip(np.nan_to_num(a), 0, 50) * 5, 'l93', (x, y, x + 1000, y + 1000), 'H', 1)
    elif kind.startswith('orto'):
        x, y = map(int, p.stem.split('_'))
        im = np.asarray(Image.open(p).convert('RGB'))
        if kind == 'orto_es':
            warp(im, 'utm', (x, y, x + 1000, y + 1000), 'O_es', 0.5)
        else:
            warp(im, 'l93', (x, y, x + 1000, y + 1000), 'O', 0.5)
    elif kind == 'MDT':
        a, box = asc(p)
        bad = np.isnan(a)
        a = gaussian_filter(np.where(bad, 0, a), (0.8, 1.2)) / np.maximum(gaussian_filter((~bad).astype('f4'), (0.8, 1.2)), 1e-3)
        a[bad] = np.nan
        warp(a, 'll', box, 'T_es', 1)
    return 1


def side(i, j):
    """Distancia con signo a la frontera (positiva en Francia) en una pieza, en metros."""
    fr = shapely.geometry.shape(json.loads((WORK / 'pais.json').read_text())['FR'])
    pad = 64
    box = shapely.box(X0 + i * TILE - pad, Z0 + j * TILE - pad, X0 + (i + 1) * TILE + pad, Z0 + (j + 1) * TILE + pad)
    g = fr & box
    n = TILE + 2 * pad
    if g.is_empty:
        return None, -1
    if g.area > box.area - 1:
        return None, 1
    m = rasterize([g], (n, n), transform=Affine(1, 0, box.bounds[0] - .5, 0, 1, box.bounds[1] - .5)).astype(bool)
    d = distance_transform_edt(m) - distance_transform_edt(~m)
    return d[pad:-pad, pad:-pad], 0


def join(j):
    """Une el relieve de los dos países con una transición de 50 m sobre la frontera."""
    T, F, E = opened('T'), opened('T_fr', 'r'), opened('T_es', 'r')
    for i in range(NX // TILE):
        q = np.s_[j * TILE:(j + 1) * TILE, i * TILE:(i + 1) * TILE]
        f, e = np.array(F[q]), np.array(E[q])
        # En el filo de los datos la interpolación baja en rampa hacia cero: se descarta una franja.
        z0, x0 = max(0, j * TILE - 32), max(0, i * TILE - 32)
        wide = np.array(E[z0:(j + 1) * TILE + 32, x0:(i + 1) * TILE + 32]) > 500
        ve = binary_erosion(wide, iterations=24, border_value=1)[j * TILE - z0:, i * TILE - x0:][:TILE, :TILE]
        vf = f > 300
        if not vf.any() and not ve.any():
            continue
        d, k = side(i, j)
        w = np.full(f.shape, float(k > 0), 'f4') if d is None else smooth_step(-25, 25, d).astype('f4')
        if d is not None and vf.any():
            # El LiDAR francés pasa un poco a Aran: se aprovecha hasta donde llega.
            w = np.maximum(w, smooth_step(4, 40, distance_transform_edt(binary_erosion(vf, iterations=2, border_value=1))).astype('f4'))
        w = np.where(ve, w, 1) * vf
        T[q] = np.where(vf | ve, f * w + e * (1 - w), 0)
    return 1


def join_photo(j):
    """Ortofoto aranesa sobre la francesa, con 12 m de transición."""
    O, OE = opened('O'), opened('O_es', 'r')
    for i in range(NX // TILE):
        h = np.s_[j * 2 * TILE:(j + 1) * 2 * TILE, i * 2 * TILE:(i + 1) * 2 * TILE]
        b = np.array(OE[h])
        if not b.any():
            continue
        a = np.array(O[h])
        d, k = side(i, j)
        w = np.full(a.shape[:2], float(k > 0), 'f4') if d is None else np.kron(smooth_step(-6, 6, d).astype('f4'), np.ones((2, 2), 'f4'))
        w = np.where(b.any(-1), w, 1) * a.any(-1)
        O[h] = (a * w[..., None] + b * (1 - w[..., None])).astype('u1')
    return 1


def far():
    create('L', (FNZ, FNX), '<f4', 0)
    create('LO', (FNZ * 2, FNX * 2, 3), 'u1')
    create('LC', (FNZ * 2, FNX * 2, 3), 'u1')
    a, box = asc(WORK / 'lejos' / 'es.asc')
    # El recorte español va en el huso 30.
    Z30 = Transformer.from_crs(25831, 25830, always_xy=True)
    L = opened('L')
    xs, zs = FX0 + np.arange(FNX) * FRES, FZ0 + np.arange(FNZ) * FRES
    X, Z = np.meshgrid(xs, zs)
    u, v = Z30.transform(*local_to_utm(X, Z))
    L[:] = np.nan_to_num(map_coordinates(np.nan_to_num(a), [(box[3] - v) / (box[3] - box[1]) * a.shape[0] - .5, (u - box[0]) / (box[2] - box[0]) * a.shape[1] - .5], order=1, mode='constant'))
    for p in sorted((WORK / 'lejos').glob('mnt_*.bil')):
        x, y = map(int, p.stem.split('_')[1:])
        q = np.fromfile(p, '<f4').reshape(600, 600)
        q[q < 1] = np.nan
        warp(q, 'l93', (x, y, x + 6000, y + 6000), 'L', FRES, (FX0, FZ0))
    for pat, crs, name in (('orto_*.jpg', 'l93', 'LO'), ('cat_*.jpg', 'utm', 'LC')):
        for p in sorted((WORK / 'lejos').glob(pat)):
            x, y = map(int, p.stem.split('_')[1:])
            warp(np.asarray(Image.open(p).convert('RGB')), crs, (x, y, x + 6000, y + 6000), name, FRES / 2, (FX0, FZ0))


if __name__ == '__main__':
    step = sys.argv[1]
    if step == 'lejos':
        far()
        L = opened('L', 'r'); print('lejos', L.min(), L.max(), (L < 1).mean())
    elif step == 'union':
        if sys.argv[2] == 'T':
            create('T', (NZ, NX), '<f4')
        with ProcessPoolExecutor(3) as pool:
            print('unión', sum(pool.map(join if sys.argv[2] == 'T' else join_photo, range(NZ // TILE))))
    else:
        shapes = {'MNT': ('T_fr', (NZ, NX), '<f4'), 'MDT': ('T_es', (NZ, NX), '<f4'), 'MNH': ('H', (NZ, NX), 'u1'),
                  'orto_fr': ('O', (NZ * 2, NX * 2, 3), 'u1'), 'orto_es': ('O_es', (NZ * 2, NX * 2, 3), 'u1')}
        create(*shapes[step])
        files = [(step, p.name) for p in sorted((WORK / step).iterdir()) if p.suffix != '.tmp']
        with ProcessPoolExecutor(3) as pool:
            print(step, sum(pool.map(one, files, chunksize=4)))
