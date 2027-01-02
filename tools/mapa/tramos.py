"""Saca a JSON todas las carreteras y calles (categoría 2 o más) para conducirlas con `tests/red.test.ts`."""
import json
import pickle
import sys

import numpy as np

from zona import WORK

if __name__ == '__main__':
    red, out = pickle.loads((WORK / 'red.pkl').read_bytes()), []
    for k, t in enumerate(red['tramos']):
        if t['rango'] < 2 or len(t['x']) < 18:
            continue
        tags = red['vias'][t['via'][len(t['x']) // 2]]['tags']
        sentido = [int(red['vias'][w]['sentido'] * (-1 if i else 1)) for w, i in zip(t['via'], t['inverso'])]
        p = np.column_stack([t['x'], t['y'], t['z'], t['medio']]).round(2)
        out.append(dict(k=k, rango=int(t['rango']), nombre=f"{tags.get('ref', '')} {tags.get('name', '')}".strip(), paso=float(t['paso']), sentido=sentido, p=p.ravel().tolist()))
    out.sort(key=lambda o: -len(o['p']))
    json.dump(out, open(sys.argv[1], 'w'))
    print(len(out), 'tramos,', round(sum(len(o['p']) / 4 * o['paso'] for o in out) / 1000), 'km')
