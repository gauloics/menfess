import { and, eq, gt, inArray, lte } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  accountDetaches,
  accounts,
  instantDetachRequests,
  linkCodes,
  platformSettings,
  senders,
  submissions,
} from "../db/schema.js";
import { env } from "../env.js";
import { ApiError } from "./errors.js";
import { sendGlobalText } from "./global-bot.js";
import { editBotMessage, sendInstantDetachConfirmation } from "./telegram.js";

const GRACE_KEY = "unlink_grace_hours";

export async function unlinkGraceHours() {
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, GRACE_KEY)).limit(1);
  const n = Number(row?.value ?? 72);
  if (!Number.isFinite(n)) return 72;
  return Math.min(720, Math.max(1, Math.floor(n)));
}

export async function setUnlinkGraceHours(hours: number) {
  const value = String(Math.min(720, Math.max(1, Math.floor(hours))));
  await db
    .insert(platformSettings)
    .values({ key: GRACE_KEY, value })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value } });
  return Number(value);
}

export async function pendingDetach(accountId: string) {
  const [row] = await db.select().from(accountDetaches).where(eq(accountDetaches.accountId, accountId)).limit(1);
  return row ?? null;
}

export async function pendingInstantDetach(accountId: string) {
  const [row] = await db
    .select()
    .from(instantDetachRequests)
    .where(
      and(
        eq(instantDetachRequests.accountId, accountId),
        eq(instantDetachRequests.status, "pending"),
        gt(instantDetachRequests.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return row ?? null;
}

export async function assertLinkOpen(accountId: string) {
  if (await pendingDetach(accountId)) throw new ApiError("DETACH_HOLD");
  if (await pendingInstantDetach(accountId)) throw new ApiError("DETACH_HOLD");
}

export async function performDetach(accountId: string, dropChannel: "x" | "telegram") {
  const members = await db.select().from(senders).where(eq(senders.accountId, accountId));
  const leaving = members.filter((s) => s.channel === dropChannel);
  const staying = members.filter((s) => s.channel !== dropChannel);
  if (!leaving.length || !staying.length) return false;

  const keeper = staying[0]!;
  const leavingIds = leaving.map((s) => s.id);

  await db.transaction(async (tx) => {
    // 1. Reassign submissions of leaving senders to the keeper
    await tx.update(submissions).set({ senderId: keeper.id }).where(inArray(submissions.senderId, leavingIds));

    // 2. Move leaving senders to new empty account
    for (const sender of leaving) {
      const newAccountId = crypto.randomUUID();
      const leavingTgChatId =
        dropChannel === "telegram" && sender.platformSubject && /^\d+$/.test(sender.platformSubject)
          ? BigInt(sender.platformSubject)
          : null;
      await tx.insert(accounts).values({
        id: newAccountId,
        credits: 0,
        profileTelegramChatId: leavingTgChatId,
      });
      await tx.update(senders).set({ accountId: newAccountId }).where(eq(senders.id, sender.id));
    }

    // 3. If telegram was dropped, remove profileTelegramChatId from the surviving account
    if (dropChannel === "telegram") {
      await tx.update(accounts).set({ profileTelegramChatId: null }).where(eq(accounts.id, accountId));
    }

    // 4. Clean up any link codes & pending detaches
    await tx.delete(linkCodes).where(eq(linkCodes.accountId, accountId));
    await tx.delete(accountDetaches).where(eq(accountDetaches.accountId, accountId));
  });

  return true;
}

export async function scheduleDetach(senderId: string) {
  const [me] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!me?.accountId) throw new ApiError("DETACH_NONE");
  const members = await db.select().from(senders).where(eq(senders.accountId, me.accountId));
  const dropChannel = me.channel === "telegram" ? "x" : "telegram";
  if (!members.some((s) => s.channel === dropChannel)) throw new ApiError("DETACH_NONE");
  if (await pendingDetach(me.accountId)) throw new ApiError("DETACH_PENDING");
  const hours = await unlinkGraceHours();
  const executeAt = new Date(Date.now() + hours * 3_600_000);
  await db.insert(accountDetaches).values({
    id: crypto.randomUUID(),
    accountId: me.accountId,
    channel: dropChannel,
    executeAt,
  });
  if (dropChannel === "telegram") {
    const tg = members.find((s) => s.channel === "telegram" && s.platformSubject);
    if (tg) await notifyTelegram(tg.id, tg.platformSubject!, executeAt);
  }
  return { channel: dropChannel, execute_at: executeAt.toISOString(), grace_hours: hours };
}

export async function cancelDetach(senderId: string) {
  const [me] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!me?.accountId) throw new ApiError("DETACH_NONE", { message: "Tidak ada penggantian yang menunggu." });
  const row = await pendingDetach(me.accountId);
  if (!row) throw new ApiError("DETACH_NONE", { message: "Tidak ada penggantian yang menunggu." });
  await db.delete(accountDetaches).where(eq(accountDetaches.id, row.id));
}

export async function executeDueDetaches() {
  const due = await db.select().from(accountDetaches).where(lte(accountDetaches.executeAt, new Date()));
  for (const row of due) {
    const done = await performDetach(row.accountId, row.channel as "x" | "telegram");
    if (!done) {
      await db.delete(accountDetaches).where(eq(accountDetaches.id, row.id));
    }
  }
}

export async function requestInstantDetach(senderId: string) {
  const [me] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!me?.accountId) throw new ApiError("DETACH_NONE");
  const members = await db.select().from(senders).where(eq(senders.accountId, me.accountId));
  const dropChannel = me.channel === "telegram" ? "x" : "telegram";
  const targetSender = members.find((s) => s.channel === dropChannel);
  if (!targetSender) throw new ApiError("DETACH_NONE");

  const existing = await pendingInstantDetach(me.accountId);
  if (existing) {
    return {
      request_id: existing.id,
      target_channel: existing.targetChannel,
      expires_at: existing.expiresAt.toISOString(),
      already: true,
    };
  }

  if (await pendingDetach(me.accountId)) {
    throw new ApiError("DETACH_PENDING", {
      message: "Ada pelepasan terjadwal yang sedang berjalan. Batalkan terlebih dahulu untuk pelepasan instan.",
    });
  }

  const [account] = await db.select().from(accounts).where(eq(accounts.id, me.accountId)).limit(1);
  const expiresAt = new Date(Date.now() + 15 * 60_000);
  const requestId = crypto.randomUUID();

  let tgChatId: bigint | null = null;
  let tgMsgId: number | null = null;

  if (dropChannel === "telegram") {
    const tgSubject = targetSender.platformSubject;
    tgChatId = account?.profileTelegramChatId ?? (tgSubject && /^\d+$/.test(tgSubject) ? BigInt(tgSubject) : null);
    if (!tgChatId) {
      throw new ApiError("UNAVAILABLE", {
        message: "Chat Telegram tidak ditemukan untuk konfirmasi. Gunakan opsi jeda 72 jam.",
      });
    }

    if (!env.globalBotToken) {
      throw new ApiError("UNAVAILABLE", {
        message: "Bot Telegram belum terkonfigurasi untuk konfirmasi instan.",
      });
    }

    const xHandle = me.channel === "x" && me.handle ? me.handle : "X Anda";
    const credits = account?.credits ?? 0;

    const res = await sendInstantDetachConfirmation(
      env.globalBotToken,
      tgChatId,
      requestId,
      xHandle,
      credits,
      expiresAt,
    );
    if (res?.messageId) {
      tgMsgId = res.messageId;
    }
  }

  await db.insert(instantDetachRequests).values({
    id: requestId,
    accountId: me.accountId,
    initiatorSenderId: me.id,
    leavingSenderId: targetSender.id,
    targetChannel: dropChannel,
    status: "pending",
    telegramChatId: tgChatId,
    telegramMessageId: tgMsgId,
    expiresAt,
  });

  return {
    request_id: requestId,
    target_channel: dropChannel,
    expires_at: expiresAt.toISOString(),
    already: false,
  };
}

export async function approveInstantDetach(requestId: string, actorTelegramId?: bigint) {
  const [req] = await db
    .select()
    .from(instantDetachRequests)
    .where(eq(instantDetachRequests.id, requestId))
    .limit(1);

  if (!req || req.status !== "pending") {
    throw new ApiError("DETACH_NONE", { message: "Permintaan pelepasan tidak ditemukan atau sudah selesai." });
  }

  if (req.expiresAt <= new Date()) {
    await db.update(instantDetachRequests).set({ status: "expired" }).where(eq(instantDetachRequests.id, requestId));
    throw new ApiError("DETACH_NONE", { message: "Permintaan pelepasan telah kedaluwarsa (15 menit)." });
  }

  if (req.targetChannel === "telegram") {
    if (!actorTelegramId) throw new ApiError("AUTH_REQUIRED");
    const [leaving] = await db.select().from(senders).where(eq(senders.id, req.leavingSenderId)).limit(1);
    const expectedSubject = leaving?.platformSubject;
    if (!expectedSubject || BigInt(expectedSubject) !== actorTelegramId) {
      throw new ApiError("FORBIDDEN", { message: "Hanya akun Telegram yang bersangkutan yang dapat menyetujui." });
    }
  }

  const success = await performDetach(req.accountId, req.targetChannel as "x" | "telegram");
  if (!success) {
    throw new ApiError("UNAVAILABLE", { message: "Gagal melepaskan akun." });
  }

  await db
    .update(instantDetachRequests)
    .set({ status: "approved" })
    .where(eq(instantDetachRequests.id, requestId));

  return true;
}

export async function rejectInstantDetach(requestId: string, actorTelegramId?: bigint) {
  const [req] = await db
    .select()
    .from(instantDetachRequests)
    .where(eq(instantDetachRequests.id, requestId))
    .limit(1);

  if (!req || req.status !== "pending") return false;

  if (req.targetChannel === "telegram" && actorTelegramId) {
    const [leaving] = await db.select().from(senders).where(eq(senders.id, req.leavingSenderId)).limit(1);
    const expectedSubject = leaving?.platformSubject;
    if (expectedSubject && BigInt(expectedSubject) !== actorTelegramId) {
      throw new ApiError("FORBIDDEN");
    }
  }

  await db
    .update(instantDetachRequests)
    .set({ status: "rejected" })
    .where(eq(instantDetachRequests.id, requestId));

  return true;
}

export async function cancelInstantDetach(senderId: string) {
  const [me] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  if (!me?.accountId) throw new ApiError("DETACH_NONE");
  const pending = await pendingInstantDetach(me.accountId);
  if (!pending) throw new ApiError("DETACH_NONE", { message: "Tidak ada permintaan aktif." });

  await db
    .update(instantDetachRequests)
    .set({ status: "cancelled" })
    .where(eq(instantDetachRequests.id, pending.id));

  if (pending.telegramChatId && pending.telegramMessageId && env.globalBotToken) {
    try {
      await editBotMessage(
        env.globalBotToken,
        pending.telegramChatId,
        pending.telegramMessageId,
        "❌ Permintaan pelepasan akun dibatalkan oleh pemohon.",
      );
    } catch {
      /* ignore */
    }
  }
}

async function notifyTelegram(senderId: string, chatIdRaw: string, executeAt: Date) {
  const [sender] = await db.select().from(senders).where(eq(senders.id, senderId)).limit(1);
  let chatId: bigint | null = null;
  if (sender?.accountId) {
    const [account] = await db.select().from(accounts).where(eq(accounts.id, sender.accountId)).limit(1);
    chatId = account?.profileTelegramChatId ?? null;
  }
  if (!chatId && /^\d+$/.test(chatIdRaw)) chatId = BigInt(chatIdRaw);
  if (!chatId) return;
  const when = executeAt.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
  await sendGlobalText(
    chatId,
    `Ada permintaan melepas akun Telegram ini dari tautan X. Kredit tetap di akun X. Buka form sebelum ${when} untuk membatalkan, kalau Telegram ini memang masih milikmu.`,
  );
}
