"""Junta en `public/mundo/mapa/p/` la base de cada pieza con sus edificios, señales y mobiliario, y escribe el índice."""
import hashlib
import importlib
import json
import os
import sys
import traceback
from concurrent.futures import ProcessPoolExecutor

from formato import pack, unpack
from zona import *

MODULES = [m for m in os.environ.get('MODULOS', 'edificios,senales,objetos').split(',') if m]


def one(ij):
    i, j = ij
    tab = unpack((WORK / 'base' / f'{i}_{j}.bin').read_bytes())
    err = []
    for name in MODULES:
        try:
            tab |= importlib.import_module(name).pieza(i, j) or {}
        except Exception:
            err.append(f'{name} {ij}: {traceback.format_exc()[-600:]}')
    blob = pack(tab)
    (OUT / 'p' / f'{i}_{j}.bin').write_bytes(blob)
    return ij, len(blob), hashlib.md5(blob).hexdigest(), err


def main():
    (OUT / 'p').mkdir(parents=True, exist_ok=True)
    have = sorted(tuple(map(int, p.stem.split('_'))) for p in (WORK / 'base').glob('*.bin'))
    todo = [tuple(map(int, a.split(','))) for a in sys.argv[1:]] or have
    for p in (OUT / 'p').glob('*.bin'):
        if tuple(map(int, p.stem.split('_'))) not in have:
            p.unlink()
    size, bad = 0, 0
    with ProcessPoolExecutor(2) as pool:
        for ij, n, h, err in pool.map(one, todo, chunksize=8 if len(todo) > 40 else 1):
            size += n
            for e in err[:1]:
                bad += 1
                if bad < 6:
                    print('FALLO', e, flush=True)
    done = sorted(tuple(map(int, p.stem.split('_'))) for p in (OUT / 'p').glob('*.bin'))
    far = sorted(tuple(map(int, p.stem.split('_'))) for p in (OUT / 'l').glob('*.bin'))
    version = hashlib.md5(b''.join(p.read_bytes()[-4096:] for p in sorted((OUT / 'p').glob('*.bin')))).hexdigest()[:8]
    names = json.loads((WORK / 'nombres.json').read_text())
    (OUT / 'mapa.json').write_text(json.dumps({'version': version, 'piezas': [v for ij in done for v in ij], 'lejos': [v for ij in far for v in ij], 'nombres': names}, ensure_ascii=False, separators=(',', ':')))
    print(len(todo), 'piezas,', bad, 'fallos,', size // 1000000, 'MB;', len(done), 'en el índice')


if __name__ == '__main__':
    main()
