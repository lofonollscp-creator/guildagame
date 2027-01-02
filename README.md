# Garona (nombre provisional)

Juego de conducción en el navegador, a escala real, por el valle del Garona.

**Estado: fase 2.** Un kilómetro real en Pont de Rei, la frontera entre Francia (N 125) y la Val d'Aran (N-230),
hecho con datos abiertos de los dos países. Sigue disponible la pista de pruebas de la fase 1.

Se juega en https://lofonollscp-creator.github.io/guildagame/

## Jugar en local

Hace falta Node 22.

```bash
npm ci
npm run dev
```

Los controles aparecen al abrir el juego. F3 muestra medidas y deslizadores para ajustar el coche.

## Rehacer el mapa

```bash
pip install -r tools/requirements.txt
python tools/build.py --descargar
```

Para redibujar las señales hace falta la letra francesa `Caracteres L2.ttf` en `data/raw/fuentes/`; sin ella se conservan las actuales.

## La pista

Recta de 1,6 km con marcas cada 100 m, curvas de montaña con horquilla, subida y bajada del 8 %,
badén hundido, lomo de 6 cm, calle de pueblo de 5 m, rotonda y, a su izquierda, aparcamiento con conos.

Normas y comandos en [CLAUDE.md](CLAUDE.md); decisiones en [fase 1](docs/fase-1.md) y [fase 2](docs/fase-2.md); licencias en [CREDITS.md](CREDITS.md).
