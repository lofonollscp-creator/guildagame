"""Rehace el mapa entero, en orden. `python todo.py --descargar` baja antes las fuentes (unos 23 GB de trabajo en data/raw/)."""
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).parent
DOWNLOAD = [['osm.py', 'cat'], ['osm.py', 'mp'], ['frontera.py'],
            ['descarga.py', 'MNT', 'MNH', 'RGE', 'orto_fr', 'orto_es', 'MDT', 'cobertes', 'lejos', 'bdtopo'], ['edificios_catastro.py']]
BUILD = [
    *[['mosaico.py', s] for s in ('MNT', 'MDT', 'MNH', 'orto_fr', 'orto_es', 'lejos')], ['mosaico.py', 'union', 'T'], ['mosaico.py', 'union', 'O'],
    ['cobertura.py'], ['red.py'], ['huellas.py'], ['marcas.py'],
    ['edificios_texturas.py'], ['edificios.py'], ['senales.py'], ['objetos.py'], ['plano.py'], ['rutas.py'],
    ['piezas.py'], ['lejano.py'], ['juntar.py'],
]

if __name__ == '__main__':
    steps = (DOWNLOAD if '--descargar' in sys.argv else []) + BUILD
    start = next((a for a in sys.argv[1:] if a.endswith('.py')), None)   # desde qué paso
    if start:
        steps = steps[next(i for i, s in enumerate(steps) if s[0] == start):]
    for s in steps:
        t = time.time()
        print('==', *s, flush=True)
        subprocess.run([sys.executable, *s], cwd=HERE, check=True)
        print(f'   {time.time() - t:.0f} s', flush=True)
