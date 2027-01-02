# Garona (nombre provisional)

Juego de conducción en el navegador, a escala real, por el valle del Garona.

**Estado: mapa completo, en revisión.** 732 km² reales: la N 125 desde Gourdan-Polignan, Luchon, el Portillon, la Val d'Aran por la
N-230 hasta Vielha y la C-28 hasta Baqueira, con sus pueblos. Hecho con datos abiertos de los dos países.
Sigue disponible la pista de pruebas.

Se juega en https://lofonollscp-creator.github.io/guildagame/

## Jugar en local

Hace falta Node 22.

```bash
npm ci
npm run dev
```

Los controles aparecen al abrir el juego. F3 muestra medidas y deslizadores para ajustar el coche.

La **M** abre el plano: un clic lleva el coche a esa carretera.

## Rehacer el mapa

```bash
pip install -r tools/requirements.txt
python tools/mapa/todo.py --descargar
```

Ocupa unos 50 GB en `data/raw/` y tarda varias horas. Para redibujar las señales hacen falta las letras francesas `Caracteres` en
`data/raw/fuentes/`: no son redistribuibles.

## La pista

Recta de 1,6 km con marcas cada 100 m, curvas de montaña con horquilla, subida y bajada del 8 %,
badén hundido, lomo de 6 cm, calle de pueblo de 5 m, rotonda y, a su izquierda, aparcamiento con conos.

Normas y comandos en [CLAUDE.md](CLAUDE.md); decisiones en [fase 1](docs/fase-1.md), [fase 2](docs/fase-2.md) y [mapa completo](docs/mapa-completo.md); licencias en [CREDITS.md](CREDITS.md).
