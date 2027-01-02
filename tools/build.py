"""Regenera el mundo completo. Con --descargar vuelve a bajar antes las fuentes."""
import subprocess
import sys
from pathlib import Path

here = Path(__file__).parent
steps = ['02_normalize', '03_roads', '04_terrain', '05_props', '06_signs']
if '--descargar' in sys.argv:
    steps.insert(0, '01_download')
for s in steps:
    print('==', s, flush=True)
    subprocess.run([sys.executable, str(here / f'{s}.py')], check=True)
