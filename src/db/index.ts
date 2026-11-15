import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "../env.js";
import * as schema from "./schema.js";

function resolveDatabaseUrl(): string {
  const url = env.databaseUrl;
  if (!url || url.startsWith("${{") || (!url.startsWith("postgres://") && !url.startsWith("postgresql://"))) {
    return "postgresql://menfess:menfess@localhost:5433/menfess";
  }
  return url;
}

function postgresSsl() {
  if (process.env.DATABASE_SSL === "false") return undefined;
  if (process.env.DATABASE_SSL === "true") return "require" as const;
  const url = resolveDatabaseUrl();
  if (/localhost|127\.0\.0\.1|\.railway\.internal/i.test(url)) return undefined;
  if (/sslmode=require/i.test(url)) return "require" as const;
  return undefined;
}

export const sql = postgres(resolveDatabaseUrl(), { max: 10, ssl: postgresSsl() });
export const db = drizzle(sql, { schema });
