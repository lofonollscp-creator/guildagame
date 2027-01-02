"""Iglesias: nave y campanario. En Francia el campanario sale del LiDAR; en Aran, donde no lo hay, de una lista corta y una regla."""
import unicodedata

import numpy as np
import shapely
from scipy.ndimage import label

from terreno import COPA

# Planta (4 u 8 lados), lado, altura hasta el alero, pendiente del chapitel y extremo de la nave.
# Valores aproximados, sin medir ni contrastar con fotos; posición por la orientación canónica (ábside al este).
ARAN = {
    'miqueu': (8, 7.5, 19, 2.6, 'O'), 'bossost': (4, 5.5, 17, 1.0, 'E'), 'arties': (4, 6, 18, 2.4, 'O'), 'andreu': (8, 7, 18, 1.5, 'O'),
    'unha': (8, 5.5, 14, 2.8, 'O'), 'gausach': (8, 6, 15, 3.4, 'O'), 'garos': (4, 6.5, 16, 2.4, 'O'), 'mijaran': None, 'sernilh': (4, 5, 13, 2.8, 'O'),
    'joan baptista': (4, 5.5, 15, 2.4, 'O'), 'vilamos': (4, 5, 12, 2.6, 'O'), 'feliu': (8, 6, 15, 3.2, 'O'), 'escunhau': (8, 5.5, 14, 3.0, 'O'),
}
plain = lambda s: unicodedata.normalize('NFD', s or '').encode('ascii', 'ignore').decode().lower()


def prism(x, z, side, sides, ang):
    r = side / 2 / np.cos(np.pi / sides)
    a = ang + np.pi / sides + np.arange(sides) * 2 * np.pi / sides
    return shapely.Polygon(np.column_stack([x + r * np.cos(a), z + r * np.sin(a)]))


def tower(x, z, side, sides, ang, eave, slope):
    from edificios import ALERO, S
    return prism(x, z, side, sides, ang), S['torre'], dict(eave=float(eave), slope=float(np.clip(slope, .3, 6)), aristas=ALERO, kind='cuatro')


def buttressed(q):
    """Nave sin sus contrafuertes, si la huella los lleva dibujados."""
    if q.area < 150 or len(q.exterior.coords) < 14:
        return None
    core = q.buffer(-2, join_style='mitre').buffer(2, join_style='mitre')
    if core.geom_type == 'MultiPolygon':
        core = max(core.geoms, key=lambda a: a.area)
    core = core.simplify(1)
    hull = core.convex_hull.buffer(-.6, join_style='mitre')
    return hull if hull.area > .6 * q.area and core.area > .85 * hull.area else None


def measured(g, ang):
    """Campanario medido: la mancha que sobresale de la nave."""
    a, b, c, d = g.buffer(1).bounds
    xs, zs = np.arange(np.floor(a), c + 1), np.arange(np.floor(b), d + 1)
    X, Z = np.meshgrid(xs, zs)
    m = shapely.contains_xy(g.buffer(.3), X, Z)
    h = np.where(m, COPA(X, Z), 0)
    if m.sum() < 20:
        return None
    med, top = np.percentile(h[m], 55), h.max()
    if top - med < 3.5:
        return None
    lab, _ = label(h > med + .42 * (top - med))
    q = lab == lab[np.unravel_index(h.argmax(), h.shape)]
    n = q.sum()
    if n < 4 or n > 130 or n > .5 * m.sum():
        return None
    v = h[q]
    side = float(np.clip(np.sqrt(n) + .4, 2.6, 9))
    x, z = float(X[q].mean()), float(Z[q].mean())
    low, peak = np.percentile(v, 30), v.max()
    if n < 12 or np.ptp(X[q]) > 2.4 * max(np.ptp(Z[q]), 1) or np.ptp(Z[q]) > 2.4 * max(np.ptp(X[q]), 1):
        # Espadaña: un muro alto y delgado.
        pts = shapely.MultiPoint(np.column_stack([X[q], Z[q]])).buffer(.6)
        r = shapely.oriented_envelope(pts)
        from edificios import S
        return r, S['torre'], dict(eave=float(np.percentile(v, 60)), slope=.9)
    slope = (peak - low) / (side / 2)
    return tower(x, z, side, 4, ang, low, max(slope, .5))


def bodies(key, g, country, tags, h):
    from edificios import S, axis, no_holes, split
    name = plain(f"{tags.get('name:oc', '')} {tags.get('name', '')}")
    ux, uz, l, w = axis(g)
    ang = float(np.arctan2(uz, ux))
    nave = []
    for p in no_holes(g):
        for q in split(p):
            core = buttressed(q)
            if core is None:
                nave.append((q, S['iglesia'], {}))
            else:
                nave += [(core, S['iglesia'], {}), (q, S['iglesia'], dict(contrafuerte=True))]
    if country == 'FR':
        t = measured(g, ang)
        if t:
            return nave + [t]
        return nave
    nave = [(q, s, dict(eave=float(np.clip(.62 * axis(q)[3], 3.2, 8.5)), slope=1.0)) for q, s, _ in nave]
    row = next((v for k, v in ARAN.items() if k in name), (4, 4.6, 12, 2.6, 'O')) if g.area > 110 else None
    if row is None:
        return nave
    sides, side, top, slope, end = row
    side = min(side, .75 * w)
    c = shapely.get_coordinates(g)
    west = -1 if ux > 0 else 1
    k = west if end == 'O' else -west
    s = c @ [ux, uz] * k
    far = s.max()
    edge = c[s > far - 1.5].mean(0) if (s > far - 1.5).any() else c.mean(0)
    mid = np.array([g.centroid.x, g.centroid.y])
    d = np.array([ux, uz]) * k
    p = mid + d * ((edge - mid) @ d - side / 2 - .1)
    return nave + [tower(*p, side, sides, ang, top, slope)]
