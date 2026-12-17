# Provider 360

> El perfil de una organización de proveedor: dimensiones de estado, actividad y las pestañas que sus permisos permiten.

## Propósito {#purpose}

Provider 360 reúne lo que el Control Center sabe de una organización de proveedor: salud, dimensiones de estado independientes, último inicio de sesión frente al último uso significativo y otras pestañas. Permite valorar una organización en un solo lugar sin abrir varias consolas.

## A quién va dirigido {#who}

Los puestos de Éxito del cliente, Ventas, Operaciones, Finanzas, Legal y Soporte del espacio Business, y los propietarios de la plataforma.

## Permisos necesarios {#permissions}

Capacidad: abrir el registro de proveedores (cc.provider_registry.read). Algunas pestañas exigen más: Adquisición para puestos CRM, Comercial para puestos comerciales, Cumplimiento para puestos de cumplimiento. La API omite de la respuesta los datos de una pestaña que no puede ver; la pantalla solo lista las que usted tiene.

## Requisitos previos {#prerequisites}

El interruptor Provider 360 está activado (CONTROL_CENTER_PROVIDER_360_ENABLED) y la organización está dentro de su asignación (mercados y organizaciones).

## Dónde encontrarlo {#where}

Desde el registro de proveedores, seleccione el nombre de una organización. La dirección tiene la forma /control-center/providers/ seguida de la referencia de la organización.

## Ruta de navegación {#navigation}

Espacio Business, Provider 360, seleccione una organización.

## Resumen de la pantalla {#screen}

Un enlace de vuelta al registro, el nombre de la organización, una línea con salud y puntuación, mercado y producto, una fila de pestañas y el contenido de la pestaña elegida. Pestañas siempre presentes: Resumen, Incorporación, Actividad, Marketplace, Adopción, Soporte. Se añaden según sus derechos: Adquisición, Comercial, Cumplimiento.

## Explicación de los campos {#fields}

El resumen lista los estados de adquisición, incorporación, preparación comercial, suscripción, actividad, marketplace y cumplimiento, y el origen de la cifra de salud. Actividad muestra el último inicio de sesión y el último uso significativo, cada uno con estado, hora y fuente. Las demás pestañas muestran como texto formateado los datos que devolvió la API; aún no son pantallas diseñadas. Comercial añade un bloque de ingresos cuando la porción de ingresos está activada.

## Paso a paso {#steps}

1. Abra el registro de proveedores y seleccione una organización.
2. Lea la línea de salud y los estados del resumen.
3. Abra la pestaña Actividad. Compare el último inicio de sesión con el último uso significativo: se puede iniciar sesión sin trabajar de verdad.
4. Abra cualquier otra pestaña que necesite. Una pestaña que no tiene simplemente no aparece.
5. Use el enlace de vuelta para regresar al registro.

## Resultado esperado {#result}

Ve el perfil de la organización solo con las pestañas que permiten sus capacidades. Los estados sin fuente dicen UNKNOWN o ACTIVITY_UNKNOWN en lugar de una suposición.

## Ejemplo sintético {#example}

Sintético: abra ORG-SYN-001. El resumen muestra suscripción PAST_DUE y actividad STALE. La pestaña Actividad muestra un último inicio de sesión en una fecha sintética reciente y un último uso significativo con estado ACTIVITY_UNKNOWN porque no hay fuente de actividad conectada en este entorno.

## Estados {#states}

Salud: una etiqueta y una puntuación o un guion. Los estados de actividad vienen de la fuente de actividad; ACTIVITY_UNKNOWN significa fuente ausente. Una pestaña con datos retenidos explica que no están disponibles para su puesto. Una marca clínica indica que los datos clínicos están denegados: Provider 360 nunca muestra historiales clínicos.

## Aprobaciones {#approvals}

Ninguna. Provider 360 es aquí de solo lectura. Los cambios de suscripciones o condiciones comerciales se hacen en la gestión comercial y los planes, con sus propias aprobaciones.

## Errores frecuentes {#errors}

Provider 360 está desactivado: el interruptor del entorno es false. No encontrado: la organización no existe o su asignación no la cubre (se ven igual a propósito). No se pudo cargar: use Reintentar. Mensaje de pestaña denegada: su puesto no tiene la capacidad de esa pestaña.

## Solución de problemas {#troubleshooting}

Falta una pestaña esperada: depende de su capacidad, no de la pantalla; pida a su administrador que revise su acceso. Las cifras difieren de la facturación: la pestaña Comercial lee proyecciones de facturación; una proyección ausente dice UNKNOWN. La página va lenta: el perfil reúne varias fuentes; reintente una vez y luego informe con el botón de comentarios.

## Deshacer y recuperación {#undo}

Aquí no se cambia nada. Salir de la página no cambia nada.

## Seguridad {#security}

Solo metadatos operativos. Los datos clínicos nunca se cargan. La API elimina la carga de las pestañas que su puesto no puede ver, así que ocultar una pestaña en pantalla no es el control. Las organizaciones fuera de ámbito responden no encontrada. El acceso queda auditado.

## Artículos relacionados {#related}

Registro de proveedores, Glosario.

## Glosario {#glossary}

Último inicio de sesión: la última entrada de los usuarios de la organización según la fuente de identidad. Último uso significativo: el último evento real del producto, una señal más estricta que un inicio de sesión. ACTIVITY_UNKNOWN: ninguna fuente de actividad respondió.

## Última versión verificada {#verified}

Verificado con la versión main@60bce35c el 2026-12-17 leyendo la página de la consola y su API; versión del artículo 1.0.0. Si la consola ha cambiado desde entonces, confíe en la pantalla e informe de la diferencia con el botón de comentarios.
