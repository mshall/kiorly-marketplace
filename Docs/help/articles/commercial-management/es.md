# Gestión comercial: planes, precios y descuentos

> El centro Business para planes, propuestas de precio y ofertas. La mayor parte de la edición se hace en la página Planes; este centro muestra estado y enlaces.

## Propósito {#purpose}

La gestión comercial es un centro sobre los sistemas existentes de planes, precios y ofertas. No mantiene un segundo catálogo. Muestra propuestas de precio pendientes, cambios programados, ofertas pendientes de aprobación y el estado del precio del plan Dental, y le lleva a la página donde se edita cada cosa.

## A quién va dirigido {#who}

Los puestos de Finanzas, Marketing y Operaciones del espacio Business, los publicadores de precios y los propietarios de la plataforma.

## Permisos necesarios {#permissions}

Lectura: capacidad cc.commercial_management.read. Proponer un precio exige un puesto de escritura (marketing, publicador de precios, administrador Business y similares); aprobar un precio se limita a un superadministrador o publicador de precios que NO sea quien propone. Los puestos solo de marketplace no pueden proponer aquí y la API los rechaza.

## Requisitos previos {#prerequisites}

El interruptor Commercial Management está activado (CONTROL_CENTER_COMMERCIAL_MANAGEMENT_ENABLED). Los precios pertenecen a cada producto (Clinic, Pharmacy, Lab); si un producto no está disponible, sus precios no se pueden mostrar.

## Dónde encontrarlo {#where}

Espacio Business, entrada Commercial management de la barra lateral (grupo Money).

## Ruta de navegación {#navigation}

Espacio Business, Commercial management, luego una pestaña de panel. Paquetes, derechos, ciclos de facturación, descuentos y contratos de empresa enlazan con Planes (/kiorly-plans).

## Resumen de la pantalla {#screen}

Una fila de pestañas: Resumen, Productos y paquetes, Derechos, Precios, Ciclos de facturación, Descuentos, Pruebas, Suscripciones, Contratos de empresa, Simulador, Cambios programados, Aprobaciones, Analítica, Historial de cambios, Precio del plan Dental. Cada panel nombra los sistemas existentes que reutiliza. El resumen muestra contadores; el historial, los cambios programados y las aprobaciones muestran una tabla de propuestas de precio.

## Explicación de los campos {#fields}

Resumen: propuestas pendientes, cambios programados, ofertas pendientes, nota de sincronización pública. Columnas del historial: id, producto, plan, mercado, importe con moneda, estado, inicio. En Planes, una versión de precio tiene mercado, moneda, periodo (mes o año), precio por (clínica o médico), importe, médicos incluidos, importe opcional por médico adicional, hora de inicio opcional y nota para quien aprueba.

## Paso a paso {#steps}

1. Abra la gestión comercial y lea los contadores del resumen.
2. Para cambiar un precio, abra Precios o Productos y siga el enlace a Planes.
3. En Planes elija el plan, luego Nueva versión de precio, y rellene mercado, moneda, periodo, unidad e importe.
4. Elija Previsualizar el impacto y lea el número de suscriptores afectados, el cambio en el ingreso mensual recurrente y los avisos.
5. Elija Proponer este precio. Todavía no se publica nada.
6. Otro superadministrador o publicador de precios abre la propuesta (bandeja de aprobaciones), aprueba o rechaza, confirmando su sesión con MFA si se pide.
7. Compruebe la propuesta en el historial: estado y hora de inicio.

## Resultado esperado {#result}

La propuesta aparece en el historial como PENDING. Tras la aprobación de otra persona pasa a estar activa a su hora de inicio (o al aprobarse si el inicio está vacío); los suscriptores pasan al nuevo precio en su siguiente renovación tras el aviso. La página de aterrizaje lo muestra en aproximadamente un minuto.

## Ejemplo sintético {#example}

Sintético: proponga el plan Clinic Pro, mercado EG, moneda EGP, MONTHLY, por clínica, importe 1000.00 (número sintético, no un precio real). La vista previa dice que 3 suscriptores sintéticos pasarían en la renovación. Tras la aprobación de un segundo aprobador, el historial muestra la fila APPROVED con su inicio.

## Estados {#states}

Propuesta de precio: PENDING, APPROVED, REJECTED, WITHDRAWN. Versión de precio de un plan: Activa, Programada, Reemplazada. Oferta: borrador, pendiente de aprobación, publicada, revertida. Precio del plan Dental: NO_ACTIVE_PRICE hasta que se proponga y apruebe un precio; la consola nunca inventa uno.

## Aprobaciones {#approvals}

Cada precio sigue el principio ejecutor-revisor: otro superadministrador o publicador de precios aprueba, con MFA reciente. Las ofertas (descuentos) también exigen un publicador distinto de quien propone, y una oferta aprobada puede retirarse de inmediato con un motivo. La autoaprobación la bloquean la pantalla y la API.

## Errores frecuentes {#errors}

Commercial Management está desactivado: interruptor del entorno en false. FORBIDDEN_WORKSPACE: un puesto solo de marketplace intentó proponer. Importe rechazado: dígitos con un máximo de dos decimales. Producto no disponible: sus precios no se muestran; no se pierde nada; reintente.

## Solución de problemas {#troubleshooting}

No hay pantalla de descuentos: las ofertas existen como API (admin/kiorly-offers) con borrador, vista previa, envío, aprobación, rechazo y reversión, pero la consola aún no tiene página; consulte a un ingeniero. Los contadores muestran un guion: la fuente no respondió. La página de aterrizaje no muestra el nuevo precio: revise la hora de inicio y que la propuesta esté aprobada.

## Deshacer y recuperación {#undo}

Retire una propuesta que siga pendiente. Un precio publicado se reemplaza con una nueva propuesta (la versión anterior queda en el historial). Una oferta se puede revertir con un motivo; eso no toca los precios ni las suscripciones existentes.

## Seguridad {#security}

Aquí no aparecen datos de tarjetas ni cuentas bancarias. Un cambio de precio exige dos personas distintas y MFA reciente. Cada propuesta, aprobación y reversión queda auditada. Un aviso de la vista previa (cambio grande, precio cero) es solo un consejo; la decisión es de quien aprueba.

## Artículos relacionados {#related}

Bandeja de aprobaciones, Provider 360, Glosario.

## Glosario {#glossary}

Propuesta: versión de precio solicitada que no publica nada hasta ser aprobada. Ejecutor-revisor: una persona propone, otra decide. Derecho: función incluida en un plan.

## Última versión verificada {#verified}

Verificado con la versión main@60bce35c el 2026-12-17 leyendo la página de la consola y su API; versión del artículo 1.0.0. Si la consola ha cambiado desde entonces, confíe en la pantalla e informe de la diferencia con el botón de comentarios.
