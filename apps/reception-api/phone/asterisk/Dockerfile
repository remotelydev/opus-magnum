# Asterisk for the clinic: TG200 (GSM) in, ElevenLabs bot and the reception desk phone out.
# Config is rendered from conf/*.conf at start (entrypoint.sh) with the values from phone/.env.
FROM alpine:3.22
RUN apk add --no-cache asterisk asterisk-curl tini
COPY conf/ /etc/asterisk-templates/
COPY entrypoint.sh recording-done.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/recording-done.sh
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/entrypoint.sh"]
