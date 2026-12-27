import { loadConfig } from "./config.js";
import { safeFastify } from "./server-factory.js";

const config = loadConfig();

const app = safeFastify();

app.get("/health", async () => {
  return { ok: true, service: "flight-tracks-api" };
});

app.get("/meta", async () => {
  return {
    service: "flight-tracks-api",
    protocol: "TRK1",
    server: config.server,
    generator: config.generator,
    chaos: config.chaos,
  };
});

await app.listen({
  host: config.server.host,
  port: config.server.port,
});
