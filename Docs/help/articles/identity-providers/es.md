# Proveedores de identidad e inicio de sesión del personal

> Vea qué proveedor de identidad inicia sesión al personal, cambie su configuración con doble control y ensaye una migración con identidades sintéticas.

## Propósito {#purpose}

Esta zona muestra el modo del proveedor de identidad (Cognito por defecto, Keycloak admitido, sin cambio forzado) y los proveedores registrados, que vienen del servicio de identidad Passport. Contiene el ciclo de configuración, un asistente de migración de ensayo y el estado de recuperación.

## A quién va dirigido {#who}

Propietarios de la plataforma, superadministradores y el Identity Provider Steward. Los superadministradores de producto no heredan este acceso.

## Permisos necesarios {#permissions}

Capacidad cc.identity_providers.read, solo de los roles anteriores. Los cambios exigen además MFA reciente.

## Requisitos previos {#prerequisites}

Un inicio de sesión reciente con MFA. Para un ensayo de migración: un id de aprobación de confianza con forma IDPAPR- y el reconocimiento de los riesgos.

## Dónde encontrarlo {#where}

Espacio Global, Identity providers (grupo Governance).

## Ruta de navegación {#navigation}

Espacio Global, Identity providers, pestañas Resumen, Configuración, Migración, Seguridad.

## Resumen de la pantalla {#screen}

Resumen: modo actual y proveedores. Configuración: ciclo de cambio. Migración: asistente. Seguridad: estado de recuperación y protecciones.

## Explicación de los campos {#fields}

Clave del proveedor, modo, motivo, id de aprobación (IDPAPR-...), reconocimiento de riesgos. Aquí nunca se escribe un secreto.

## Paso a paso {#steps}

1. Abra Identity providers y lea el resumen.
2. En Configuración cree un cambio con un motivo. Es una propuesta, no un interruptor.
3. Una segunda persona autorizada lo aprueba; ambas confirman con MFA.
4. En Migración use solo identidades sintéticas: escriba el id de aprobación, marque el reconocimiento de riesgos y ejecute el ensayo.
5. Lea el informe: las contraseñas no se pueden transferir y la MFA debe inscribirse de nuevo.

## Resultado esperado {#result}

Un cambio de configuración queda registrado como aprobado y se aplica mediante el servicio de identidad. Un ensayo informa de lo que se movería y lo que no.

## Ejemplo sintético {#example}

Sintético: proponga activar el proveedor Keycloak para un grupo de prueba con el motivo 'rehearsal'. El steward aprueba. El ensayo mueve 5 usuarios sintéticos e informa de 5 que necesitan inscribir MFA.

## Estados {#states}

Cambio: borrador, pendiente, aprobado, rechazado. Migración: solo ensayo. La migración de usuarios reales está bloqueada en esta versión.

## Aprobaciones {#approvals}

Ejecutor-revisor más step-up. Ningún interruptor booleano aplica un cambio por sí solo.

## Errores frecuentes {#errors}

Acceso denegado: su rol no es uno de los tres. Se requiere step-up: inicie sesión de nuevo con MFA. Migración bloqueada: solo se aceptan identidades sintéticas.

## Solución de problemas {#troubleshooting}

La página no muestra proveedores: el servicio de identidad no respondió; reintente más tarde e informe al propietario. Bucle de step-up: su sesión no tiene MFA reciente; cierre sesión y vuelva a entrar.

## Deshacer y recuperación {#undo}

Un cambio se revierte con un nuevo cambio aprobado. Un ensayo no cambia nada real.

## Seguridad {#security}

No se muestra ningún secreto ni contraseña. La migración de usuarios reales está bloqueada. Cada acción queda auditada. El acceso a la documentación no concede estos derechos.

## Artículos relacionados {#related}

Bandeja de aprobaciones, Permisos efectivos, Glosario.

## Glosario {#glossary}

Step-up: inicio de sesión reforzado y reciente para una acción sensible. Steward: rol que cuida los ajustes de identidad.

## Última versión verificada {#verified}

Verificado con la versión main@60bce35c el 2026-12-17 leyendo la página de la consola y su API; versión del artículo 1.0.0. Si la consola ha cambiado desde entonces, confíe en la pantalla e informe de la diferencia con el botón de comentarios.
