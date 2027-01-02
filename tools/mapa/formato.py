"""Formato de las piezas: un diccionario de tablas numéricas comprimido. Lo lee `src/world/mapa/format.ts`."""
import gzip
import json
import struct

import numpy as np

KINDS = {'i4': '<i4', 'u4': '<u4', 'i2': '<i2', 'u2': '<u2', 'u1': 'u1', 'i1': 'i1', 'f4': '<f4'}


def _encode(a, cols):
    """Diferencias por columna, en zigzag y con los octetos separados: así gzip comprime mucho más."""
    v = a.astype('<i4').reshape(-1, cols)
    d = np.diff(v, axis=0, prepend=np.zeros((1, cols), '<i4')).T.ravel().astype('<i4')
    z = ((d << 1) ^ (d >> 31)).astype('<u4')
    return z.view('u1').reshape(-1, 4).T.tobytes()


def pack(tables: dict) -> bytes:
    """`tables`: nombre → matriz de numpy. Los enteros de 32 y 16 bits van codificados por diferencias."""
    head, body, at = [], [], 0
    for name, a in tables.items():
        a = np.asarray(a)
        if isinstance(a.flat[0] if a.size else 0, str):
            raise TypeError(f'{name}: los textos van en `textos`')
        cols = a.shape[1] if a.ndim > 1 else 1
        kind = a.dtype.str[1:]
        if kind == 'i8':
            a, kind = a.astype('<i4'), 'i4'
        if kind not in KINDS:
            raise TypeError(f'{name}: tipo {a.dtype}')
        coded = kind in ('i4', 'u4', 'i2', 'u2')
        raw = _encode(a, cols) if coded else a.astype(KINDS[kind]).tobytes()
        head.append([name, kind, int(a.size), cols, int(coded), at, len(raw)])
        body.append(raw)
        at += len(raw)
    h = json.dumps(head, ensure_ascii=False, separators=(',', ':')).encode()
    return gzip.compress(struct.pack('<4sI', b'GMAP', len(h)) + h + b''.join(body), 9, mtime=0)


def unpack(blob: bytes) -> dict:
    b = gzip.decompress(blob)
    n = struct.unpack('<I', b[4:8])[0]
    out, base = {}, 8 + n
    for name, kind, size, cols, coded, at, length in json.loads(b[8:base]):
        raw = np.frombuffer(b, 'u1', length, base + at)
        if coded:
            z = raw.reshape(4, -1).T.copy().view('<u4').ravel()
            d = ((z >> 1).astype('<i4') ^ -(z & 1).astype('<i4')).reshape(cols, -1)
            a = np.cumsum(d, axis=1, dtype='<i4').T.ravel().astype(KINDS[kind])
        else:
            a = raw.tobytes()
            a = np.frombuffer(a, KINDS[kind])
        out[name] = a.reshape(-1, cols) if cols > 1 else a
    return out
