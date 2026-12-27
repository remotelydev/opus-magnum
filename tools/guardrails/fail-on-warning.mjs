// A process warning (a listener leak, a deprecation) fails the test file that caused it: the server printed
// MaxListenersExceededWarning on deep links for weeks with every test green (9b9f7c4).
process.on("warning", (warning) => {
  if (warning.name === "ExperimentalWarning") return;
  process.exitCode = 1;
  process.stderr.write(`Process warnings fail the tests: ${warning.stack}\n`);
});
