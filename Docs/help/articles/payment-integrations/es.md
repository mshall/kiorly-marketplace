# Integraciones de pago y webhooks

> Compruebe que cada proveedor de pagos está listo, encuentre la dirección de webhook que debe registrar y entienda cómo se aprueban los cambios.

## Propósito {#purpose}

Dos pantallas cubren los proveedores de pago. La comprobación de conexión es un control de preparación: si cada proveedor está activado, si sus secretos están presentes, si la comprobación de firma del webhook pasa y qué dirección de webhook hay que registrar en el proveedor. El Payment Control Center gestiona proveedores, mercados, comercios y enrutamiento como propuestas que aprueba una segunda persona.

## A quién va dirigido {#who}

Propietarios de la plataforma y puestos de Operaciones para la comprobación de conexión; propietarios, Operaciones y Finanzas para el Payment Control Center.

## Permisos necesarios {#permissions}

Comprobación de conexión: capacidad cc.payments_connection.read. Payment Control Center: cc.pay_control.read. Aprobar un cambio exige un superadministrador distinto de su autor. Los roles de los espacios Marketplace y Business no las tienen por defecto.

## Requisitos previos {#prerequisites}

Sepa si el entorno es mock o real. En modo mock la comprobación no llama a ningún proveedor. Los secretos no se escriben aquí; están en el almacén de secretos y se muestran solo por nombre de referencia.

## Dónde encontrarlo {#where}

Comprobación de conexión y Payment Control Center, ambos en el grupo Money del espacio Global.

## Ruta de navegación {#navigation}

Espacio Global, Payments connection (/payments-connection); espacio Global, Payment Control Center (/pay-control) con pestañas Resumen, Proveedores, Países, Comercios, Enrutamiento, Operaciones financieras, Gobernanza.

## Resumen de la pantalla {#screen}

Comprobación: un resumen (modo mock o real, entorno sandbox o live, estado global, dirección pública de la API), una tarjeta por proveedor (Paymob, Fawry, InstaPay, pasarela de tarjeta) con estado activado, autoprueba de firma, estado del circuito, referencias de secretos presentes o ausentes, dirección de webhook y dónde registrarla; luego una tabla de ajustes. El Control Center tiene una pestaña por área; Gobernanza lista cada versión de configuración.

## Explicación de los campos {#fields}

Global: Mock, Ready, Ready with warnings o Not ready. Referencia de secreto: nombre del secreto, nombre de variable y si está presente. Dirección de webhook: cópiela en el panel del proveedor. Ajustes: orden, comisión, 3-D Secure, captura, ventana de reembolso, tiempo de espera y reintentos; un valor que finanzas no ha dado dice Needs finance input y nunca se inventa.

## Paso a paso {#steps}

1. Abra Payments connection y lea el resumen: modo, entorno, estado global.
2. Para cada proveedor revise activado, firma, circuito y secretos. Los secretos que faltan se listan.
3. Copie la dirección de webhook y regístrela en el panel del proveedor (dónde registrarla figura en la tarjeta).
4. En un entorno real elija Run live probe: una llamada autenticada de solo lectura por proveedor activado.
5. Para cambiar proveedores, mercados, comercios o enrutamiento, abra el Payment Control Center, revise el cambio (la API lo valida y muestra una simulación de enrutamiento), escriba un motivo de al menos 10 caracteres y elija Propose for approval.
6. Otro superadministrador abre Gobernanza, lee la diferencia y aprueba o rechaza.

## Resultado esperado {#result}

La comprobación muestra Ready (o los elementos que faltan con exactitud). Una propuesta se convierte en una nueva versión de configuración que espera a una segunda persona; tras la aprobación está en vigor y el rastro de auditoría muestra quién hizo qué.

## Ejemplo sintético {#example}

Sintético: en un entorno sandbox la tarjeta de Paymob está activada, la firma pasa y falta una referencia de secreto. Añade el secreto en el almacén (fuera de esta pantalla), recarga y el estado global pasa de Not ready a Ready.

## Estados {#states}

Modo: mock o real. Entorno: sandbox o live. Global: MOCK, OK, WARN, FAIL. Circuito: cerrado, abierto o semiabierto. Versión de configuración: PENDING_APPROVAL, APPROVED, ACTIVE, REJECTED, ROLLED_BACK, SUPERSEDED.

## Aprobaciones {#approvals}

Todo cambio en el Payment Control Center es una propuesta; la aprueba un superadministrador distinto del autor; el autor no puede aprobar la suya. Los ajustes se cambian por la API (PUT /admin/payments/settings/{provider}) y cada cambio queda auditado. Una parada de emergencia de pagos nuevos surte efecto al instante con una persona y requiere otra distinta para levantarla.

## Errores frecuentes {#errors}

Not ready: falta un secreto, falla la autoprueba de firma o se listan problemas de arranque; corrija el elemento indicado. El botón de sonda en vivo está desactivado en modo mock. Propuesta rechazada: la API explica el motivo; corrija el campo. No puede aprobar su propia propuesta: pida a otro superadministrador.

## Solución de problemas {#troubleshooting}

El proveedor dice que el webhook falló: compare la dirección registrada con la mostrada aquí y compruebe la referencia del secreto de firma. Todo dice Mock en un entorno en vivo: el entorno sigue en modo mock; pregunte al propietario de la plataforma. Un cambio no se aplica: sigue esperando aprobación en Gobernanza.

## Deshacer y recuperación {#undo}

Una versión de configuración puede revertirse: se crea una versión NUEVA con el contenido antiguo y sigue la misma aprobación. Una parada de emergencia la levanta una segunda persona. Reembolsos, webhooks y conciliación continúan durante una parada.

## Seguridad {#security}

Los secretos aparecen solo por referencia, nunca como valores. No se muestran números de tarjeta. Los cambios exigen dos personas distintas y MFA reciente para quien aprueba. Los ajustes del flujo de dinero nunca se inventan. Todo queda auditado.

## Artículos relacionados {#related}

Bandeja de aprobaciones, Indicadores de funciones, Glosario.

## Glosario {#glossary}

PSP: proveedor de servicios de pago. Webhook: llamada del proveedor a Kiorly sobre un pago. Circuito: interruptor de seguridad que deja de llamar a un proveedor que falla de forma repetida. Mock: sustituto seguro de un proveedor.

## Última versión verificada {#verified}

Verificado con la versión main@60bce35c el 2026-12-17 leyendo la página de la consola y su API; versión del artículo 1.0.0. Si la consola ha cambiado desde entonces, confíe en la pantalla e informe de la diferencia con el botón de comentarios.
