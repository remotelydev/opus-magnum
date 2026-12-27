// Preloaded into the test Postgres: the wall clock reads CLOCK_OFFSET_DAYS ahead, so now() does too.
//
// Only the wall clock. libfaketime, which this replaces, also reached into the server's timers: deadlocks were
// then never detected, and two tests booking the same chair at once hung until the job was stopped.
#define _GNU_SOURCE
#include <stdlib.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

static time_t offset(void) {
  const char *days = getenv("CLOCK_OFFSET_DAYS");
  return days ? (time_t)atol(days) * 86400 : 0;
}

int clock_gettime(clockid_t id, struct timespec *ts) {
  int result = syscall(SYS_clock_gettime, id, ts);
  if (result == 0 && (id == CLOCK_REALTIME || id == CLOCK_REALTIME_COARSE)) ts->tv_sec += offset();
  return result;
}

int gettimeofday(struct timeval *restrict tv, void *restrict tz) {
  struct timespec ts;
  (void)tz;
  if (clock_gettime(CLOCK_REALTIME, &ts) != 0) return -1;
  tv->tv_sec = ts.tv_sec;
  tv->tv_usec = ts.tv_nsec / 1000;
  return 0;
}

time_t time(time_t *out) {
  struct timespec ts;
  if (clock_gettime(CLOCK_REALTIME, &ts) != 0) return -1;
  if (out) *out = ts.tv_sec;
  return ts.tv_sec;
}
