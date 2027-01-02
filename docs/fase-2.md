# Fase 2: decisiones

Condición: se cruza la frontera sin escalón ni costura.

## Resultado

Medido en simulación, a 70 km/h y en los dos sentidos. Lo comprueban las pruebas.

| Medida | Resultado |
|---|---|
| Tramo conducible | 1.100 m; 1.325 m modelados |
| Aceleración vertical a ±60 m de la frontera | 0,4 m/s², igual que en el resto |
| Cambio de pendiente máximo por metro | 2 mm |
| Resalte máximo entre asfalto y arcén | 7 cm, junto al puente; sin huecos |
| Calzada respecto al LiDAR | 0,4 cm de media, 1,8 cm como máximo, sin contar el puente |
| Descarga inicial | 9 MB |
| Dibujo | 234 llamadas y 0,65 millones de triángulos como máximo en las vistas probadas |

## Por qué no hay costura

- **Un solo relieve.** El LiDAR HD francés cubre los dos lados del tramo. Juntar los modelos de cada país habría
  dejado un salto: difieren 0,5 m.
- **Una sola malla.** Terreno y asfalto comparten los mismos vértices en el borde.
- El eje de OpenStreetMap se corrigió hasta 1,3 m con las marcas vistas en la ortofoto de 25 cm.

Lo que sí cambia en la frontera, como en la realidad: firme, marcas, ancho y señales.

## Señales

Posición, tipo y sentido vienen de OpenStreetMap, salvo los dos paneles de país.

| Señal | Origen |
|---|---|
| Arriu Garona, N-230 km 187, prohibido adelantar (dos), STOP, animales 2 km, ciclistas 1,5 m, parada de autobús | OpenStreetMap |
| FRANCE (E39) y ESPAÑA (S-920) | **Supuesta**: reglamentarias en la entrada al país; van al final del puente |

- Francia: IISR, 1.ª y 5.ª parte, versión de septiembre de 2025.
- España: Norma 8.1-IC. El BOE no respondió desde el entorno, así que sus tamaños y alturas están **sin contrastar**
  con el texto oficial. La letra es la oficial.
- OpenStreetMap no tiene señales en el lado francés del tramo: no se ha puesto ninguna más.

## Supuestos

- Marcas ocultas por los árboles en unos 250 m del lado francés: se continúa el patrón visible.
- Pretiles del puente: 85 cm, de hormigón. Grosor del tablero: 1,3 m.
- Fachadas, puertas y colores de las casas; la huella y la altura son medidas. Dos huellas sin volumen en el LiDAR se descartaron.
- Árboles: posición y altura medidas. Especie, frondosa en todos los casos.
- Cabina de radar: posición de OpenStreetMap, forma genérica.
- Cierres de obra en los dos extremos.

## Fuentes que no respondieron

Geofabrik, Overpass, Catastro, el geoservicio de descargas del ICGC y el BOE cortan la conexión. En su lugar se usan
Overture Maps, la API de OpenStreetMap y el LiDAR.

## Fuera de esta fase

Carga progresiva (fase 3); texturas fotográficas, sonido y noche (fase 4); tráfico.
