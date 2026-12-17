# Informes y exportaciones seguras

> Ejecute un informe en la consola y solicite una exportación con caducidad que se vuelve a comprobar al descargar.

## Propósito {#purpose}

Los informes muestran cifras por dominio y mercado. Una exportación produce un archivo con controles adicionales. Las fuentes ausentes quedan vacías: nunca se inventan ceros.

## A quién va dirigido {#who}

Puestos con acceso a informes en su espacio.

## Permisos necesarios {#permissions}

Capacidad cc.reporting.read. Los datos se limitan a sus mercados y espacio. Algunas exportaciones necesitan que otra persona apruebe.

## Requisitos previos {#prerequisites}

El interruptor de informes está activado (CONTROL_CENTER_REPORTING_ENABLED).

## Dónde encontrarlo {#where}

Entrada Reporting de la barra lateral.

## Ruta de navegación {#navigation}

Reporting, /control-center/reporting.

## Resumen de la pantalla {#screen}

Selectores de dominio, mercado y agrupación; Ejecutar informe; tabla; Solicitar exportación segura; lista de sus exportaciones.

## Explicación de los campos {#fields}

Dominio, mercado, agrupación. Exportación: definición del informe y motivo.

## Paso a paso {#steps}

1. Elija dominio, mercado y agrupación.
2. Ejecute el informe y lea la tabla.
3. Solicite la exportación segura con un motivo.
4. Si se requiere aprobación, otra persona aprueba en Approvals.
5. Descargue antes de que caduque; inicie sesión con MFA si se pide.

## Resultado esperado {#result}

Un CSV con celdas a prueba de fórmulas que caduca a las 4 h (por defecto) y puede revocarse.

## Ejemplo sintético {#example}

Sintético: dominio Proveedores, mercado EG, agrupado por estado de suscripción; exportación con el motivo 'synthetic check'. El archivo lista recuentos sintéticos por estado.

## Estados {#states}

Exportación: solicitada, pendiente de aprobación, lista, caducada, revocada, denegada.

## Aprobaciones {#approvals}

Las exportaciones sensibles necesitan la aprobación de otra persona.

## Errores frecuentes {#errors}

Informes desactivados: interruptor false. Exportación denegada: datos clínicos o fuera de su ámbito. Caducada: solicite de nuevo.

## Solución de problemas {#troubleshooting}

Una celda está vacía: su fuente no está conectada; se muestra con honestidad. La descarga falla: su acceso cambió desde la solicitud.

## Deshacer y recuperación {#undo}

Revoque una exportación que ya no quiere que se pueda descargar.

## Seguridad {#security}

Los datos clínicos siempre se deniegan. El acceso se recomprueba al descargar y al dar de baja o revocar. Los archivos se conservan 24 h.

## Artículos relacionados {#related}

Bandeja de aprobaciones, Registro de proveedores, Glosario.

## Glosario {#glossary}

A prueba de fórmulas: las celdas que empiezan por = se neutralizan.

## Última versión verificada {#verified}

Verificado con la versión main@60bce35c el 2026-12-17 leyendo la página de la consola y su API; versión del artículo 1.0.0. Si la consola ha cambiado desde entonces, confíe en la pantalla e informe de la diferencia con el botón de comentarios.
