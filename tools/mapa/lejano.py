"""Relieve lejano: una malla de 128 m para todo y trozos de 2048 m con malla de 32 m y foto de 4 m por píxel."""
import io
import json
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation, binary_opening, gaussian_filter

from formato import pack
from mosaico import FNX, FNZ, FRES, FX0, FZ0, NX, NZ, X0, Z0, opened
from terreno import T, lejos
from zona import *

BIG = 2048


def webp(a, quality):
    b = io.BytesIO()
    Image.fromarray(np.clip(a, 0, 255).astype('u1')).save(b, 'WEBP', quality=quality, method=6)
    return np.frombuffer(b.getvalue(), 'u1')


def far_photo():
    """Foto de 8 m de toda la extensión: francesa donde hay, catalana en el resto."""
    fr, es = opened('LO', 'r'), opened('LC', 'r')
    a = np.array(fr)
    # Fuera de su país cada foto viene en blanco o en negro.
    blank = a.min(-1) > 250
    hole = (a.max(-1) < 4) | binary_dilation(binary_opening(blank, iterations=6), iterations=9) & (a.min(-1) > 235)
    a[hole] = es[hole]
    rest = (a.max(-1) < 4) | hole & (a.min(-1) > 250)
    a[rest] = (88, 92, 74)   # sin foto en ninguno de los dos
    print('sin foto', round(rest.mean() * 100, 1), '%')
    return a


def chunk(ij):
    i, j = ij
    x0, z0 = i * BIG, j * BIG
    g = np.arange(0, BIG + 1, 32.0)
    gx, gz = np.meshgrid(x0 + g, z0 + g)
    # Media de 32 m, para no llevarse crestas ni zanjas sueltas.
    h = np.mean([T(gx + a, gz + b) for a in (-8, 8) for b in (-8, 8)], 0)
    n = BIG // 4
    out = np.zeros((n, n, 3), 'f4')
    far = np.load(WORK / 'lejos8.npy', mmap_mode='r')
    c, r = int((x0 - FX0) / 8), int((z0 - FZ0) / 8)
    part = np.zeros((n // 2, n // 2, 3), 'u1')
    r0, r1, c0, c1 = max(r, 0), min(r + n // 2, far.shape[0]), max(c, 0), min(c + n // 2, far.shape[1])
    part[r0 - r:r1 - r, c0 - c:c1 - c] = far[r0:r1, c0:c1]
    out[:] = np.asarray(Image.fromarray(part).resize((n, n), Image.BICUBIC))
    O = opened('O', 'r')
    c, r, m = (x0 - X0) * 2, (z0 - Z0) * 2, BIG * 2
    r0, r1, c0, c1 = max(r, 0), min(r + m, O.shape[0]), max(c, 0), min(c + m, O.shape[1])
    if r1 > r0 and c1 > c0:
        p = np.zeros((n, n, 3), 'f4')
        q = O[r0:r1, c0:c1]
        q = q[:q.shape[0] // 8 * 8, :q.shape[1] // 8 * 8]
        small = q.reshape(q.shape[0] // 8, 8, q.shape[1] // 8, 8, 3)[:, ::2, :, ::2].astype('f4').mean((1, 3))
        p[(r0 - r) // 8:(r0 - r) // 8 + small.shape[0], (c0 - c) // 8:(c0 - c) // 8 + small.shape[1]] = small
        ok = (p.max(-1) > 4).astype('f4')[..., None]
        out = out * (1 - ok) + p * ok
    blob = pack({'alto': np.round(h * 10).astype('<i4'), 'foto': webp(out, 64)})
    (OUT / 'l').mkdir(parents=True, exist_ok=True)
    (OUT / 'l' / f'{i}_{j}.bin').write_bytes(blob)
    return ij, len(blob)


def main():
    far = far_photo()
    np.save(WORK / 'lejos8.npy', far)
    L = opened('L', 'r')
    step = 8
    h = gaussian_filter(np.asarray(L, 'f4'), 3)[::step, ::step] - H0
    h[np.asarray(L[::step, ::step]) < 1] = 0
    im = Image.fromarray(far).resize((far.shape[1] // 4, far.shape[0] // 4), Image.LANCZOS)
    blob = pack({'alto': np.round(h * 10).astype('<i4'), 'medidas': np.array(h.shape, '<i4'), 'caja': np.array([FX0, FZ0, FRES * step], '<i4'), 'foto': webp(np.asarray(im), 70)})
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'lejos.bin').write_bytes(blob)
    print('fondo', h.shape, im.size, len(blob) // 1000, 'KB', 'mín', h.min(), 'máx', h.max())
    from piezas import wanted
    near = {(i // 4 + a, j // 4 + b) for i, j in wanted() for a in (-2, -1, 0, 1, 2) for b in (-2, -1, 0, 1, 2)}
    near = sorted((i, j) for i, j in near if i * BIG >= FX0 and j * BIG >= FZ0 and (i + 1) * BIG < FX0 + FNX * FRES and (j + 1) * BIG < FZ0 + FNZ * FRES)
    with ProcessPoolExecutor(2) as pool:
        size = sum(b for _, b in pool.map(chunk, near, chunksize=4))
    (WORK / 'lejanos.json').write_text(json.dumps(near))
    print(len(near), 'trozos,', size // 1000000, 'MB')


if __name__ == '__main__':
    main()
