# Postgres whose now() runs ahead by CLOCK_OFFSET_DAYS, for the future-clock test run.
FROM postgres:16
RUN apt-get update && apt-get install -y --no-install-recommends faketime
ENTRYPOINT ["sh", "-c", "exec faketime -f \"+${CLOCK_OFFSET_DAYS}d\" docker-entrypoint.sh postgres"]
