import { serve } from "@hono/node-server";
import { app } from "./app.js";
import { applyMigrations } from "./db/migrate.js";
import { env } from "./env.js";
import { installGlobalBot } from "./lib/global-bot.js";
import { ensureBotActivitySubscriptions } from "./lib/x-activity.js";
import { hasObserverSession } from "./lib/x-visibility.js";
import { ensureBotChatKeys } from "./lib/x-chat.js";
import { startWorker } from "./worker.js";

await applyMigrations();
await installGlobalBot();
startWorker();

// 1. Auto-register / import X Chat E2EE keys for the bot.
//    Must complete before activity subscriptions so the bot can decrypt
//    inbound messages immediately after subscribing.
ensureBotChatKeys()
  .then((keysResult) => {
    if (keysResult.ok) {
      console.log(`[startup] Bot X Chat keys OK (source: ${keysResult.source}, version: ${keysResult.version})`);
    } else {
      console.warn("[startup] Bot X Chat keys not ready:", keysResult.error);
    }

    // 2. Auto-subscribe bot user to chat.received and dm.received webhook events
    //    so inbound X Chat and DM messages are delivered to /x/activity.
    return ensureBotActivitySubscriptions();
  })
  .then((r) => {
    if (r.ok) {
      console.log("[startup] Bot activity subscriptions OK — chat:", r.chatSubscriptionId, "dm:", r.dmSubscriptionId);
    } else {
      console.warn("[startup] Bot activity subscriptions pending:", r.message ?? JSON.stringify(r));
    }
  })
  .catch((err) => {
    console.warn("[startup] Bot startup chain failed (non-fatal):", err);
  });

serve({ fetch: app.fetch, port: env.port, hostname: "0.0.0.0" }, (info) => {
  console.log(`menfess api http://0.0.0.0:${info.port}`);
  console.log(`[startup] X observer visibility: ${hasObserverSession() ? "ready" : "inactive"}`);
});
