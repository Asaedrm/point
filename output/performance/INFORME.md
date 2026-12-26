# Point · Capacidad de staging

26 de diciembre de 2026 · [API de staging](https://api-point-staging.asaedrm.com/readyz) · HTTPS y WebSocket desde un solo equipo externo

**Para planificar, empezaría con unas 100 cajas activas por instancia** si cada una registra una venta por minuto y cada venta actualiza cuatro cajas. Si todas reciben los mismos avisos, el presupuesto alcanza para unas 27 a ese ritmo. Son proyecciones del tráfico. La prueba usó una sucursal, una cuenta y conexiones virtuales que compartían la sesión, sin validar ese número de usuarios distintos.

## Qué se midió

- Coolify mostró 1,5 CPU y 768 MiB como límites del contenedor. La API usa Bun, Rust y SQLite. Las métricas disponibles del VPS incluyen otras aplicaciones. No se determinó la saturación de CPU, RAM o disco de Point.
- El cliente midió desde el envío hasta la lectura y validación del JSON. Incluye red y proxy. No incluye renderizado, almacenamiento local de la app ni las solicitudes OPTIONS del navegador. La mediana es el p50. El p95 es el tiempo que cubre al 95 % de las muestras, redondeado al rango superior.
- Se comprobó el entorno por /readyz antes de autenticar. Las peticiones llevaban el origen de la caja web y la cookie de sesión. Cada cliente abrió un WebSocket y esperó la confirmación de suscripción. Las cifras de tráfico excluyen comprobaciones de salud, avisos y métricas derivadas.
- Se detuvo la carga ante un error, desconexión inesperada o demora de más de 2,5 s detectada al completar una operación. El generador limita a 3.200 peticiones en 60 s por ejecución, aparte del cierre de sesión. No se buscó interrumpir el servicio ni agotar la cuota compartida.

## Consultas con 24 productos y 100 tickets

Imagen de API `95bb0cbb99ab`. Cada caja se sincronizó cada 12 s de forma escalonada con dos solicitudes, perfil y consulta de cambios por cursor. En la fase mixta, cada 10 s se alternaron consultas por cursor y recargas completas con una tercera petición de personal. El estado completo inicial ocupaba 71.436 bytes de JSON. Cada fase indica conexiones abiertas, no peticiones simultáneas en el servidor.

| Fase | Duración | Peticiones | Peticiones/s | Mediana | p95 | p99 | p95 del ciclo |
|---|---:|---:|---:|---:|---:|---:|---:|
| 24 cajas | 12 s | 48 | 4,0 | 51,9 ms | 59,8 ms | 68,6 ms | 118,6 ms |
| 96 cajas | 24 s | 384 | 16,0 | 50,4 ms | 61,2 ms | 178,0 ms | 119,6 ms |
| 160 cajas | 24 s | 640 | 26,6 | 53,4 ms | 65,0 ms | 71,4 ms | 122,8 ms |
| 200 cajas | 24 s | 800 | 33,3 | 53,0 ms | 68,5 ms | 79,9 ms | 132,0 ms |
| 200 cajas, mezcla de lecturas | 70 s | 3.500 | 49,9 | 59,8 ms | 84,6 ms | 99,4 ms | 221,8 ms |

Las cinco fases completaron **5.372 peticiones sin errores**. El p95 de apertura y suscripción de los 200 WebSockets fue de 306,3 ms. En la fase mixta hubo como máximo seis peticiones HTTP en vuelo desde el equipo de prueba. El p95 de las 700 descargas completas fue de 91,4 ms. El servidor seguía disponible al terminar. Durante esta fase Coolify mostró 31,6 % de CPU y 34 % de memoria para todo el VPS en una lectura puntual.

Como referencia, con la versión anterior y la sucursal vacía, la carga mixta alcanzó 50,0 peticiones/s con p95 de 65,4 ms. El p95 de la descarga completa fue de 68,4 ms para un estado inicial de 3.072 bytes. Cambiaron la imagen, la carga del servidor, el horario y el tamaño de los datos, por lo que la comparación no aísla el efecto del historial.

En las seis ejecuciones se registraron 12.880 llamadas a la API de caja, de las cuales 12.877 respondieron correctamente y tres devolvieron 503 en la interrupción descrita más abajo. Las tres ejecuciones posteriores a la recuperación sumaron 6.605 llamadas correctas y cero errores. Los tiempos de respuesta sostenidos a 49,9 peticiones/s son evidencia del ritmo probado durante 70 segundos. No se midió la capacidad máxima física ni la estabilidad durante una jornada.

## Ventas y avisos

Se crearon 24 productos de la categoría **Pruebas**, con 100 unidades por producto. Se cobraron 100 tickets ficticios en efectivo, cada uno por dos artículos de 10 MXN. Se verificaron los 100 identificadores únicos, las cantidades por producto y el corte de **Prueba de carga 20261226**. La caja quedó cerrada con 2.000 MXN simulados, diferencia cero y 2.200 unidades restantes. El catálogo, el historial, el corte y la auditoría permanecen en staging. No se usaron tarjetas, proveedores de pagos ni producción.

| Operación | Muestras correctas | Mediana | p95 | Máximo |
|---|---:|---:|---:|---:|
| Confirmar ventas, ambas versiones | 100 | 62,5 ms | 192,3 ms | 212,1 ms |
| Confirmar ventas, versión inicial | 79 | 62,2 ms | 178,7 ms | 182,9 ms |
| Confirmar ventas, versión nueva | 21 | 187,9 ms | 212,1 ms | 212,1 ms |
| Actualizar 16 clientes después de una venta, versión nueva | 80 | 315,4 ms | 355,0 ms | 368,0 ms |
| Recibir un aviso de sesión, versión nueva | 312 | 124,1 ms | 134,2 ms | 136,0 ms |
| Terminar la sincronización tras ese aviso, desde la acción original | 312 | 364,0 ms | 452,6 ms | 573,1 ms |

La versión inicial recibió dos lotes por tamaño de 1, 4, 8 y 16 ventas. Después se envió una venta cada 2 s con 4, 8, 12 y 16 clientes escuchando. Tras la interrupción se hizo otro lote de 16 y cinco ventas espaciadas con 16 clientes. La mezcla y la reutilización de conexiones difieren entre versiones. Las medianas de venta no permiten atribuir una regresión al despliegue. El pico de 16 envíos concurrentes tampoco representa una tasa sostenida de ventas.

En la versión nueva se provocaron además cuatro cambios de sesión por grupo de 8, 16, 24 y 30 clientes. Llegaron 312 de 312 avisos esperados y los clientes completaron perfil, estado de sucursal actualizado y personal. Estos grupos recibían el mismo cambio a la vez, sin sondeo periódico adicional. Los tiempos de actualización incluyen la escritura original, el aviso y las lecturas posteriores. Los eventos de sesión sirven para medir la difusión, no para calcular el coste de escribir una venta.

## Interrupción y recuperación

A las 09:06:19 UTC, después de 79 ventas, una petición de venta recibió HTTP 503. También fallaron con 503 la consulta de conciliación y el cierre de sesión. La comprobación de salud no se completó satisfactoriamente. Coolify mostraba antes la imagen `ecf03e409aec` y después `95bb0cbb99ab`. Ambas coincidieron con los prefijos SHA-256 de sus paquetes locales. El cambio de versión coincide con la interrupción. No hay evidencia suficiente para atribuirla a saturación ni para precisar su causa.

Al volver a estar disponible, se comprobaron 79 tickets y 2.242 unidades antes de reanudar con los mismos identificadores de operación. Las 21 ventas restantes completaron el objetivo sin duplicados. El cierre de la sesión interrumpida no pudo confirmarse. Su cookie solo estuvo en memoria y las sesiones del servidor vencen a las 12 horas. Las ejecuciones posteriores cerraron sus propias sesiones.

## Cómo calcular la capacidad

El [puente de la API](../../scripts/rust-bridge.ts#L95) cuenta hasta 3.600 solicitudes por ventana de un minuto entre todos los clientes de esa instancia. Es un promedio de 60/s, con posibles ráfagas. Los intentos de acceso, registro y cambio de contraseña comparten otra cuota de 30/min. El [servidor de avisos](../../scripts/live.ts#L153) admite 256 conexiones y 600 intentos de apertura por minuto. El [servicio Rust](../../backend/src/main.rs#L128) tiene 32 permisos de procesamiento simultáneo. Son límites distintos y ninguno equivale por sí solo al número de usuarios.

Reservé el 30 % para picos y otras rutas. Quedan 2.520 solicitudes/min y 179 conexiones para planificar. El [temporizador web](../../src/app/app.ts#L959) y la [sincronización](../../src/app/pos-sync.ts#L478) implican 10 solicitudes por minuto por caja visible sin cambios. Para una venta se presupone un POST y tres lecturas por caja notificada con perfil de propietario, incluida la emisora. Si hay k cajas por grupo independiente y v ventas por caja al minuto, el tráfico de cada grupo es **k × [10 + v × (1 + 3k)]** por minuto. Se cuentan solo grupos completos que caben en ambos presupuestos.

| Cajas que reciben cada venta | Ventas por minuto por caja | Grupos completos | Cajas en total |
|---:|---:|---:|---:|
| 1 | 1 | 179 | 179 |
| 4 | 1 | 27 | 108 |
| 8 | 1 | 9 | 72 |
| 16 | 1 | 2 | 32 |
| 27 | 1 | 1 | 27 |
| 4 | 2 | 17 | 68 |

Para una única sucursal con 30 ventas por minuto en total, el presupuesto da hasta 24 cajas. Con 60 ventas por minuto da hasta 12. Son cálculos de cuota con ritmo estable. Al crecer el historial, las respuestas completas, las descargas simultáneas y la capacidad de salida pueden limitar antes. Una cuenta que ve varias sucursales puede recibir cambios de todas y consultar varias por ciclo. En tal caso los grupos dejan de ser independientes. El perfil de cajero puede omitir personal. Las resincronizaciones de la caja emisora, las reconexiones y otros flujos también modifican el cálculo.

**Primera mejora recomendada.** Medir cuántas lecturas genera cada venta real. Reducir las recargas completas y la consulta de personal cuando no cambia. Registrar por contenedor la CPU, memoria, tiempo de consultas de SQLite, bytes y respuestas 429/503. Antes de elevar cuotas, repetir en una ventana sin despliegues con usuarios distintos, varias sucursales, historiales representativos y carga sostenida.

## Reproducción y evidencia

Desde la raíz del proyecto, usar [performance.ts](../../deploy/staging/performance.ts) con Bun y la credencial privada documentada en [staging](../../deploy/staging/README.md). Las órdenes siguientes abren y cierran sesiones de prueba y generan auditoría. Ejecutarlas por separado y dejar un minuto libre entre pruebas para no compartir la ventana de cuota.

```sh
bun deploy/staging/performance.ts baseline
bun deploy/staging/performance.ts events
bun deploy/staging/performance.ts load
```

Los modos de escritura se usaron solo para la carga inicial autorizada y su recuperación. Están protegidos por comprobaciones del estado del negocio. Los JSON conservan tiempos, tamaños, códigos y conteos. No guardan cuerpos, contraseñas ni cookies. En el resumen de cada ráfaga, rps corresponde solo al corto intervalo de envío y respuesta, sin la pausa posterior.

[Referencia inicial](2026-12-26T09-02-18-581Z.json) · [Carga con sucursal vacía](2026-12-26T09-02-34-587Z.json) · [Ventas e interrupción](2026-12-26T09-05-25-138Z.json) · [Recuperación y corte](2026-12-26T09-07-23-570Z.json) · [Avisos](2026-12-26T09-07-45-158Z.json) · [Carga con historial](2026-12-26T09-08-07-084Z.json)
