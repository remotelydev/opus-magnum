# The tests' Postgres with its clock CLOCK_OFFSET_DAYS ahead, for the CI job that runs them in the future.
FROM postgres:16 AS build
RUN apt-get update -qq && apt-get install -y -qq gcc libc6-dev > /dev/null
COPY shift-clock.c /shift-clock.c
RUN gcc -shared -fPIC -O2 -Wall -Werror -o /shift-clock.so /shift-clock.c

FROM postgres:16
COPY --from=build /shift-clock.so /usr/local/lib/shift-clock.so
ENV LD_PRELOAD=/usr/local/lib/shift-clock.so
