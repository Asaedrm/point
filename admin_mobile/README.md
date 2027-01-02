# Cobrario Admin móvil

App Flutter para Android e iOS, independiente de Caja. Usa la [cuenta privada de Admin](../ACCESO.md#primer-ingreso-del-titular) y su autenticador. Configura o recupera el segundo factor en Admin web. En el móvil, introduce la plataforma, el usuario y la contraseña y pulsa «Continuar». Tras validar esos datos, la segunda pantalla pide el código del autenticador. Dispones de dos minutos para completar la verificación. La sesión de una hora se mantiene en memoria. Al cerrar sesión o reiniciar la app tendrás que identificarte de nuevo para consultar información.

[Ver la bandeja con datos de ejemplo](actividad-ejemplo.png)

## Qué llega al teléfono

| Actividad | Bandeja | Push |
| --- | --- | --- |
| Caso nuevo que bloquea una operación en App o Wallet | Sí | Opcional, máximo un aviso por cada 30 minutos entre ambos canales |
| Otros casos nuevos | Sí | No |
| Aportes voluntarios de inventario al catálogo global | Sí | No |
| Periodos comerciales confirmados Pro y Plus, aumentos del reembolso y activaciones de prueba | Sí, por separado | No |
| Alta de negocio o de cuenta Wallet | Sí, por separado | No |
| Clic en el enlace de instalación del sitio con medición aceptada | Sí | No |

**Bandeja** agrupa 30 días por tipo y fecha UTC desde que se instala la migración. Desliza hacia abajo para actualizar o espera un minuto con la app abierta. «Marcar como leído» se aplica al filtro actual. Toca una fila para ver el detalle. Los clics no confirman descargas de las tiendas. Los cambios de stock privados y mínimos por sucursal siguen en Caja.

**Soporte** abre los casos pendientes con los bloqueos primero. Las notas internas se distinguen de las respuestas. Al responder, el mensaje es público para el solicitante y el caso pasa a «En espera». La moderación del catálogo se hace en Admin web con su propia sesión.

**Avisos** permite activar un solo teléfono durante 30 días. Al activarlo se reemplaza el destino anterior. La inscripción sigue vigente al cerrar sesión y nunca permite acceder a la cuenta. Para retirarla, selecciona «Desactivar avisos de la cuenta» desde cualquier teléfono con una sesión de Admin. Desactívala antes de ceder el equipo. Renueva desde «Usar este teléfono por 30 días» si cambias de equipo o se restablece la instalación. La revocación de acceso, el cambio de contraseña y la desactivación de la cuenta retiran el destino.

El aviso muestra texto fijo y abre Soporte tras autenticarse. No contiene nombres, identificadores de caso ni mensajes del cliente. El emisor comprueba que siga habiendo un bloqueo abierto reciente antes de enviar, comparte el transporte de Caja y usa su propia cola sin consumir la cuota de ningún negocio. Puede reintentar hasta cuatro veces en total. Un aviso aceptado podría llegar tras la baja durante sus cinco minutos de vigencia.

## Preparar el entorno

1. Compila y despliega juntos el backend de Rust y el puente de Bun. La migración es automática. Se requiere la configuración de Admin existente con `POINT_SUPER_ADMIN` y `POINT_TOTP_KEY`. La app usa por defecto `https://api.cobrario.com` y el origen `https://admin.cobrario.com`. Para otro entorno autorizado usa `--dart-define=ADMIN_API=https://...` y `--dart-define=ADMIN_ORIGIN=https://...` sin ruta ni barra final. El puente debe reconocer el origen y emitir cookies seguras.
2. Para push, registra las apps Android e iOS con el identificador `com.cobrario.admin` en el proyecto del [emisor FCM](../NOTIFICACIONES.md). Configura en el servidor `POINT_FCM_ADMIN_ANDROID` y/o `POINT_FCM_ADMIN_IOS` como cadenas JSON con los campos públicos `appId`, `apiKey`, `projectId` y `messagingSenderId`. Usa los identificadores de Admin. Conserva los de Caja en sus variables originales. El perfil de staging lee estas cadenas de `providers.json`. Mantén la cuenta de servicio únicamente en el servidor.
3. Para Android, exporta la misma variable pública `POINT_FCM_ADMIN_ANDROID` al compilar para inicializar Firebase incluso con el proceso cerrado. Para iOS, habilita Push Notifications para el identificador en Apple, configura APNs en Firebase y firma con el perfil de tu equipo. El proyecto incluye el entitlement y el modo de notificaciones remotas. Flutter obtiene la configuración pública al activar avisos o entrar con un destino vigente.
4. Comprueba en un equipo físico el permiso denegado y concedido, la llegada con la app abierta, en segundo plano y cerrada, el acceso tras vencimiento de sesión, el intervalo entre alertas y la baja. Sin Firebase, puedes usar la bandeja y Soporte.

## Validación local

Desde la raíz del repositorio con Flutter, Rust y Bun disponibles.

```sh
cargo test --locked --manifest-path backend/Cargo.toml admin_alerts
bun --no-env-file test tests/admin-alerts.test.ts tests/fcm.test.ts
cd admin_mobile
flutter pub get
flutter analyze
flutter test
flutter build apk --debug --target-platform android-arm64
flutter build ios --simulator --debug
```

Los endpoints `GET platform/alerts`, `POST platform/alerts-read` y `POST platform/alerts-device` viven bajo `/api/pos/`. Exigen la sesión vinculada del portal Admin con segundo factor. La copia de seguridad elimina el destino y la entrega pendiente.
