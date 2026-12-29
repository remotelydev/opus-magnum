#!/bin/sh
# Renders /etc/asterisk from the templates: @NAME@ is replaced with the environment variable NAME.
# Asterisk's own ${...} syntax in the dialplan is left alone.
set -eu
: "${PHONE_PUBLIC_IP:?}" "${PHONE_TG200_IP:?}" "${PHONE_ELEVENLABS_NUMBER:?}" "${PHONE_API_KEY:?}" "${PHONE_DESK_PASSWORD:?}"
export PHONE_SITE="${PHONE_SITE:-turek}"
export PHONE_DESK_SITE="${PHONE_DESK_SITE:-$PHONE_SITE}"
export PHONE_ELEVENLABS_HOST="${PHONE_ELEVENLABS_HOST:-sip.rtc.elevenlabs.io}"
export PHONE_DESK_FIRST="${PHONE_DESK_FIRST:-off}"
export PHONE_DESK_SHARE="${PHONE_DESK_SHARE:-on}"
export PHONE_DESK_RING="${PHONE_DESK_RING:-15}"
export PHONE_DESK_FALLBACK_RING="${PHONE_DESK_FALLBACK_RING:-25}"
export PHONE_BOT_TIMEOUT="${PHONE_BOT_TIMEOUT:-20}"
export PHONE_BOT_MIN_SECONDS="${PHONE_BOT_MIN_SECONDS:-4}"
export PHONE_BOT="${PHONE_BOT:-on}"
export PHONE_BOT_OPEN="${PHONE_BOT_OPEN:-off}"
export PHONE_RECORD="${PHONE_RECORD:-on}"
export PHONE_AI_HOURS="${PHONE_AI_HOURS:-*}"
export TZ="${TZ:-Europe/Warsaw}"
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
# PHONE_LINES=690649589=turek=+48690649589,690512141=poddebice=+48690512141 (comma-separated): called number (as the TG200
# sends it) = site = number imported in ElevenLabs for that site's agent. Matched on the last 9 digits.
rm -f /tmp/lines.conf
for line in $(printf "%s" "${PHONE_LINES:-}" | tr "," " "); do
  called="$(printf '%s' "${line%%=*}" | tr -cd 0-9 | tail -c 9)"
  rest="${line#*=}"
  site="${rest%%=*}"
  bot="${rest#*=}"
  [ -n "$called" ] && [ -n "$site" ] && [ -n "$bot" ] && [ "$bot" != "$rest" ] || { echo "Bad PHONE_LINES entry: $line" >&2; exit 1; }
  printf 'LINE_SITE_%s=%s\nLINE_BOT_%s=%s\n' "$called" "$site" "$called" "$bot" >> /tmp/lines.conf
done
# PHONE_FORWARD=poddebice=794322874 (comma-separated): a site with no desk phone on this Asterisk rings that number through
# the TG200 instead, in its opening hours (and on a transfer from the bot). Outside them the bot answers.
for forward in $(printf "%s" "${PHONE_FORWARD:-}" | tr "," " "); do
  site="${forward%%=*}"
  number="$(printf '%s' "${forward#*=}" | tr -cd '+0-9')"
  [ -n "$site" ] && [ -n "$number" ] && [ "$site" != "$forward" ] || { echo "Bad PHONE_FORWARD entry: $forward" >&2; exit 1; }
  printf 'FWD_%s=%s\n' "$site" "$number" >> /tmp/lines.conf
done
if [ -s /tmp/lines.conf ]; then
  awk 'FNR==NR { add = add $0 "\n"; next } { print } /^\[globals\]$/ { printf "%s", add }' /tmp/lines.conf \
    /etc/asterisk/extensions.conf > /tmp/extensions.conf && mv /tmp/extensions.conf /etc/asterisk/extensions.conf
  rm -f /tmp/lines.conf
fi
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
mkdir -p /var/lib/asterisk-db && chown asterisk:asterisk /var/lib/asterisk-db
mkdir -p /recordings/tmp /recordings/done /recordings/test && chown -R asterisk:asterisk /recordings
exec asterisk -f -U asterisk -G asterisk
