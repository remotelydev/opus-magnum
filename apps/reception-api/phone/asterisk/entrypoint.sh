#!/bin/sh
# Renders /etc/asterisk from the templates: @NAME@ is replaced with the environment variable NAME.
# Asterisk's own ${...} syntax in the dialplan is left alone.
set -eu
: "${PHONE_PUBLIC_IP:?}" "${PHONE_TG200_IP:?}" "${PHONE_ELEVENLABS_NUMBER:?}" "${PHONE_API_KEY:?}" "${PHONE_DESK_PASSWORD:?}"
export PHONE_SITE="${PHONE_SITE:-turek}"
export PHONE_ELEVENLABS_HOST="${PHONE_ELEVENLABS_HOST:-sip.rtc.elevenlabs.io}"
export PHONE_DESK_FIRST="${PHONE_DESK_FIRST:-off}"
export PHONE_DESK_RING="${PHONE_DESK_RING:-15}"
export PHONE_DESK_FALLBACK_RING="${PHONE_DESK_FALLBACK_RING:-25}"
export PHONE_BOT_TIMEOUT="${PHONE_BOT_TIMEOUT:-20}"
export PHONE_BOT_MIN_SECONDS="${PHONE_BOT_MIN_SECONDS:-4}"
export PHONE_LAN="${PHONE_LAN:-192.168.1.0/24}"
export PHONE_API="${PHONE_API:-http://127.0.0.1:8788}"

rm -rf /etc/asterisk && mkdir -p /etc/asterisk
for template in /etc/asterisk-templates/*.conf; do
  out="/etc/asterisk/$(basename "$template")"
  cp "$template" "$out"
  for name in $(grep -o '@[A-Z0-9_]*@' "$template" | sort -u | tr -d @); do
    value="$(printenv "$name" || true)"
    escaped="$(printf '%s' "$value" | sed 's/[\\&|]/\\&/g')"
    sed -i "s|@$name@|$escaped|g" "$out"
  done
done
# Digest login to ElevenLabs only when the trunk has one (otherwise the clinic's IP is allowed there).
if [ -n "${PHONE_ELEVENLABS_USER:-}" ]; then
  cat >> /etc/asterisk/pjsip.conf <<CONF

[elevenlabs]
type=auth
auth_type=userpass
username=${PHONE_ELEVENLABS_USER}
password=${PHONE_ELEVENLABS_PASSWORD:-}
CONF
  sed -i 's|^;outbound_auth=elevenlabs$|outbound_auth=elevenlabs|' /etc/asterisk/pjsip.conf
fi
chmod 640 /etc/asterisk/*.conf
chown -R asterisk:asterisk /etc/asterisk /var/lib/asterisk /var/spool/asterisk /var/log/asterisk /var/run/asterisk 2>/dev/null || true
mkdir -p /recordings/tmp /recordings/done /recordings/test && chown -R asterisk:asterisk /recordings
exec asterisk -f -U asterisk -G asterisk
