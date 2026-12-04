import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { ZodError } from "zod";
import { db } from "./db/index.js";
import { ApiError, errorBody, errorCatalog } from "./lib/errors.js";
import { activityRoutes } from "./routes/activity.js";
import { admin } from "./routes/admin.js";
import { analytics } from "./routes/analytics.js";
import { auth } from "./routes/auth.js";
import { publicRoutes } from "./routes/public.js";
import { telegramRoutes } from "./routes/telegram.js";
import { trakteerRoutes } from "./routes/trakteer.js";
import { workerAlive } from "./worker.js";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function page(name: string) {
  return readFile(path.join(projectRoot, "public", name), "utf8");
}

export const app = new Hono();

app.onError((err, c) => {
  if (err instanceof ApiError) {
    return c.json(errorBody(err), errorCatalog[err.code].http as never);
  }
  if (err instanceof ZodError) {
    return c.json(
      {
        ok: false,
        code: "BODY_REQUIRED",
        message: "Data tidak valid.",
        retryable: false,
        retry_after_sec: null,
        field: err.issues[0]?.path.join(".") || null,
      },
      400,
    );
  }
  console.error(err);
  return c.json(
    {
      ok: false,
      code: "UNAVAILABLE",
      message: "Layanan sedang sibuk. Coba lagi.",
      retryable: true,
      retry_after_sec: null,
      field: null,
    },
    503,
  );
});

app.get("/", async (c) => c.html(await page("landing.html")));
app.get("/dashboard", async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  return c.html(await page("index.html"));
});
app.get("/tg", async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  return c.html(await page("index.html"));
});
app.get("/b/:slug", async (c) => c.html(await page("index.html")));
app.get("/linked", async (c) => c.html(await page("linked.html")));
app.get("/profil", async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  return c.html(await page("analytics.html"));
});
app.get("/tools", (c) => c.redirect("/profil", 302));
app.get("/analytics", (c) => c.redirect("/profil", 302));
app.get("/analytics.html", (c) => c.redirect("/profil", 302));
app.get("/admin", async (c) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  return c.html(await page("admin.html"));
});
app.get("/privacy", async (c) => c.html(await page("privacy.html")));
app.get("/terms", async (c) => c.html(await page("terms.html")));
app.use("/app.css", serveStatic({ root: "./public" }));
app.use("/app.js", serveStatic({ root: "./public" }));
app.use("/admin.js", serveStatic({ root: "./public" }));
app.use("/*", serveStatic({ root: "./public" }));

app.get("/v1/health", async (c) => {
  await db.execute("select 1");
  return c.json({ ok: true, db: true, worker: workerAlive });
});

app.route("/v1", activityRoutes);
app.route("/", activityRoutes);
app.route("/v1/analytics", analytics);
app.route("/v1", auth);
app.route("/v1", publicRoutes);
app.route("/v1", telegramRoutes);
app.route("/v1", trakteerRoutes);
app.route("/v1/admin", admin);
