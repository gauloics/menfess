import { appendFile } from "node:fs/promises";

const events: Record<string, unknown>[] = [];

export function rememberXLinkDebug(entry: Record<string, unknown>) {
  const row = { ...entry, sessionId: "f4d107", timestamp: Date.now() };
  events.push(row);
  if (events.length > 40) events.shift();
  // #region agent log
  fetch("http://127.0.0.1:7512/ingest/5bff4346-856b-4744-96cc-42698c6b0aef",{method:"POST",headers:{"Content-Type":"application/json","X-Debug-Session-Id":"f4d107"},body:JSON.stringify(row)}).catch(()=>{});
  appendFile("c:\\Users\\Hype G12\\Documents\\project\\cursor\\menfess\\.cursor\\debug-f4d107.log", `${JSON.stringify(row)}\n`).catch(()=>{});
  // #endregion
}

export function recentXLinkDebug() {
  return events;
}
