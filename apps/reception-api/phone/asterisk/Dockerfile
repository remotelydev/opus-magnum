# Asterisk for the clinic: TG200 (GSM) in, ElevenLabs bot and the reception desk phone out.
# Config is rendered from conf/*.conf at start (entrypoint.sh) with the values from phone/.env.
# Prompts: sounds/*.ulaw, recorded in the bot's voice (pnpm --filter reception-api phone:prompts).
FROM alpine:3.22
RUN apk add --no-cache asterisk asterisk-curl tini tzdata
COPY conf/ /etc/asterisk-templates/
COPY sounds/ /var/lib/asterisk/sounds/custom/
COPY entrypoint.sh recording-done.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/recording-done.sh
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/entrypoint.sh"]
