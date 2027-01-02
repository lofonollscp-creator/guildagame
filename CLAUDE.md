# Normas del proyecto

Juego de conducción en el navegador a escala real. Estado: **mapa completo en revisión** (732 km², de Gourdan-Polignan a Baqueira).
No se empieza una fase sin el visto bueno de la anterior.

## Comandos

| Comando | Qué hace |
|---|---|
| `npm ci` | Instala las versiones fijadas |
| `npm run dev` | Juego en local, con recarga |
| `npm test` | Pruebas de lógica y de física (sin navegador) |
| `npm run build` | Comprueba tipos y compila en `dist/` |
| `python tools/mapa/todo.py [paso.py]` | Regenera `public/mundo/mapa/` con los datos de `data/raw/`, desde ese paso; `--descargar` los baja antes (horas) |
| `python tools/mapa/piezas.py i,j` y `juntar.py i,j` | Rehacen solo esas piezas de 512 m |
| `python tools/mapa/revisar.py` | Lista escalones y pendientes raras de la red |
| `python tools/mapa/tramos.py red.json` y `RED=red.json npx vitest run tests/red.test.ts` | Conduce toda la red (media hora); informe en `red.txt` |
| `npm run test:e2e` | Conduce el juego compilado en un navegador y guarda capturas en `test-results/` |

`BASE_PATH` cambia la ruta donde se publica (por defecto `/guildagame/`).

## Reglas

- 1 unidad = 1 metro. Nada se encoge ni se exagera.
- El nombre del juego solo está en `src/config.json`.
- Ningún texto visible en el código: van en `src/locales/*.json`.
- Los parámetros de los coches van en `src/vehicle/vehicles.json`.
- Consulta los tipos de `node_modules` antes de usar Three.js o Rapier; no escribas su API de memoria.
- Ningún recurso sin licencia conocida. Se anota en `CREDITS.md` al añadirlo.
- Nada de archivos, nombres ni logotipos de otros juegos ni de marcas de coches.
- Lo derivado de OpenStreetMap (ODbL) va en archivos aparte y se cita en pantalla. Nunca imágenes de Google ni Apple.
- Las señales siguen el reglamento y la letra de su país (`tools/mapa/senales*.py`). La letra francesa no es redistribuible: no entra en git.
- No se inventa geografía: si falta un dato, valor por defecto documentado.

## Convenciones

- Ejes: `+X` este, `+Y` arriba, `-Z` norte. El coche mira a `-Z` en sus ejes locales.
- Mapa: EPSG:25831, origen local en la frontera (`tools/mapa/zona.py`), corregido el factor de escala. `y` = altitud − 580.
- El origen del juego se mueve con el coche (`Mapa`): las posiciones del mundo son las del juego más `origen`.
- Los archivos de `public/mundo/` y `tests/rutas.json` se generan: no se editan a mano. Los perfiles de obra nueva van en `data/obras.json`.
- La altura de la carretera sale de una sola fórmula, `suelo.py`: la usan asfalto, marcas, señales y objetos.
- El origen del coche está en el suelo, en el centro de la batalla.
- Giro positivo = izquierda.
- Física: pasos fijos de 60 Hz, cada uno con 4 subpasos de Rapier; la transmisión y la rueda
  hacen 4 más dentro de cada uno. Se interpola al dibujar.
- Rapier lleva el chasis, los choques y los muelles. El neumático es propio (`tyre.ts`).
- `Simulation` no depende de los gráficos: las pruebas usan la misma física que el juego.
- El tacto del coche lo aprueba una persona, no una prueba.
