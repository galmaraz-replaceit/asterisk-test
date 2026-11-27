#!/bin/sh
set -eu
: "${AMI_SECRET:?Ejecutar npm run setup para generar AMI_SECRET}"
case "$AMI_SECRET" in *[!a-zA-Z0-9]*|'') echo 'AMI_SECRET debe ser alfanumérica.' >&2; exit 1;; esac
export AMI_USER="${AMI_USER:-lab}"
export AMI_PERMIT_NET="${AMI_PERMIT_NET:-172.28.60.0/255.255.255.0}"
export PUBLIC_SIP_HOST="${PUBLIC_SIP_HOST:-192.0.2.10}"
export PUBLIC_SIP_PORT="${PUBLIC_SIP_PORT:-5060}"
export PRIVATE_SIP_HOST="${PRIVATE_SIP_HOST:-192.0.2.20}"
export PRIVATE_SIP_PORT="${PRIVATE_SIP_PORT:-5060}"
export LOCAL_NET="${LOCAL_NET:-172.28.60.0/24}"
export EXTERNAL_SIGNALING_ADDRESS="${EXTERNAL_SIGNALING_ADDRESS:-}"
export EXTERNAL_MEDIA_ADDRESS="${EXTERNAL_MEDIA_ADDRESS:-}"
# Sustituir solamente variables de entorno; conservar ${...} del dialplan.
variables='$AMI_USER $AMI_SECRET $AMI_PERMIT_NET $PUBLIC_SIP_HOST $PUBLIC_SIP_PORT $PRIVATE_SIP_HOST $PRIVATE_SIP_PORT $LOCAL_NET $EXTERNAL_SIGNALING_ADDRESS $EXTERNAL_MEDIA_ADDRESS'
for template in /opt/lab/templates/*.conf; do
  envsubst "$variables" < "$template" > "/etc/asterisk/$(basename "$template")"
done
# Los parámetros NAT vacíos se omiten.
sed -i '/^external_.*=$/d' /etc/asterisk/pjsip.conf
mkdir -p /var/log/asterisk /var/run/asterisk
touch /var/log/asterisk/full
chmod 755 /var/log/asterisk
chmod 644 /var/log/asterisk/full
exec /usr/sbin/asterisk -f -vvv
