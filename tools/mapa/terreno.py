"""Consulta de las mallas continuas: `T` suelo sin carreteras, `COPA` altura de copas, en metros locales."""
import numpy as np

from mosaico import FRES, FX0, FZ0, X0, Z0, opened
from zona import H0

_m = {}


def _get(name):
    if name not in _m:
        _m[name] = opened(name, 'r')
    return _m[name]


def sample(name, x, z, ox, oz, res):
    a = _get(name)
    x, z = np.asarray(x, 'f8'), np.asarray(z, 'f8')
    c, r = np.clip((x - ox) / res, 0, a.shape[1] - 1.001), np.clip((z - oz) / res, 0, a.shape[0] - 1.001)
    i, j = c.astype(int), r.astype(int)
    u, v = c - i, r - j
    return (a[j, i] * (1 - u) + a[j, i + 1] * u) * (1 - v) + (a[j + 1, i] * (1 - u) + a[j + 1, i + 1] * u) * v


def lejos(x, z):
    return sample('L', x, z, FX0, FZ0, FRES) - H0


def T(x, z):
    """Altura del terreno (altitud − 580). Donde no hay malla fina, la gruesa."""
    x, z = np.asarray(x, 'f8'), np.asarray(z, 'f8')
    near = sample('T', x, z, X0, Z0, 1)
    low = (near < 300) | (sample('T', np.floor(x), np.floor(z), X0, Z0, 1) < 300) | (sample('T', np.ceil(x), np.ceil(z), X0, Z0, 1) < 300)
    if np.any(low):
        # Cerca del borde de los datos la interpolación mezclaría con ceros.
        return np.where(low, lejos(x, z), near - H0)
    return near - H0


def COPA(x, z):
    a = _get('H')
    i = np.clip(np.round(np.asarray(x) - X0).astype(int), 0, a.shape[1] - 1)
    j = np.clip(np.round(np.asarray(z) - Z0).astype(int), 0, a.shape[0] - 1)
    return a[j, i] / 5
