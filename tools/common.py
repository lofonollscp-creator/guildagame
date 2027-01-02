"""Zona, proyecciones y utilidades comunes del proceso de datos."""
import json
import math
from pathlib import Path

import numpy as np
from pyproj import Proj, Transformer
from scipy.ndimage import map_coordinates

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / 'data' / 'raw'
WORK = RAW / 'work'
OUT = ROOT / 'public' / 'mundo' / 'pont-de-rei'
OVERRIDES = json.loads((ROOT / 'data' / 'overrides.json').read_text())

# Recuadro detallado y recuadro lejano, en EPSG:25831 (ETRS89 / UTM 31N).
BOX = (314400, 4745900, 315700, 4747200)
FAR = (307000, 4738500, 323000, 4754500)
AXIS_ID = 'ba1b7436-5a18-4c6b-a8d4-e9c6d0ccf0f0'  # N-230 / N125 en Overture (OSM w432619935)

# Origen local: la línea de frontera sobre el eje. Nunca coordenadas UTM absolutas en la GPU.
E0, N0, H0 = 315005.0, 4746539.0, 580.0
R_EARTH = 6371000.0


def grid_scale() -> float:
    """Metros de proyección por metro de terreno, a la altitud del valle."""
    lon, lat = Transformer.from_crs(25831, 4326, always_xy=True).transform(E0, N0)
    k = Proj(25831).get_factors(lon, lat).meridional_scale
    return k * (1 - H0 / R_EARTH)


K = grid_scale()


def to_local(e, n):
    return (np.asarray(e) - E0) / K, -(np.asarray(n) - N0) / K


def to_utm(x, z):
    return np.asarray(x) * K + E0, N0 - np.asarray(z) * K


TO_UTM = Transformer.from_crs(4326, 25831, always_xy=True)


def project(geom):
    import shapely
    return shapely.transform(geom, lambda c: np.column_stack(TO_UTM.transform(c[:, 0], c[:, 1])))


class Raster:
    """Malla regular con consulta bilineal por coordenada UTM."""

    def __init__(self, data, box):
        self.a = data
        self.box = box
        self.res = (box[2] - box[0]) / data.shape[1]

    def at(self, e, n, order=1):
        col = (np.asarray(e) - self.box[0]) / self.res - 0.5
        row = (self.box[3] - np.asarray(n)) / self.res - 0.5
        return map_coordinates(self.a, [row, col], order=order, mode='nearest')


def load(name, box=BOX) -> Raster:
    return Raster(np.load(WORK / f'{name}.npy'), box)


def smooth_step(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')


__all__ = [n for n in dir() if not n.startswith('_')] + ['math']
