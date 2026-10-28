import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "./index.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(dir, "migrations");

await sql`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    filename text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )
`;

const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
for (const filename of files) {
  const [applied] = await sql<{ filename: string }[]>`
    SELECT filename FROM schema_migrations WHERE filename = ${filename}
  `;
  if (applied) continue;
  const body = await readFile(path.join(migrationsDir, filename), "utf8");
  await sql.begin(async (tx) => {
    await tx.unsafe(body);
    await tx`INSERT INTO schema_migrations (filename) VALUES (${filename})`;
  });
  console.log(`applied ${filename}`);
}

await sql.end();
