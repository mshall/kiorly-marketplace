# Centro de contenido y ciclo de publicación del CMS

> Cómo una página de contenido público pasa de borrador a publicada y vuelve atrás, con dos personas.

## Propósito {#purpose}

El centro de contenido es el lugar único para el contenido público de marketplace y business. Enlaza con las herramientas SEO, Planes y páginas de aterrizaje y ejecuta un único flujo de publicación: borrador, comprobación, vista previa, revisión, aprobación, programación, publicación, verificación y restauración de una versión anterior.

## A quién va dirigido {#who}

Los puestos de Marketing, Crecimiento, Legal y superadministrador. Cada superficie (Marketplace, Business, Gobernanza compartida) se limita a sus propios puestos.

## Permisos necesarios {#permissions}

Lectura: cc.content.read. Editar, validar, previsualizar, enviar, programar y retirar exigen un puesto de escritura. Aprobar, rechazar, publicar, verificar y restaurar exigen un puesto de aprobación (legal o superadministrador de esa superficie). Los editores de marketplace no cambian contenido Business ni al revés; la superficie compartida es para puestos legales y de emergencia.

## Requisitos previos {#prerequisites}

El interruptor de publicación del CMS está activado (CONTROL_CENTER_CMS_PUBLISH_ENABLED). El texto se introduce en inglés y árabe.

## Dónde encontrarlo {#where}

Barra lateral: Content (Gobernanza), Contenido marketplace o Contenido business según su espacio.

## Ruta de navegación {#navigation}

Espacio de trabajo, entrada Content, luego el panel Constructor de páginas.

## Resumen de la pantalla {#screen}

Enlaces del centro (SEO, Planes, Páginas de aterrizaje, SEO de crecimiento, cada uno solo si puede abrirlo), el panel de publicación con la cadena de estados y contadores, un resumen de operaciones de contenido, el constructor de páginas con la lista de documentos y el panel de la mediateca.

## Explicación de los campos {#fields}

Slug (dirección del documento), título en inglés y árabe, pestaña de idioma, bloques (piezas restringidas; sin scripts ni HTML inseguro), motivo y hora de programación. Los tipos de contenido son plantillas restringidas: página marketplace, página business, FAQ, banner, anuncio, texto legal.

## Paso a paso {#steps}

1. Abra Content y elija Crear tras introducir un slug y los dos títulos.
2. Construya la página con bloques, en inglés y en árabe.
3. Elija validate y luego preview y lea la vista previa.
4. Elija submit para revisión.
5. Otro aprobador elige approve (o reject con una nota).
6. Opcional: elija una hora y schedule; si no, el aprobador elige publish.
7. Elija verify tras publicar para confirmar que la salida preparada está en línea.

## Resultado esperado {#result}

El documento pasa por DRAFT, VALIDATED, PREVIEWED, IN_REVIEW, APPROVED, SCHEDULED, PUBLISHED y VERIFIED. Los contadores del panel lo siguen. Las versiones anteriores quedan en el historial.

## Ejemplo sintético {#example}

Sintético: cree el documento faq-synthetic-001 con el título Synthetic FAQ, añada un bloque de texto en cada idioma, valide, previsualice y envíe. Un segundo aprobador sintético aprueba y publica; el contador PUBLISHED sube en uno.

## Estados {#states}

DRAFT, VALIDATED, PREVIEWED, IN_REVIEW, APPROVED, SCHEDULED, PUBLISHED, VERIFIED, y los estados laterales REJECTED, WITHDRAWN y SUPERSEDED (versión publicada antigua reemplazada por una más nueva).

## Aprobaciones {#approvals}

Ejecutor-revisor: el autor envía, otro aprobador decide. El texto legal y la superficie compartida solo los aprueban puestos legales o de emergencia.

## Errores frecuentes {#errors}

La publicación del CMS está desactivada: interruptor en false. FORBIDDEN_SURFACE o FORBIDDEN_SCOPE: el documento está en una superficie o mercado que su puesto no cubre. PUBLISH_AT_REQUIRED: elija una hora antes de programar. Un fallo de validación indica el bloque o campo que corregir.

## Solución de problemas {#troubleshooting}

Faltan botones esperados: tiene un puesto de escritura sin puesto de aprobación, o al revés. Falta un enlace del centro: no puede abrir esa herramienta. Contadores no disponibles: la fuente del resumen no respondió; recargue una vez.

## Deshacer y recuperación {#undo}

Retire un documento aún no publicado. Para volver atrás tras publicar, restaure una versión anterior: crea un borrador nuevo con ese contenido y conserva todo el historial; luego vuelva a pasar por revisión.

## Seguridad {#security}

No se aceptan adjuntos clínicos como medios públicos. Solo se permiten bloques restringidos. Los artículos de ayuda administrativa nunca los lee el CMS público y no pueden publicarse en él. Cada paso queda auditado.

## Artículos relacionados {#related}

Bandeja de aprobaciones, Glosario, Usar el centro de ayuda.

## Glosario {#glossary}

Superficie: Marketplace, Business o Gobernanza compartida. Preparación (staging): la salida pública preparada de un documento publicado. Restaurar: nuevo borrador a partir de una versión antigua.

## Última versión verificada {#verified}

Verificado con la versión main@60bce35c el 2026-12-17 leyendo la página de la consola y su API; versión del artículo 1.0.0. Si la consola ha cambiado desde entonces, confíe en la pantalla e informe de la diferencia con el botón de comentarios.
