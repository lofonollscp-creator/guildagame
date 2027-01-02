"""Eje, perfil, peralte y ancho de la carretera; tableros de puente. Derivado de OSM: ODbL."""
import numpy as np
import pyarrow.parquet as pq
import shapely
import shapely.ops
from scipy.ndimage import gaussian_filter1d, median_filter

from common import AXIS_ID, BOX, H0, K, OUT, OVERRIDES, RAW, WORK, load, project, to_local, to_utm, write_json

O = OVERRIDES
ground, surface = load('MNT'), load('MNS')
segments = pq.read_table(RAW / 'overture' / 'segment.parquet').to_pylist()
osm = project(shapely.from_wkb(next(x for x in segments if x['id'] == AXIS_ID)['geometry']))


def smooth(a, sigma):
    return gaussian_filter1d(a, sigma, mode='nearest')


def frame(line, s, sigma):
    """Puntos, tangente y normal (hacia la izquierda del avance) de un eje suavizado, en UTM."""
    fine = np.arange(s[0] - 40, s[-1] + 40.01, 0.5)
    p = shapely.get_coordinates(shapely.line_interpolate_point(line, np.clip(fine, 0, line.length)))
    p = np.column_stack([smooth(p[:, i], sigma / 0.5) for i in (0, 1)])
    t = np.gradient(p, axis=0)
    t /= np.linalg.norm(t, axis=1)[:, None]
    f = lambda a: np.column_stack([np.interp(s, fine, a[:, i]) for i in (0, 1)])
    p, t = f(p), f(t)
    return p, np.column_stack([-t[:, 1], t[:, 0]])


# 1. Eje de OSM llevado a la línea central medida. `so` es la posición sobre el eje de OSM.
so = np.arange(O['tramo']['desde'], O['tramo']['hasta'] + 0.01, 0.5)
base, normal = frame(osm, so, 4)
table = np.array(O['eje'])
shift = smooth(np.interp(so, table[:, 0], table[:, 1]), 16)
axis = base + normal * shift[:, None]
drift = float(np.abs(shift).max())

# 2. De norte a sur: se sale de Francia y se entra en Aran. Un punto por metro de terreno.
axis, so = axis[::-1], so[::-1]
x, z = to_local(axis[:, 0], axis[:, 1])
d = np.concatenate([[0], np.cumsum(np.hypot(np.diff(x), np.diff(z)))])
n = int(d[-1])
s = np.arange(n + 1) * (d[-1] / n)
x, z, so = np.interp(s, d, x), np.interp(s, d, z), np.interp(s, d, so)
step = d[-1] / n
heading = np.unwrap(np.arctan2(-np.gradient(z, step), np.gradient(x, step)))
curvature = smooth(np.gradient(heading, step), 3)

sec = O['seccion']
pick = lambda k: np.interp(so, [q['s'] for q in sec], [q[k] for q in sec])
line, width = pick('linea'), 2 * (pick('linea') + pick('arcen'))

# 3. Perfil: plano que mejor ajusta al LiDAR en el ancho de la calzada. En el puente manda el tablero medido.
off = np.linspace(-0.85, 0.85, 15)[None] * width[:, None] / 2
E, N = to_utm(x[:, None] + np.sin(heading)[:, None] * off, z[:, None] + np.cos(heading)[:, None] * off)
g, t = ground.at(E, N), surface.at(E, N)
B = O['puente']
bridge = (so > B['desde']) & (so < B['hasta'])
near_bridge = (so > B['desde'] - 12) & (so < B['hasta'] + 12)
h = np.where(near_bridge[:, None], np.median(np.stack([t, np.roll(t, 2, 0), np.roll(t, -2, 0)]), 0), g)
centre = np.median(h, axis=1)
h = np.where(np.abs(h - centre[:, None]) > 0.6, centre[:, None], h)
bank = ((h * off).sum(1) / (off ** 2).sum(1))
bank = np.clip(smooth(median_filter(bank, 9, mode='nearest'), 8), -0.08, 0.08)
raw = median_filter(h.mean(1), 7, mode='nearest')
y = smooth(raw, 6) - H0
grade = np.gradient(y, step)
err = np.abs(y + H0 - g.mean(1))[~near_bridge]
print(f'{n} m; eje movido hasta {drift:.2f} m; perfil frente a LiDAR: media {err.mean()*100:.1f} cm, máx. {err.max()*100:.1f} cm; '
      f'pendiente máx. {np.abs(grade).max()*100:.1f} %, peralte máx. {np.abs(bank).max()*100:.1f} %')

to_s = lambda v: round(float(np.interp(-v, -so, s)), 2)
both = lambda q: sorted((to_s(q['desde']), to_s(q['hasta'])))
# El este queda a la izquierda al ir hacia el sur.
side = {'centro': 0, 'oeste': 1, 'este': -1}
marks = [dict(s=both(m), lado=side[m['linea']], trazo=m.get('trazo', 0), hueco=m.get('hueco', 0)) for m in O['marcas']]
rails = [dict(s=both(m), lado=side[m['lado']]) for m in O['barreras']]

# 4. Frontera: cruce del eje con el límite administrativo de la base abierta.
borders = [project(shapely.from_wkb(b['geometry'])) for b in pq.read_table(RAW / 'overture' / 'division_boundary.parquet').to_pylist() if b['subtype'] == 'country']
utm = shapely.LineString(np.column_stack(to_utm(x, z)))
cross = [utm.intersection(b) for b in borders]
cross = next(c for c in cross if not c.is_empty)
border = float(utm.project(shapely.Point(shapely.get_coordinates(cross)[0]))) / K
print('frontera en', round(border, 1), 'm; origen a', round(float(np.hypot(*to_local(*shapely.get_coordinates(cross)[0]))), 2), 'm')

# 5. Tableros: el principal, con la losa antigua, y los de los caminos que cruzan el río.
ring = shapely.Polygon(B['contorno'])
rows = []
for i in np.flatnonzero(bridge):
    cut = shapely.get_coordinates(ring.intersection(shapely.LineString([(so[i], -15), (so[i], 15)])))[:, 1]
    here = float(np.interp(so[i], table[:, 0], table[:, 1]))
    # Al ir hacia el sur, el oeste queda a la derecha.
    half = width[i] / 2 + 0.3
    rows.append([int(i), round(-max(half, here - float(cut.min())), 2), round(max(half, float(cut.max()) - here), 2)])
decks = [dict(tipo='principal', filas=rows, canto=1.3)]
paths = []
for q in segments:
    if q['id'] == AXIS_ID or q['subtype'] != 'road' or q['class'] == 'path':
        continue
    g0 = project(shapely.from_wkb(q['geometry']))
    w = {'track': 3.0, 'path': 1.2, 'footway': 1.5}.get(q['class'], 4.0)
    c = shapely.get_coordinates(shapely.intersection(g0, shapely.box(*BOX)))
    if len(c) > 1:
        lx, lz = to_local(c[:, 0], c[:, 1])
        paths.append(dict(clase=q['class'], ancho=w, puntos=[[round(float(a), 2), round(float(b), 2)] for a, b in zip(lx, lz)]))
    for f in q['road_flags'] or []:
        if 'is_bridge' not in f['values']:
            continue
        a, b = f['between'] or (0, 1)
        part = shapely.ops.substring(g0, a, b, normalized=True)
        if not shapely.box(*BOX).contains(part) or part.length < 4:
            continue
        v = np.linspace(0, part.length, max(3, int(part.length / 3)))
        p = shapely.get_coordinates(shapely.line_interpolate_point(part, v))
        tt = np.gradient(p, axis=0)
        tt /= np.linalg.norm(tt, axis=1)[:, None]
        hh = np.median([surface.at(*(p + np.column_stack([-tt[:, 1], tt[:, 0]]) * o).T) for o in (-1, -0.5, 0, 0.5, 1)], axis=0) - H0
        hh = np.polyval(np.polyfit(v, hh, 1), v)
        ww = max(w, 4.0) / 2
        sides = [p + np.column_stack([-tt[:, 1], tt[:, 0]]) * o for o in (ww, -ww)]
        rows = []
        for (le, ln), (re, rn), yy in zip(*sides, hh):
            lx, lz = to_local(le, ln)
            rx, rz = to_local(re, rn)
            rows.append([round(float(k), 2) for k in (lx, lz, rx, rz, yy)])
        decks.append(dict(tipo='camino', filas=rows, canto=0.6))
        print('tablero de camino:', q['class'], round(part.length, 1), 'm, altura', hh[[0, -1]].round(2))

r = lambda a, k: [round(float(v), k) for v in a]
# Cada firme empieza, yendo hacia el sur, donde acaba el siguiente de la lista medida de sur a norte.
ends = [q['desde'] for q in O['firme'][1:]] + [O['tramo']['hasta']]
firm = [dict(desde=to_s(e), tono=q['tono'], pais=q['pais']) for q, e in zip(O['firme'], ends)][::-1]
write_json(OUT / 'vias.json', dict(
    licencia='ODbL 1.0', fuente='© colaboradores de OpenStreetMap, Overture Maps Foundation; altitudes: IGN Francia, LiDAR HD',
    paso=step, x=r(x, 3), y=r(y, 3), z=r(z, 3), rumbo=r(heading, 5), curvatura=r(curvature, 5), pendiente=r(grade, 5), peralte=r(bank, 5),
    ancho=r(width, 3), linea=r(line, 3), marcas=marks, barreras=rails, firme=firm,
    puente=both(B), frontera=round(border, 2), cierres=sorted((to_s(O['tramo']['cierre_norte']), to_s(O['tramo']['cierre_sur']))),
    tableros=decks, caminos=paths))
# Los mismos decimales que lee el juego: así el borde del terreno y el del asfalto coinciden.
np.savez(WORK / 'eje.npz', x=x.round(3), y=y.round(3), z=z.round(3), heading=heading.round(5), bank=bank.round(5), width=width.round(3), bridge=bridge, so=so)
