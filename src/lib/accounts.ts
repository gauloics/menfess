import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { accounts, linkCodes, senders } from "../db/schema.js";
import { assertLinkOpen } from "./detach.js";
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

export async function accountAlreadyLinked(accountId: string) {
  const rows = await db.select({ channel: senders.channel }).from(senders).where(eq(senders.accountId, accountId));
  return rows.some((s) => s.channel === "x") && rows.some((s) => s.channel === "telegram");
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

export async function mergeAccountInto(sourceAccountId: string, targetAccountId: string) {
  if (sourceAccountId === targetAccountId) return;
  const [source] = await db.select().from(accounts).where(eq(accounts.id, sourceAccountId)).limit(1);
  const [target] = await db.select().from(accounts).where(eq(accounts.id, targetAccountId)).limit(1);
  if (!source || !target) throw new ApiError("UNAVAILABLE");
  await db
    .update(accounts)
    .set({
      credits: target.credits + source.credits,
      points: (target.points ?? 0) + (source.points ?? 0),
      profileTelegramChatId: target.profileTelegramChatId ?? source.profileTelegramChatId,
    })
    .where(eq(accounts.id, targetAccountId));
  await db.update(senders).set({ accountId: targetAccountId }).where(eq(senders.accountId, sourceAccountId));
  await db.delete(linkCodes).where(eq(linkCodes.accountId, sourceAccountId));
  await db.delete(accounts).where(eq(accounts.id, sourceAccountId));
}

export async function linkXSenderToTelegram(telegramSenderId: string, xSenderId: string) {
  const [telegram] = await db.select().from(senders).where(eq(senders.id, telegramSenderId)).limit(1);
  const [xSender] = await db.select().from(senders).where(eq(senders.id, xSenderId)).limit(1);
  if (!telegram || telegram.channel !== "telegram" || !xSender || xSender.channel !== "x") {
    throw new ApiError("AUTH_X_DENIED");
  }
  const tgAcc = await ensureAccount(telegram);
  const xAcc = await ensureAccount(xSender);
  await assertLinkOpen(tgAcc.account.id);
  await assertLinkOpen(xAcc.account.id);
  await mergeAccountInto(xAcc.account.id, tgAcc.account.id);
  return ensureAccount(tgAcc.sender);
}

export async function claimLinkCode(currentSenderId: string, code: string) {
  const [row] = await db.select().from(linkCodes).where(eq(linkCodes.code, code.trim())).limit(1);
  if (!row || row.expiresAt <= new Date()) throw new ApiError("LINK_INVALID");
  const [me] = await db.select().from(senders).where(eq(senders.id, currentSenderId)).limit(1);
  if (!me) throw new ApiError("AUTH_INVALID");
  const { sender, account } = await ensureAccount(me);
  if (sender.accountId === row.accountId) throw new ApiError("LINK_SAME");
  await assertLinkOpen(account.id);
  await assertLinkOpen(row.accountId);
  if (await accountAlreadyLinked(account.id)) throw new ApiError("LINK_SAME");

  if (sender.channel === "telegram") {
    const sourceIdentities = await db.select({ channel: senders.channel }).from(senders).where(eq(senders.accountId, row.accountId));
    if (!sourceIdentities.some((s) => s.channel === "x")) throw new ApiError("LINK_NOT_X");
  }
  await mergeAccountInto(row.accountId, account.id);
  await db.delete(linkCodes).where(eq(linkCodes.code, row.code));
  return ensureAccount(sender);
}
