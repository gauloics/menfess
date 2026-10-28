import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, linkCodes, senders } from "../db/schema.js";
import { ApiError } from "./errors.js";

export async function ensureAccount(sender: typeof senders.$inferSelect) {
  if (sender.accountId) {
    const [acc] = await db.select().from(accounts).where(eq(accounts.id, sender.accountId)).limit(1);
    if (acc) return { sender, account: acc };
  }
  const id = crypto.randomUUID();
  await db.insert(accounts).values({ id });
  const [updated] = await db.update(senders).set({ accountId: id }).where(eq(senders.id, sender.id)).returning();
  const [acc] = await db.select().from(accounts).where(eq(accounts.id, id)).limit(1);
  return { sender: updated ?? sender, account: acc! };
}

export async function accountSenderIds(accountId: string) {
  const rows = await db.select({ id: senders.id }).from(senders).where(eq(senders.accountId, accountId));
  return rows.map((r) => r.id);
}

export async function accountHasX(accountId: string) {
  const rows = await db.select({ channel: senders.channel }).from(senders).where(eq(senders.accountId, accountId));
  return rows.some((r) => r.channel === "x");
}

export async function assertTelegramHasX(channel: "x" | "telegram", accountId: string) {
  if (channel !== "telegram") return;
  if (!(await accountHasX(accountId))) throw new ApiError("LINK_X_REQUIRED");
}

export async function issueLinkCode(accountId: string) {
  await db.delete(linkCodes).where(eq(linkCodes.accountId, accountId));
  for (let i = 0; i < 8; i++) {
    const code = String(randomInt(100000, 1000000));
    try {
      await db.insert(linkCodes).values({
        code,
        accountId,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      });
      return code;
    } catch {
      /* collision */
    }
  }
  throw new ApiError("UNAVAILABLE");
}

export async function claimLinkCode(currentSenderId: string, code: string) {
  const [row] = await db.select().from(linkCodes).where(eq(linkCodes.code, code.trim())).limit(1);
  if (!row || row.expiresAt <= new Date()) throw new ApiError("LINK_INVALID");
  const [me] = await db.select().from(senders).where(eq(senders.id, currentSenderId)).limit(1);
  if (!me) throw new ApiError("AUTH_INVALID");
  const { sender, account } = await ensureAccount(me);
  if (sender.accountId === row.accountId) throw new ApiError("LINK_SAME");

  const sourceId = row.accountId;
  const targetId = account.id;
  if (sender.channel === "telegram") {
    const sourceIdentities = await db.select({ channel: senders.channel }).from(senders).where(eq(senders.accountId, sourceId));
    if (!sourceIdentities.some((s) => s.channel === "x")) throw new ApiError("LINK_NOT_X");
  }
  const [source] = await db.select().from(accounts).where(eq(accounts.id, sourceId)).limit(1);
  await db
    .update(accounts)
    .set({ credits: account.credits + (source?.credits ?? 0) })
    .where(eq(accounts.id, targetId));
  await db.update(senders).set({ accountId: targetId }).where(eq(senders.accountId, sourceId));
  await db.delete(linkCodes).where(eq(linkCodes.accountId, sourceId));
  await db.delete(accounts).where(eq(accounts.id, sourceId));
  await db.delete(linkCodes).where(eq(linkCodes.code, row.code));
  return ensureAccount(sender);
}
