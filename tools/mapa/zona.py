"""Zona completa: contorno, cuadrícula, proyección y utilidades del mapa grande."""
import json
import math
from pathlib import Path

import numpy as np
import shapely
from pyproj import Proj, Transformer

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / 'data' / 'raw'
WORK = RAW / 'mapa'
OUT = ROOT / 'public' / 'mundo' / 'mapa'
AREA = shapely.geometry.shape(json.loads((ROOT / 'data' / 'area.json').read_text()))
_b = AREA.bounds
LONLAT = (_b[0] - 0.03, _b[1] - 0.025, _b[2] + 0.03, _b[3] + 0.025)

# Mismo origen y factor de escala que el primer kilómetro: Pont de Rei.
E0, N0, H0 = 315005.0, 4746539.0, 580.0
TO_UTM = Transformer.from_crs(4326, 25831, always_xy=True)
_lon, _lat = Transformer.from_crs(25831, 4326, always_xy=True).transform(E0, N0)
K = Proj(25831).get_factors(_lon, _lat).meridional_scale * (1 - H0 / 6371000.0)
TILE = 512  # metros de lado de cada pieza


def utm_to_local(e, n):
    return (np.asarray(e) - E0) / K, -(np.asarray(n) - N0) / K


def local_to_utm(x, z):
    return np.asarray(x) * K + E0, N0 - np.asarray(z) * K


def ll_to_local(lon, lat):
    return utm_to_local(*TO_UTM.transform(lon, lat))


def project(geom):
    """De longitud y latitud a metros locales (x este, z sur)."""
    return shapely.transform(geom, lambda c: np.column_stack(ll_to_local(c[:, 0], c[:, 1])))


AREA_L = project(AREA)


def smooth_step(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


__all__ = [n for n in dir() if not n.startswith('_')]
