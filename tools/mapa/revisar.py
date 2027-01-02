"""Busca escalones: compara, en cada carretera, la altura que pisa el coche con la rasante calculada."""
import numpy as np

from suelo import roads, suelo
from zona import *

if __name__ == '__main__':
    R = roads()
    X, Z, Y, K, I, RK, B = [], [], [], [], [], [], []
    for k, t in enumerate(R.red['tramos']):
        if t['rango'] < 2:
            continue
        for f in (-.6, 0, .6):
            o = t['medio'] * f
            X.append(t['x'] + np.sin(t['rumbo']) * o); Z.append(t['z'] + np.cos(t['rumbo']) * o); Y.append(t['y'] + t['peralte'] * o)
            K.append(np.full(len(o), k)); I.append(np.arange(len(o))); RK.append(np.full(len(o), t['rango'])); B.append(t['puente'] * 1 + t['tunel'] * 2)
    X, Z, Y, K, I, RK, B = (np.concatenate(a) for a in (X, Z, Y, K, I, RK, B))
    g = np.full(len(X), np.nan)
    o = np.argsort(np.floor(X / 256) * 1e5 + np.floor(Z / 256))
    for q in np.array_split(o, 400):
        h = suelo(X[q], Z[q])
        hb, wb, db = R.height(X[q], Z[q], (1, 2))
        # Bajo un puente se pisa la calle; encima, el tablero.
        g[q] = np.where((wb > 0) & (db < .1) & (np.abs(hb - Y[q]) < np.abs(h - Y[q])), hb, h)
    e = np.abs(g - Y)
    for r in (2, 5, 7):
        m = RK >= r
        print(f'rango {r}+: 99 % {np.percentile(e[m], 99):.2f} m; 99,9 % {np.percentile(e[m], 99.9):.2f}; más de 0,3 m: {(e[m] > .3).sum()} de {m.sum()}')
    seen = []
    for i in np.argsort(-e):
        if e[i] < .5 or len(seen) > 40:
            break
        if all(np.hypot(X[i] - a, Z[i] - b) > 40 for a, b in seen):
            seen.append((X[i], Z[i]))
            t = R.red['tramos'][K[i]]
            v = R.red['vias'][t['via'][I[i]]]
            print(f"{e[i]:.1f} m  {X[i]:.0f} {Z[i]:.0f}  rango {RK[i]} {v['tags'].get('ref', '')} {v['tags'].get('name', '')} puente/túnel {B[i]}")

    print('pendientes')
    seen = []
    for lo, cap in ((7, .11), (5, .16), (2, .25)):
        for k, t in enumerate(R.red['tramos']):
            if t['rango'] < lo or lo < 7 and t['rango'] >= lo + 2:
                continue
            p = np.abs(t['pendiente'])
            for i in np.flatnonzero(p > cap):
                if all(np.hypot(t['x'][i] - a, t['z'][i] - b) > 60 for a, b in seen) and len(seen) < 70:
                    seen.append((t['x'][i], t['z'][i]))
                    j = slice(max(0, i - 8), i + 9)
                    m = j.start + int(p[j].argmax())
                    v = R.red['vias'][t['via'][m]]
                    print(f"{p[m] * 100:.0f} %  {t['x'][m]:.0f} {t['z'][m]:.0f}  rango {t['rango']} {v['tags'].get('ref', '')} {v['tags'].get('name', '')} p{int(t['puente'][j].any())} t{int(t['tunel'][j].any())} extremo {min(m, len(p) - 1 - m)}")
