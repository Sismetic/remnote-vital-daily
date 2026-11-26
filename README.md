# Priority Tags · Prácticas diarias

El complemento ofrece cupos diarios independientes de hasta 35 tarjetas `vital`, 35 `important` y 35 de Podcasts. Practica los Rems originales con el componente nativo de RemNote; conserva su historial y repetición espaciada.

## Práctica en la computadora

La barra lateral y la paleta de comandos muestran **Práctica Diaria de Vital**, **Práctica diaria - Vital V2**, **Práctica Diaria de Importante** y **Práctica Diaria de Podcasts**. La última permite elegir un episodio y comparte un único cupo de 35 entre todos los episodios. Los repasos vencidos preceden a las tarjetas nuevas. Al cambiar de episodio se liberan las reservas pendientes, sin restablecer el cupo consumido.

Podcasts se identifica por su carpeta homónima, los documentos de sus episodios y las tarjetas originales que tienen tanto el tag `podcast` como un enlace de fuente al documento del episodio. Incluye tarjetas VITAL, IMPORTANT y DETAIL. Las prácticas generales VITAL e IMPORTANTE excluyen esas tarjetas para que no aparezcan en dos cupos. Las tarjetas nuevas de cada episodio siguen el orden en que se crearon.

VITAL V2 permite elegir todos los libros o uno solo. Presenta primero los repasos vencidos; las tarjetas nuevas siguen el orden de los Rems dentro de cada libro y se intercalan entre libros cuando se eligen todos. Detecta documentos raíz y agrupa las tarjetas VITAL sin libro reconocible en **Otros documentos VITAL**. Para libros dispersos, **Configurar libros dispersos** acepta `{"version":1,"books":[{"id":"libro","name":"Título","roots":["ID de documento"]}]}` y guarda el mapa mediante la sincronización de RemNote.

Las selecciones y los lugares consumidos se guardan en el almacenamiento sincronizado. Hasta cinco lugares por sesión se reservan para tarjetas nuevas cuando hay suficientes, incluso si sobran repasos vencidos. Los demás lugares priorizan esos repasos. Mostrar una respuesta no consume un lugar; cuenta una repetición registrada. Las tarjetas deshabilitadas y los repasos futuros no se adelantan. Una tarjeta olvidada que reaparece no consume otro lugar.

## Práctica en el móvil

La versión 1.4.3 mantiene tres documentos dentro de **Priority Review Queue**: **🔥 Práctica móvil · VITAL**, **⭐ Práctica móvil · IMPORTANTE** y **🧭 Práctica móvil · PODCASTS**. Cada uno contiene un portal a una reserva de hasta tres sesiones de 35 tarjetas originales. El documento de Podcasts incluye los tres niveles de prioridad de todos los episodios; VITAL e IMPORTANTE excluyen sus tarjetas.

El complemento actualiza las reservas al abrir RemNote en la computadora. **Actualizar reservas móviles** fuerza una actualización después de añadir un episodio. En el teléfono, abre el documento correspondiente y pulsa **Flashcards**. Los portales sincronizados conservan las preguntas, respuestas, tags y estado de práctica de las tarjetas originales. El complemento no necesita ejecutarse en el teléfono.

La sincronización debe terminar antes de cambiar de dispositivo. Si se practica simultáneamente en ambos antes de sincronizar, el cupo compartido puede excederse. Ambos dispositivos deben usar la misma zona horaria.

## Etiquetas y distribución

El complemento reconoce los prefijos `[VITAL]`, `[IMPORTANT]` y `[DETAIL]` y aplica el tag de prioridad correspondiente. Conserva los demás tags. Revisa las tarjetas al arrancar, responde a cambios del editor y comprueba las importaciones cada cinco minutos.

El ZIP se entrega a RemNote como extensión no listada. La instalación por enlace oficial requiere la aprobación de RemNote; una instalación de desarrollo desde `localhost` funciona solo en la computadora que sirve el código. El código no llama a servicios externos ni modelos de IA. No solicita permiso para borrar Rems.

## Compilación

Requiere Node.js 18 o superior y `zip`. Las dependencias están fijadas en `package-lock.json`.

```sh
npm ci --ignore-scripts
npm run check-types
npm test
npm run package
```

La compilación genera los componentes de las prácticas y el lanzador móvil para RemNote. Añade una huella del contenido a las URL para evitar una versión anterior de la caché. Las pruebas usan tarjetas ficticias y no modifican el historial real.

## Documentación de RemNote

- [Almacenamiento sincronizado](https://plugins.remnote.com/advanced/storage)
- [Extensiones no listadas](https://plugins.remnote.com/advanced/unlisted_plugins)
- [Entrega y revisión de extensiones](https://plugins.remnote.com/advanced/submitting_plugins)
- [Limitaciones sin conexión](https://help.remnote.com/en/articles/6752029-offline-mode)

El proyecto conserva la licencia MIT de la plantilla original de RemNote.
