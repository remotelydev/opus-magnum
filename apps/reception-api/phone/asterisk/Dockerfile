# Asterisk for the clinic: TG200 (GSM) in, ElevenLabs bot and the reception desk phone out.
# Config is rendered from conf/*.conf at start (entrypoint.sh) with the values from phone/.env.
# Prompts: sounds/*.ulaw, recorded in the bot's voice (pnpm --filter reception-api phone:prompts).
#
# Built from the official source, because distribution packages lag behind Asterisk's security releases.
# To update: new version and its checksum from https://downloads.asterisk.org/pub/telephony/asterisk/.
# The first build takes a few minutes; the running phone is not touched until it is done.
FROM debian:trixie-slim AS build
ARG ASTERISK_VERSION=22.12.0
ARG ASTERISK_SHA256=f8b2ba98aac6c4ff3376bc0a2868bea6ed577ca684efb7ec739ae6e8ce6e35e2
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential bzip2 ca-certificates curl libcurl4-openssl-dev libedit-dev libjansson-dev \
      libsqlite3-dev libssl-dev libxml2-dev patch pkg-config uuid-dev xz-utils
WORKDIR /src
RUN curl -fsSL --retry 5 -o asterisk.tar.gz \
      "https://downloads.asterisk.org/pub/telephony/asterisk/releases/asterisk-$ASTERISK_VERSION.tar.gz" \
 && echo "$ASTERISK_SHA256  asterisk.tar.gz" | sha256sum -c - \
 && tar xzf asterisk.tar.gz --strip-components=1
# The bundled pjproject is the one Asterisk is tested with (the distributions' own allows too few SIP modules).
RUN ./configure --with-pjproject-bundled --with-jansson --libdir=/usr/lib \
 && make menuselect.makeopts \
 && menuselect/menuselect --disable BUILD_NATIVE --disable-category MENUSELECT_CORE_SOUNDS \
      --disable-category MENUSELECT_MOH --enable res_curl --enable func_curl menuselect.makeopts \
 && make -j"$(nproc)"
# documentation/ stays: Asterisk does not start without it. /var/run is a symlink in Debian, so the directory goes.
RUN make install DESTDIR=/out && rm -rf /out/usr/include /out/usr/share/man /out/var/run

FROM debian:trixie-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates libcurl4t64 libedit2 libjansson4 libsqlite3-0 \
      libssl3t64 libuuid1 libxml2 tini tzdata \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -r -g 101 asterisk && useradd -r -u 100 -g asterisk -d /var/lib/asterisk -s /usr/sbin/nologin asterisk
COPY --from=build /out/ /
COPY conf/ /etc/asterisk-templates/
COPY sounds/ /var/lib/asterisk/sounds/custom/
COPY entrypoint.sh recording-done.sh /usr/local/bin/
RUN ldconfig && mkdir -p /var/run/asterisk && chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/recording-done.sh
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
