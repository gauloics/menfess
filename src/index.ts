import { serve } from "@hono/node-server";
import { app } from "./app.js";
import { applyMigrations } from "./db/migrate.js";
import { env } from "./env.js";
import { installGlobalBot } from "./lib/global-bot.js";
import { startWorker } from "./worker.js";

await applyMigrations();
await installGlobalBot();
startWorker();

serve({ fetch: app.fetch, port: env.port, hostname: "0.0.0.0" }, (info) => {
  console.log(`menfess api http://0.0.0.0:${info.port}`);
});
