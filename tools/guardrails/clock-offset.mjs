// Runs the test suite as if it were CLOCK_OFFSET_DAYS later (the database is moved by the same amount with
// libfaketime, see future-db/). A test that only passes before some date fails here instead of on that date.
const days = Number(process.env.CLOCK_OFFSET_DAYS ?? 0);
if (days) {
  const RealDate = Date;
  const realNow = RealDate.now.bind(RealDate);
  RealDate.now = () => realNow() + days * 86_400_000;
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [target.now()], newTarget),
    apply: (target) => new target(target.now()).toString(),
  });
}
