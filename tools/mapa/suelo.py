"""Altura definitiva: el relieve, con las carreteras asentadas en él. Una sola fórmula para asfalto, arcenes, marcas y objetos."""
import pickle

import numpy as np
import shapely

from terreno import T
from zona import *

CHUNK = 10   # muestras por trozo: 40 m
REACH = 9.0  # metros de influencia fuera del asfalto
DECK = 0.9   # lo que baja el terreno bajo un tablero


class Roads:
    def __init__(self):
        self.red = pickle.loads((WORK / 'red.pkl').read_bytes())
        self.parts, boxes = [], []
        for k, t in enumerate(self.red['tramos']):
            n = len(t['x'])
            kind = np.where(t['tunel'], 2, np.where(t['puente'], 1, 0))
            seg = np.maximum(kind[:-1], kind[1:]) * ((kind[:-1] > 0) & (kind[1:] > 0))
            a = 0
            while a < n - 1:
                b = a + 1
                while b < n - 1 and b - a < CHUNK and seg[b] == seg[a]:
                    b += 1
                q = slice(a, b + 1)
                hw = t['medio'][q]
                self.parts.append((k, a, b, int(seg[a]), a > 0 or t['cerrado'], b < n - 1 or t['cerrado']))
                m = hw.max() + REACH + 1
                boxes.append(shapely.box(t['x'][q].min() - m, t['z'][q].min() - m, t['x'][q].max() + m, t['z'][q].max() + m))
                a = b
        self.tree = shapely.STRtree(boxes)
        self.kind = np.array([p[3] for p in self.parts])

    def near(self, x0, z0, x1, z1, kind=None):
        i = np.sort(self.tree.query(shapely.box(x0, z0, x1, z1)))
        return i if kind is None else i[np.isin(self.kind[i], kind)]

    def locate(self, i, x, z):
        """Proyecta puntos en un trozo: altura, distancia al eje, medio ancho, lado (derecha +) y posición de muestra."""
        k, a, b, _, pre, post = self.parts[i]
        t = self.red['tramos'][k]
        q = slice(a, b + 1)
        X, Z = t['x'][q], t['z'][q]
        dx, dz = np.diff(X), np.diff(Z)
        L2 = np.maximum(dx * dx + dz * dz, 1e-9)
        u = ((x[:, None] - X[:-1]) * dx + (z[:, None] - Z[:-1]) * dz) / L2
        c = np.clip(u, 0, 1)
        px, pz = x[:, None] - X[:-1] - c * dx, z[:, None] - Z[:-1] - c * dz
        d2 = px * px + pz * pz
        m = d2.argmin(1)
        r = np.arange(len(x))
        f, uu, L = c[r, m], u[r, m], np.sqrt(L2[m])
        d = np.sqrt(d2[r, m])
        side = -(dz[m] * px[r, m] - dx[m] * pz[r, m]) / L * 1.0
        g = lambda v: v[q][m] * (1 - f) + v[q][m + 1] * f
        half = g(t['medio'])
        # Entre trozos del mismo tramo la pendiente sigue; en un extremo libre, no.
        over = np.where((m == 0) & (uu < 0) & pre, np.maximum(uu * L, -6), 0) + np.where((m == b - a - 1) & (uu > 1) & post, np.minimum((uu - 1) * L, 6), 0)
        h = g(t['y']) + over * g(t['pendiente']) + g(t['peralte']) * np.clip(side, -half, half)
        return h, d, half, side, a + m + f

    def height(self, x, z, kinds=(0,), only=None):
        """Altura de rasante, peso total y distancia al borde del asfalto (negativa dentro)."""
        x, z = np.atleast_1d(np.asarray(x, 'f8')), np.atleast_1d(np.asarray(z, 'f8'))
        W, H, D = np.zeros(len(x)), np.zeros(len(x)), np.full(len(x), 99.0)
        if not len(x):
            return H, W, D
        parts = self.near(x.min(), z.min(), x.max(), z.max(), kinds) if only is None else only
        B = shapely.bounds(self.tree.geometries[parts]) if len(parts) else []
        found = []
        for i, b in zip(parts, B):
            q = np.flatnonzero((x > b[0]) & (x < b[2]) & (z > b[1]) & (z < b[3]))
            if len(q):
                h, d, half, _, _ = self.locate(i, x[q], z[q])
                found.append((self.red['tramos'][self.parts[i][0]]['rango'], q, h, d, half))
        # De mayor a menor categoría: dentro de una calzada, las calles menores que llegan a ella no cuentan.
        gate = np.ones(len(x))
        for rank in sorted({f[0] for f in found}, reverse=True):
            after = gate.copy()
            for r, q, h, d, half in found:
                if r != rank:
                    continue
                # Otra vía a distinto nivel, sin cruce: dentro de su propia calzada manda la que se pisa.
                own = (W[q] > 0) & (d < half + .05) & (D[q] > .1) & (np.abs(H[q] / np.maximum(W[q], 1e-9) - h) > 1.5)
                if own.any():
                    o = q[own]
                    W[o] = H[o] = 0
                    gate[o] = after[o] = 1
                w = gate[q] * np.maximum(1 - d / (half + REACH), 0) ** 2 / (.02 + (d / half) ** 4)
                W[q] += w; H[q] += w * h
                D[q] = np.minimum(D[q], d - half)
                after[q] = np.minimum(after[q], np.clip((d - half) / 4, 0, 1) ** 2)
            gate = after
        W = np.where(W > 1e-9, W, 0)   # en el límite del alcance el cociente no tendría precisión
        return np.where(W > 0, H / np.maximum(W, 1e-9), 0), W, D


_roads = None


def roads() -> Roads:
    global _roads
    if _roads is None:
        _roads = Roads()
    return _roads


def suelo(x, z):
    """Altura del suelo en cualquier punto, sin contar tableros ni túneles."""
    x, z = np.atleast_1d(np.asarray(x, 'f8')), np.atleast_1d(np.asarray(z, 'f8'))
    t = T(x, z)
    R = roads()
    out = t.copy()
    # Por cuadros, para no cruzar todos los puntos con todos los trozos.
    key = np.floor(x / 256).astype(int) * 100003 + np.floor(z / 256).astype(int)
    for k in np.unique(key):
        q = np.flatnonzero(key == k)
        h, w, d = R.height(x[q], z[q])
        e = np.maximum(d - .5, 0)
        # El talud sale del borde del asfalto: baja 35° y sube 65° como mucho, lo que deja ver los muros de contención.
        # En un cruce, la esquina redondeada también es calzada: los primeros 2,5 m casi no tienen caída.
        flat = np.where(corner(x[q], z[q]) & (e > 0), np.minimum(e, 2.5), 0)
        shaped = np.clip(t[q], h - .05 - .7 * (e - flat) - .1 * flat, h - .03 + 2.2 * (e - flat) + .1 * flat)
        out[q] = np.where(w > 0, np.where(d <= 0, h, shaped), t[q])
        hb, wb, db = R.height(x[q], z[q], (1,))
        # El arranque del puente comparte borde con la calzada de tierra: ese borde no baja.
        under = (wb > 0) & (db < .6) & (d > .03)
        if under.any():
            under &= ~(corner(x[q], z[q]) & (d < 2.5))   # la esquina asfaltada de un cruce pegado al puente
        out[q] = np.where(under, np.minimum(out[q], hb - DECK), out[q]) if under.any() else out[q]
    return out


def corner(x, z):
    """Puntos dentro de la zona de un cruce."""
    out = np.zeros(len(x), bool)
    for a, b, r in junctions((x.min(), z.min(), x.max(), z.max())):
        out |= (x - a) ** 2 + (z - b) ** 2 < r * r
    return out


def asphalt(x0, z0, x1, z1, kinds=(0,)):
    """Polígono de asfalto de un recuadro, con las esquinas de los cruces redondeadas."""
    R = roads()
    quads, tight = [], []
    for i in R.near(x0, z0, x1, z1, kinds):
        k, a, b, _, _, _ = R.parts[i]
        t = R.red['tramos'][k]
        q = slice(a, b + 1)
        n = np.column_stack([np.sin(t['rumbo'][q]), np.cos(t['rumbo'][q])]) * t['medio'][q][:, None]
        c = np.column_stack([t['x'][q], t['z'][q]])
        l, r = c - n, c + n
        g = shapely.polygons(np.stack([l[:-1], l[1:], r[1:], r[:-1], l[:-1]], 1))
        bad = ~shapely.is_valid(g)
        if bad.any():
            g[bad] = shapely.make_valid(g[bad])
            tight += [shapely.Point(p).buffer(h * .98, 6) for p, h in zip(c, t['medio'][q])]
        quads.append(g)
    if not quads:
        return shapely.Polygon()
    flat = shapely.unary_union([*np.concatenate(quads), *tight], grid_size=.001)
    if kinds == (0,):
        nodes = [v for v in junctions((x0, z0, x1, z1))]
        if nodes:
            spot = shapely.unary_union([shapely.Point(x, z).buffer(r, 8) for x, z, r in nodes])
            near = flat & spot
            closed = near.buffer(3.5, 6).buffer(-3.5, 6) & spot
            flat = shapely.unary_union([flat, closed], grid_size=.001)
    return polygons(flat)


def polygons(g):
    """Solo la parte de superficie, sin agujeros de milímetros."""
    parts = [p for p in shapely.get_parts(g) if p.geom_type == 'Polygon' and p.area > .5]
    parts = [shapely.Polygon(p.exterior, [h for h in p.interiors if shapely.Polygon(h).area > 1.5]) for p in parts]
    return shapely.MultiPolygon(parts) if parts else shapely.Polygon()


_nodes = None


def junctions(box, pad=20):
    """Cruces del recuadro: posición y radio de la zona que se redondea."""
    global _nodes
    if _nodes is None:
        red, pts = roads().red, []
        for v in red['nodos'].values():
            if len(v) < 2:
                continue
            k, u = v[0]
            t = red['tramos'][k]
            i = min(int(u), len(t['x']) - 2); f = u - i
            r = max(red['tramos'][a]['medio'][min(int(b), len(red['tramos'][a]['medio']) - 1)] for a, b in v)
            pts.append((t['x'][i] * (1 - f) + t['x'][i + 1] * f, t['z'][i] * (1 - f) + t['z'][i + 1] * f, r + 7))
        _nodes = np.array(pts)
    q = (_nodes[:, 0] > box[0] - pad) & (_nodes[:, 0] < box[2] + pad) & (_nodes[:, 1] > box[1] - pad) & (_nodes[:, 1] < box[3] + pad)
    return _nodes[q]
