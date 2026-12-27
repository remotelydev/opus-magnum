import { loadConfig } from "./config.js";
import { loadLocalEnv } from "./env.js";
import { createServer } from "./server.js";

loadLocalEnv();

const { server } = loadConfig();
const app = await createServer();
await app.listen({ host: process.env.HOST ?? server.host, port: Number(process.env.PORT ?? server.port) });
