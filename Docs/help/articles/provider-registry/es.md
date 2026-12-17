# Registro de proveedores

> Encuentre organizaciones de proveedores y lea sus dimensiones de estado independientes en una sola tabla. Solo lectura.

## Propósito {#purpose}

El registro lista las organizaciones de proveedores (clínicas, farmacias, laboratorios y otras) del espacio Business. Cada fila muestra varios estados independientes lado a lado (adquisición, incorporación, preparación comercial, suscripción, actividad, marketplace, cumplimiento) para saber cómo está una organización sin abrirla.

## A quién va dirigido {#who}

Los puestos de Éxito del cliente, Ventas, Operaciones, Finanzas y Legal del espacio Business, y los propietarios de la plataforma. Uso típico: encontrar una organización, filtrar un grupo (por ejemplo todas las STALE o PAST_DUE) y abrir una para ver su perfil completo.

## Permisos necesarios {#permissions}

Capacidad: abrir el registro de proveedores (cc.provider_registry.read). En la práctica la tienen los puestos Business de los roles anteriores y los propietarios de la plataforma. Los puestos solo de marketplace no la tienen. Las filas visibles también se limitan a los mercados y organizaciones de su asignación.

## Requisitos previos {#prerequisites}

El interruptor Provider 360 debe estar activado en el entorno (CONTROL_CENTER_PROVIDER_360_ENABLED). Si está apagado, la página lo indica y no muestra datos.

## Dónde encontrarlo {#where}

Espacio Business, entrada Provider 360 de la barra lateral (grupo Operate). El selector de espacios de arriba debe estar en Business, o abra la dirección directamente.

## Ruta de navegación {#navigation}

Espacio Business, luego Provider 360, que abre /control-center/providers.

## Resumen de la pantalla {#screen}

Una barra de filtros, una línea con el número de resultados, la tabla de organizaciones y los botones Anterior y Siguiente. El filtrado y la paginación ocurren en el servidor: la página nunca carga todo el registro.

## Explicación de los campos {#fields}

Búsqueda: referencia o nombre de la organización. Mercado: cualquiera, EG, SA o AE. Actividad: ACTIVE, STALE, INACTIVE o ACTIVITY_UNKNOWN. Adquisición: LEAD, IN_PIPELINE, WON o LOST. Marketplace: LIVE, PAUSED u OFF_MARKET. Preparación comercial: READY, NOT_READY o UNKNOWN. Suscripción: UNKNOWN, NEVER_SUBSCRIBED, ACTIVE_TRIAL, ACTIVE_PAID, FREE, PAST_DUE o CANCELLED. Columnas: organización (nombre, referencia, mercado, producto), salud con su puntuación y una columna por dimensión de estado.

## Paso a paso {#steps}

1. Abra Provider 360 en el espacio Business.
2. Escriba parte de un nombre o referencia en Búsqueda, o elija uno o más filtros. Cada cambio vuelve a la página 1.
3. Lea el número de resultados bajo los filtros.
4. Use Anterior y Siguiente para recorrer páginas de 25 filas.
5. Seleccione el nombre de una organización para abrir su perfil Provider 360.

## Resultado esperado {#result}

La tabla solo muestra organizaciones que cumplen todos los filtros y que su asignación cubre. El número coincide con los filtros. Al seleccionar un nombre se abre el perfil de la organización.

## Ejemplo sintético {#example}

Sintético: busque ORG-SYN-001 y ponga Suscripción en PAST_DUE. La tabla muestra la organización sintética Synthetic Clinic One (ORG-SYN-001, EG, CLINIC) con su salud, PAST_DUE en Suscripción y las demás dimensiones. Quite el filtro para ver de nuevo la lista completa.

## Estados {#states}

La salud se muestra como una etiqueta con puntuación, o un guion si no hay puntuación. UNKNOWN o ACTIVITY_UNKNOWN significa que la fuente no respondió; nunca se rellena con una suposición. La página tiene sus propios estados: cargando, vacío (ninguna organización), desactivado (interruptor apagado) y error.

## Aprobaciones {#approvals}

Ninguna en esta pantalla, que solo lee. Existen acciones masivas controladas (asignar responsable, añadir etiqueta, exportar selección) en la API para puestos autorizados, pero sin botón en esta página.

## Errores frecuentes {#errors}

Provider 360 está desactivado: el interruptor del entorno es false; pregunte a quien gestiona el entorno. Página sin acceso: su puesto no tiene la capacidad. No se pudo cargar: falló la llamada a la API; use Reintentar. Una organización abierta pero no cubierta por su asignación responde no encontrada.

## Solución de problemas {#troubleshooting}

Falta una organización: revise el filtro de mercado y su asignación, porque la lista se limita a los mercados y organizaciones que tiene asignados. Muchas filas dicen UNKNOWN: la fuente de facturación o actividad no está conectada en este entorno. Los filtros parecen ignorados: el servidor los aplica cuando deja de cambiarlos; espere a que se actualice el número.

## Deshacer y recuperación {#undo}

No se cambia nada en esta página, así que no hay nada que deshacer. Quite un filtro eligiendo Any o vaciando la búsqueda.

## Seguridad {#security}

El registro solo muestra metadatos operativos: sin datos clínicos, sin datos de contacto y sin importes financieros. Cada solicitud se comprueba en el servidor contra su asignación; ocultar una columna en pantalla nunca es el control. Los filtros solo pueden reducir lo que puede ver. Las consultas al registro quedan auditadas.

## Artículos relacionados {#related}

Provider 360 (perfil completo de una organización), Bandeja de aprobaciones, Informes y exportaciones.

## Glosario {#glossary}

Referencia de organización: el id de la organización en el propio producto. Salud: indicador combinado de las dimensiones de estado. Dimensión: un estado independiente, como suscripción o actividad.

## Última versión verificada {#verified}

Verificado con la versión main@60bce35c el 2026-12-17 leyendo la página de la consola y su API; versión del artículo 1.0.0. Si la consola ha cambiado desde entonces, confíe en la pantalla e informe de la diferencia con el botón de comentarios.
