import { fileURLToPath } from "node:url";
import { createPool, migrate } from "./db.js";
import { createServer } from "./server.js";

const WEB_DIST = fileURLToPath(new URL("../web/dist", import.meta.url));

const db = createPool();
const applied = await migrate(db);
const app = createServer(db, process.env, WEB_DIST);
if (applied.length) app.log.info({ applied }, "migrations applied");

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 8790);
await app.listen({ host, port });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void app
      .close()
      .then(() => db.end())
      .then(() => process.exit(0));
  });
}
