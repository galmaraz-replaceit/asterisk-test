# SIP Lab · Uruguay

Laboratorio local para verificar marcado por gateway SIP con **Asterisk 18.26.4**, PJSIP y un panel en español. Permite seleccionar Caller ID y destino, revisar el número exacto enviado, seguir eventos AMI, consultar logs de Asterisk y SIP, cortar llamadas, conservar historial SQLite y exportar diagnósticos.

## Arranque

Requiere Docker con Compose y Node.js 24 o superior para generar la configuración local y ejecutar pruebas fuera de Docker. No necesita instalar paquetes npm.

```sh
npm run setup
# Editar únicamente .env local con las direcciones reales de la central.
docker compose up --build -d
```

Abrir [http://localhost:3000](http://localhost:3000). Compose inicia el panel en **Modo real**; la tarjeta AMI debe mostrar **Conectado**. No se realizan llamadas ni consultas OPTIONS automáticamente.

Para explorar el flujo sin tráfico SIP:

```sh
npm run demo
```

Detener la demo antes de iniciar Docker si usan el mismo puerto HTTP. `npm start` y `npm run dev` usan `LAB_MODE` del `.env`; inicialmente es `demo`. Compose fuerza `live`.

## Configuración privada

Los valores versionados son ejemplos. `192.0.2.10` y `192.0.2.20` son direcciones de documentación; reemplazarlas en `.env` por los hosts reales. Los puertos de los ejemplos tampoco describen una central particular.

```dotenv
PUBLIC_SIP_HOST=192.0.2.10
PUBLIC_SIP_PORT=5060
PRIVATE_SIP_HOST=192.0.2.20
PRIVATE_SIP_PORT=5060
```

`npm run setup` genera dos archivos excluidos de Git y del contexto de build:

- `.env`: configuración operativa local y secreto AMI aleatorio.
- `.env.integration`: un secreto aleatorio independiente para las pruebas aisladas.

Los archivos existentes se conservan. No hay contraseñas de integración fijas en Compose. Las contraseñas y direcciones reales se inyectan al iniciar los contenedores y no se incorporan al código de las imágenes.

La configuración supone SIP UDP con autorización por IP, sin contraseña SIP ni REGISTER. Confirmar con quien administra la central: gateway correcto, transporte, IP de salida autorizada, Caller ID y formato de destino. Los perfiles público y privado son alternativas independientes, no implican un proxy entre ambos.

El panel solo se publica en loopback. AMI usa 5038 dentro de Docker y no se publica en el host. SIP UDP 5060 y RTP UDP 10000–10039 se publican para recibir respuestas de la central.

## Marcado y audio

1. Seleccionar la troncal pública o privada configurada para esta instalación.
2. Usar **Probar conexión**: activa la captura SIP y solicita OPTIONS. Revisar las respuestas en la consola. La aceptación de la acción AMI no demuestra conectividad; con `qualify_frequency=0`, el contacto puede seguir `NonQual` después de la consulta manual. Algunos equipos ignoran OPTIONS y aceptan INVITE.
3. Ingresar un Caller ID autorizado y un destino acordado para pruebas. Los ejemplos del panel y tests son ilustrativos; no se usan automáticamente.
4. Revisar **Número que se enviará** e iniciar la llamada real. Una aceptación de Originate se distingue de la respuesta del destino.
5. Si el destino atiende, Asterisk reproduce un tono intermitente de 440 Hz y cuelga después del tiempo configurado. El navegador supervisa; no transporta audio de micrófono.

Se permite una llamada a la vez, espera de respuesta entre 10 y 60 segundos y tono entre 3 y 30 segundos. **Finalizar llamada** solicita Hangup y espera el evento de cierre. Si se pierde AMI, el estado queda por verificar y se reconcilia con los canales de Asterisk al reconectar.

### Formatos de destino

| Selección | Ejemplo ilustrativo |
|---|---|
| Nacional | `099123456` |
| E.164 | `+59899123456` |
| Internacional | `59899123456` |
| Sin prefijo | `99123456` |
| Literal | valor ingresado sin separadores visuales |

Se reconocen formatos comunes de fijos de 8 dígitos comenzados en 2 o 4 y móviles con número significativo de 8 dígitos comenzado en 9. Es validación sintáctica: no comprueba asignación, titularidad ni disponibilidad. No incluye números cortos/especiales. Literal admite 6–15 dígitos y `+` opcional para prefijos de la central. El Caller ID conserva el formato ingresado quitando espacios, paréntesis y guiones.

### Equivalencia chan_sip / PJSIP

| Referencia chan_sip | Configuración del laboratorio |
|---|---|
| `type=peer` | endpoint + AOR estático + identify |
| `host`, `port` | `contact=sip:host:port` en el AOR |
| `insecure=port,invite` | identificación por IP, sin restringir puerto ni configurar auth para INVITE |
| `dtmfmode=rfc2833` | `dtmf_mode=rfc4733` |
| `allow=ulaw` | `disallow=all` y `allow=ulaw` |
| `language=es` | `language=es` |

`rtp_symmetric`, `force_rport`, `rewrite_contact` y `direct_media=no` son elecciones adicionales del laboratorio para NAT y audio. Las llamadas entrantes se rechazan en `reject-inbound`.

## NAT y red

Configurar `EXTERNAL_SIGNALING_ADDRESS` y `EXTERNAL_MEDIA_ADDRESS` en el `.env` local con la dirección pública de **este Asterisk** cuando esté detrás de NAT; no son las del gateway. Verificar el reenvío UDP 5060 y RTP 10000–10039 desde el router/firewall al host Docker.

`LOCAL_NET` declara la red que Asterisk considera local; para varias subredes, agregar líneas `local_net=` en la plantilla. La red Docker principal es `172.28.60.0/24`. Si coincide con una red existente, ajustar el subnet/IP de `compose.yaml`, `LOCAL_NET` y `AMI_PERMIT_NET`. Verificar la ruta del contenedor a la central privada/VPN: que funcione desde el host no garantiza que funcione desde Docker Desktop.

```sh
docker compose up --build --force-recreate -d
```

Los cambios de transporte requieren reiniciar Asterisk. Si hay 200 OK pero no audio, revisar las direcciones `c=` y puertos `m=audio` del SDP y el encaminamiento RTP. El puerto SIP remoto y el puerto local de Asterisk son independientes.

## Asterisk 18.26.4

La imagen compila exactamente esa versión desde las fuentes oficiales, utiliza el PJPROJECT incluido y verifica el tarball con SHA-256:

```text
a17f511bfa092c8fa9eccd3a5ecf5f728ccdcf2b1a04d2c06e7177d96c3c9ee1
```

El hash anterior identifica un artefacto público; no es una credencial. La primera construcción puede demorar. La imagen final contiene el ejecutable, los módulos, las bibliotecas y las configuraciones base del mismo release; no utiliza el paquete Asterisk de Ubuntu.

```sh
docker compose exec asterisk asterisk -V
docker compose exec asterisk asterisk -rx 'pjsip show endpoints'
docker compose exec asterisk asterisk -rx 'pjsip show contacts'
docker compose exec asterisk asterisk -rx 'core show channels concise'
docker compose logs -f app asterisk
docker compose down
```

`down` conserva los volúmenes. El historial se guarda en `lab-data`; los logs, en `asterisk-logs`. En demo, SQLite se guarda en `data/` local. El panel y exportación muestran las últimas 200 llamadas y hasta 500 eventos. La base conserva aproximadamente 5000 eventos; el archivo completo de Asterisk se conserva aparte y puede rotarse con `logger rotate`. Pausar o limpiar la vista no borra registros.

La consola mezcla eventos AMI y logs generales/SIP. Los logs de Asterisk son globales al laboratorio; el detalle de una llamada muestra sus eventos AMI correlacionados. La API solo admite diagnósticos CLI predefinidos.

## Archivos que no deben publicarse

`.gitignore` y `.dockerignore` excluyen archivos locales `.env*`, bases SQLite, logs, claves privadas y capturas de tráfico. Solo las plantillas `.env.example` y `.env.integration.example`, sin credenciales, se pueden versionar. Las bases de datos, logs y exportaciones pueden contener números telefónicos y mensajes SIP. Los datos operativos persistentes quedan fuera del código del repositorio.

## Pruebas

```sh
npm run setup
npm run check
npm test
docker compose -p uy-lab-integration -f compose.integration.yaml up --build --abort-on-container-exit --exit-code-from probe
docker compose -p uy-lab-integration -f compose.integration.yaml down
```

Las pruebas unitarias cubren normalización, entradas inválidas, transporte AMI, eventos en distinto orden, pérdida/reconciliación de conexión y persistencia. La integración usa una red `internal: true` (`172.28.61.0/24`) sin puertos publicados ni acceso al gateway real. Verifica la versión 18.26.4, HTTP/AMI/CLI, OPTIONS, INVITE/180/200/ACK, audio RTP, BYE, ocupado, timeout, corte desde el panel, logs, exportación y rechazo de solicitudes de otro origen. No demuestra aceptación de Caller ID, marcado o audio por una central externa.

## Estructura

```text
public/                      Panel sin dependencias de frontend
server/                      HTTP, SSE, AMI, llamadas, logs y SQLite
asterisk/templates/          Configuración parametrizada de Asterisk
scripts/                     Configuración local y comprobación de sintaxis
test/                        Pruebas unitarias e integración SIP aislada
compose.yaml                 Entorno de uso con la central
compose.integration.yaml     Entorno aislado de pruebas
```

Referencias oficiales: [release 18.26.4](https://www.asterisk.org/asterisk-news/asterisk-security-releases-18-26-4-and-certified-18-9-cert17/), [fuentes y checksums](https://downloads.asterisk.org/pub/telephony/asterisk/releases/), [configuración PJSIP](https://docs.asterisk.org/Configuration/Channel-Drivers/SIP/Configuring-res_pjsip/), [AMI](https://docs.asterisk.org/Configuration/Interfaces/Asterisk-Manager-Interface-AMI/AMI-v2-Specification/).
