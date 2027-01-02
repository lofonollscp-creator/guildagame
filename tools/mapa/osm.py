"""Extrae de OpenStreetMap todo lo que cae en la zona: data/raw/mapa/osm_cat.pkl y osm_mp.pkl. Baja los extractos si faltan."""
import pickle
import sys
from urllib.request import urlretrieve

import osmium

from zona import LONLAT, RAW

W, S, E, N = LONLAT
KEEP = ('highway', 'railway', 'waterway', 'building', 'barrier', 'natural', 'landuse', 'amenity', 'place', 'power', 'man_made', 'tourism',
        'historic', 'leisure', 'traffic_sign', 'traffic_calming', 'shop', 'boundary', 'aerialway', 'public_transport', 'junction', 'area:highway', 'parking', 'water', 'bridge', 'crossing', 'emergency', 'advertising', 'information')


def run(path, out):
    fp = osmium.FileProcessor(path).with_locations()
    rel = []
    for o in fp:
        tags = o.tags
        if o.is_node():
            if len(tags) and W < o.location.lon < E and S < o.location.lat < N and any(k in tags for k in KEEP):
                out['nodos'][o.id] = (o.location.lon, o.location.lat, dict(tags))
        elif o.is_way():
            pts = [(n.ref, n.lon, n.lat) for n in o.nodes if n.location.valid()]
            if pts and any(W < p[1] < E and S < p[2] < N for p in pts):
                out['vias'][o.id] = (pts, dict(tags))
        elif tags.get('type') in ('multipolygon', 'route', 'boundary', 'restriction', 'destination_sign'):
            rel.append((o.id, [(m.type, m.ref, m.role) for m in o.members], dict(tags)))
    for i, m, t in rel:
        if any(k == 'w' and r in out['vias'] for k, r, _ in m):
            out['relaciones'][i] = (m, t)


if __name__ == '__main__':
    name = sys.argv[1]
    f = RAW / 'osm' / f'{name}.pbf'
    if not f.exists():
        f.parent.mkdir(parents=True, exist_ok=True)
        urlretrieve('https://download.geofabrik.de/europe/' + {'cat': 'spain/cataluna', 'mp': 'france/midi-pyrenees'}[name] + '-latest.osm.pbf', f)
    out = dict(nodos={}, vias={}, relaciones={})
    run(str(RAW / 'osm' / f'{name}.pbf'), out)
    (RAW / 'mapa' / f'osm_{name}.pkl').write_bytes(pickle.dumps(out))
    print(name, {k: len(v) for k, v in out.items()})
