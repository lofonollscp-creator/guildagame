# Fase 1: decisiones

Pregunta que debe responder: ¿apetece seguir conduciendo después de 10 minutos?

## Enfoques considerados

| Enfoque | Valoración |
|---|---|
| Solo el controlador de vehículos de Rapier | Más rápido de hacer, pero poco control sobre ABS, estabilidad y agarre por rueda |
| **Rapier con neumático propio (elegido)** | Rapier lleva chasis, choques y muelles; el neumático y la transmisión son propios |
| Toda la física propia | Control total, más riesgo y poca ventaja |

## Medidas del compacto

Medidas en simulación, sobre asfalto seco y llano. Las comprueban las pruebas.

| Medida | Resultado | Compacto real |
|---|---|---|
| 0 a 100 km/h | 11,0 s | 10-12 s |
| 100 a 0 km/h | 38,9 m | 36-42 m |
| 100 m a 100 km/h, entre marcas | 3,601 s | 3,6 s |
| Velocidad punta | 191 km/h | |
| Balanceo con el volante a tope, a 120 km/h | 4,6° | |

## Diferencias con la especificación

- Marchas en X y Z, no en Mayús y Ctrl: Ctrl+W cierra la pestaña.
- El ratón mira; girar con él se activa en F3.
- G cambia entre automático y manual: la especificación no asignaba tecla.
- Retención automática en cuesta, desactivable en F3.
- Cada paso de 60 Hz se divide en 4: los neumáticos lo necesitan para no vibrar en parado.
- Cielo y materiales generados por código: el entorno no tenía acceso a Poly Haven ni ambientCG.
- Solo hay textos en español. Las demás lenguas llegarán con los menús; el aranés debe revisarlo un hablante.

## Fuera de esta fase

Embrague manual, limitador, consumo, reasignar teclas, retrovisores laterales, noche, lluvia y sonido.
