# Mapa completo: decisiones

732 km² entre Gourdan-Polignan, Luchon, Vielha y Baqueira, a escala 1:1. Toda la red por la que puede pasar un coche es conducible.

## Cómo está hecho

- **Piezas de 512 m.** El juego carga las que hay a 1 km del coche y suelta las de atrás. Más lejos, trozos de 2 km sin
  detalle y un fondo único hasta 30 km.
- **Origen móvil.** Cada 1,1 km el origen se cambia al coche: a 30 km de distancia los números no tendrían precisión.
- **La red manda.** Cada carretera se ajusta a la calzada que se ve en la ortofoto, toma la altura del relieve y se suaviza
  junto con todas las que cruza, para que en los cruces coincidan. El terreno se cose a su borde.
- **Lo que se ve y lo que se pisa son la misma malla.**

| Dato | Francia | Aran |
|---|---|---|
| Relieve | LiDAR HD 1 m; donde toma copas o tejados por suelo, RGE ALTI | MDT de 2 m |
| Color | BD ORTHO | Ortofoto ICGC |
| Árboles | Uno por copa medida | Por cubiertas del suelo y tono de la foto |
| Edificios | BD TOPO y OpenStreetMap | Catastro y OpenStreetMap |
| Carreteras, señales, mobiliario | OpenStreetMap | OpenStreetMap |

## Supuestos

Donde el dato no existe se aplica una regla, siempre la misma:

- **Anchos** de calzada sin dato: por tipo de vía (`WIDTH`, en `red.py`).
- **Variante de Saint-Béat (N 125):** es posterior al vuelo LiDAR. Su perfil es inventado, con un 7 % como mucho
  (`data/obras.json`). Lo mismo, en corto, donde una nacional salía con más del 8,5 %, un puerto
  con más del 13,5 %, una comarcal con más del 16 %
  o una calle o pista con más del 20 %. Quedan callejuelas cortas más empinadas, entre calles a distinta altura.
  BD TOPO da 5 m de ancho a la variante, que no es una medida: se usan 7,4.
- **Horquillas:** donde el mapa las dibuja en pico, se abren a unos 7 m de radio y llevan sobreancho.
- **Pasos inferiores** sin altura: la calle de abajo baja hasta dejar 4,3 m entre rasantes (cinco casos).
- **Marcas viales:** por tipo de vía, ancho, cruces y visibilidad. No están leídas de la foto.
- **Señales:** ver abajo.
- **Biondas** donde el terreno cae más de 2 m junto al borde o hay agua; **pretiles** de puente, de piedra o metálicos al azar.
- **Farolas** cada 30 m en calles iluminadas o de casco urbano; **coches aparcados** en uno de cada tres huecos.
- **Aceras** en casco urbano, en calles de más de 4,4 m.
- **Plantas de las casas de Aran:** las del Catastro en 4.596 de 5.046 fincas; en el resto, que el servidor no dio, por número de viviendas o dos plantas.
  Tejados de pizarra a unos 45°. Campanarios, aproximados. Los de Francia salen del LiDAR.
- **Fachadas:** materiales, huecos y colores por zona y uso. La huella y la altura son dato.
- **Fondo lejano:** el 7 % del borde, hacia Aragón, no tiene foto y va en un color liso.
- **Especie** de los árboles: frondosa o conífera según las cubiertas del suelo.

## Señales

6.600 postes y balizas. Por origen: 2.696 de OpenStreetMap, 253 de BD TOPO y 3.651 supuestas.

- Una **supuesta** es la que el reglamento pide en ese sitio: el final de población, el ceda de una glorieta, los paneles de
  una curva. No consta que exista allí.
- **Francia:** IISR, leída en sus PDF: gama, altura, distancia al borde y preaviso.
- **Aran:** Norma 8.1-IC. El BOE no respondió: los tamaños, las alturas y los colores de las carreteras C- y LV- están **sin contrastar**.
- Los destinos salen de OpenStreetMap; si faltan, del camino más corto por la red con su distancia real. Son aproximadas las
  distancias a sitios de fuera del mapa: Toulouse, Saint-Gaudens, Arreau, Aspet y Mauléon-Barousse.
- Unas 290 no se pusieron por falta de sitio. Los semáforos están siempre en verde.

## Comprobación

- `tests/mapa.test.ts` conduce las cinco rutas principales en los dos sentidos, con la física del juego y sin gráficos.
- `tools/mapa/revisar.py` compara lo que pisa el coche con la rasante y lista escalones y pendientes raras.
- `tests/red.test.ts` conduce, si se le pide, todas las carreteras y calles (791 km, en los dos sentidos).
- `npm run test:e2e` carga el juego, viaja a tres sitios y guarda capturas.
- `tests/calzada.test.ts` busca obstáculos dentro de las calzadas de todo el mapa.

## Fuera

Sonido, noche y tráfico. Fotos de calle como textura: los almacenes de imágenes libres no respondieron desde el entorno.
