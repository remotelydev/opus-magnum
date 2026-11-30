# Caddy with the Cloudflare DNS module: the certificate for the clinic-only name is confirmed through DNS,
# so nothing on the router has to be opened to the internet.
FROM caddy:2.10.2-builder AS build
RUN xcaddy build --with github.com/caddy-dns/cloudflare

FROM caddy:2.10.2
COPY --from=build /usr/bin/caddy /usr/bin/caddy
