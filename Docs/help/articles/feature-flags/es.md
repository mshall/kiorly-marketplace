# Indicadores de funciones y puertas de lanzamiento

> Active o desactive funciones con seguridad, con motivo, rastro de auditoría y una segunda persona cuando hay dinero.

## Propósito {#purpose}

Los indicadores deciden si una función acepta acciones nuevas. Apagar un indicador solo detiene acciones nuevas; nunca oculta datos existentes. Pestañas: indicadores, aprobaciones, auditoría, propagación y puertas de lanzamiento.

## A quién va dirigido {#who}

Los superadministradores cambian; Operaciones y otros leen.

## Permisos necesarios {#permissions}

Lectura: cc.flags.read. Cambio: solo superadministradores, con MFA reciente.

## Requisitos previos {#prerequisites}

Un motivo por cada cambio. Para una puerta de lanzamiento: evidencia registrada (id, aprobador, fecha, enlace del documento).

## Dónde encontrarlo {#where}

Entrada Feature flags de la barra lateral.

## Ruta de navegación {#navigation}

Feature flags, /flags.

## Resumen de la pantalla {#screen}

Una lista de indicadores por ámbito (global, mercado, producto), su estado y responsable; un cuadro de cambio; las pestañas de aprobaciones, auditoría, propagación y puertas.

## Explicación de los campos {#fields}

Indicador, ámbito, nuevo estado, motivo (obligatorio), ticket opcional, caducidad o programación opcional.

## Paso a paso {#steps}

1. Abra Feature flags y busque el indicador.
2. Elija Cambiar y el nuevo estado.
3. Escriba el motivo y, si sirve, un ticket y una caducidad.
4. Confirme con MFA.
5. Si el indicador está en un flujo de dinero y el ámbito es global o de mercado, el cambio espera a un segundo superadministrador en Approvals.
6. Siga la pestaña Propagación hasta que cada servicio informe el nuevo estado.

## Resultado esperado {#result}

El indicador toma el nuevo estado y la auditoría registra quién, cuándo y por qué.

## Ejemplo sintético {#example}

Sintético: apague el indicador sintético demo.new-widget para el mercado EG con el motivo 'synthetic drill'. Propagación muestra todos los servicios OFF; la auditoría lista el motivo.

## Estados {#states}

ON, OFF, programado, pendiente de aprobación, caducado. Propagación: pendiente, aplicado.

## Aprobaciones {#approvals}

Un indicador de flujo de dinero apagado en ámbito global o de mercado necesita un segundo superadministrador. Una parada de emergencia se aplica al instante y se revisa en 24 h. Una puerta de lanzamiento exige evidencia registrada.

## Errores frecuentes {#errors}

Motivo requerido. Step-up requerido. No es superadministrador. El autor no puede aprobar su solicitud.

## Solución de problemas {#troubleshooting}

Un cambio parece ignorado: vea Propagación; quizá un servicio aún no lo aplicó. No puede cambiarlo: solo tiene lectura.

## Deshacer y recuperación {#undo}

Devuelva el indicador con un nuevo cambio y motivo. La caducidad puede revertir un cambio temporal.

## Seguridad {#security}

Cada cambio se audita con actor y motivo. Los indicadores no conceden acceso; solo activan o detienen funciones.

## Artículos relacionados {#related}

Bandeja de aprobaciones, Integraciones de pago, Glosario.

## Glosario {#glossary}

Puerta de lanzamiento: evidencia de que una función puede salir. Propagación: difusión de un cambio a todos los servicios.

## Última versión verificada {#verified}

Verificado con la versión main@60bce35c el 2026-12-17 leyendo la página de la consola y su API; versión del artículo 1.0.0. Si la consola ha cambiado desde entonces, confíe en la pantalla e informe de la diferencia con el botón de comentarios.
