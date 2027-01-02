"""Plano de comprobación: relieve sombreado o foto con la red encima. `ver.py salida.png lat,lon[,radio] …`"""
import pickle
import sys

import numpy as np
from PIL import Image, ImageDraw

from mosaico import X0, Z0, opened
from terreno import T
from zona import *

r = pickle.loads((WORK / 'red.pkl').read_bytes())
tiles = []
for a in sys.argv[2:]:
    q = [float(v) for v in a.split(',')]
    x, z = map(float, ll_to_local(q[1], q[0]))
    R = q[2] if len(q) > 2 else 100
    g = np.linspace(-R, R, 500)
    X, Z = np.meshgrid(x + g, z + g)
    h = T(X, Z)
    gy, gx = np.gradient(h, g[1] - g[0])
    s = np.clip(140 + 90 * (gx + gy), 0, 255).astype('u1')
    O = opened('O' if (WORK / 'O.npy').exists() else 'O_es', 'r')
    c, w = ((X - X0) * 2).astype(int).clip(0, O.shape[1] - 1), ((Z - Z0) * 2).astype(int).clip(0, O.shape[0] - 1)
    photo = O[w, c]
    if not photo.any():
        photo = opened('O_es', 'r')[w, c]
    for im in (Image.fromarray(s).convert('RGB'), Image.fromarray(np.ascontiguousarray(photo))):
        d = ImageDraw.Draw(im)
        for t in r['tramos']:
            if np.hypot(t['x'] - x, t['z'] - z).min() < R * 1.5:
                d.line([((p - x + R) / R * 250, (v - z + R) / R * 250) for p, v in zip(t['x'], t['z'])], fill=(255, 0, 0) if t['rango'] >= 5 else (255, 200, 0), width=2)
        tiles.append(im)
n = 4
out = Image.new('RGB', (n * 500, -(-len(tiles) // n) * 500))
for i, im in enumerate(tiles):
    out.paste(im, (i % n * 500, i // n * 500))
out.save(sys.argv[1])
