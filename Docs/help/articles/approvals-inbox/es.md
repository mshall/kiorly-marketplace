# Bandeja de aprobaciones

> Una bandeja única para solicitudes que necesitan decidir una segunda persona.

## Propósito {#purpose}

La bandeja reúne solicitudes pendientes de varias áreas (indicadores de funciones, alta de socios, precios de planes, versiones SEO, campañas, acceso temporal) para que quien aprueba no visite cada consola. La decisión llama a la API del área propietaria.

## A quién va dirigido {#who}

Superadministradores y administradores de Operaciones que aprueban.

## Permisos necesarios {#permissions}

Capacidad cc.approvals.read. Cada fila exige además el derecho a decidir ese tipo; los botones solo aparecen si puede actuar.

## Requisitos previos {#prerequisites}

MFA reciente para decidir.

## Dónde encontrarlo {#where}

Entrada Approvals de la barra lateral.

## Ruta de navegación {#navigation}

Approvals, /control-center/approvals.

## Resumen de la pantalla {#screen}

Totales por tipo y lista de filas con solicitante, tipo, resumen, antigüedad y botones de acción.

## Explicación de los campos {#fields}

Tipo, solicitante, resumen, fecha, estado, motivo (necesario para rechazar algunos tipos).

## Paso a paso {#steps}

1. Abra Approvals.
2. Lea la fila y, si hace falta, siga su enlace al origen.
3. Elija Aprobar o Rechazar; añada un motivo si se pide.
4. Confirme con MFA si se solicita.
5. La fila sale de la cola y el área de origen muestra el nuevo estado.

## Resultado esperado {#result}

La solicitud se decide una vez, por usted, y queda auditada.

## Ejemplo sintético {#example}

Sintético: aparece una propuesta de precio del plan sintético Pro hecha por A. B la aprueba; A no ve botones en su fila.

## Estados {#states}

Pendiente, aprobada, rechazada, retirada. El solicitante puede retirarla.

## Aprobaciones {#approvals}

La autoaprobación está bloqueada en pantalla y API. Debe decidir otra persona.

## Errores frecuentes {#errors}

Se requiere step-up: inicie sesión de nuevo con MFA. No permitido: usted la propuso o no tiene el derecho para ese tipo.

## Solución de problemas {#troubleshooting}

Falta una solicitud: quizá ya está decidida o su puesto no cubre su tipo o mercado.

## Deshacer y recuperación {#undo}

Una decisión no se deshace aquí; inicie una nueva solicitud en el área de origen.

## Seguridad {#security}

La bandeja solo muestra resúmenes. Las decisiones se comprueban en el servidor y se auditan.

## Artículos relacionados {#related}

Indicadores de funciones, Gestión comercial, Glosario.

## Glosario {#glossary}

Ejecutor-revisor: uno propone, otro decide.

## Última versión verificada {#verified}

Verificado con la versión main@60bce35c el 2026-12-17 leyendo la página de la consola y su API; versión del artículo 1.0.0. Si la consola ha cambiado desde entonces, confíe en la pantalla e informe de la diferencia con el botón de comentarios.
