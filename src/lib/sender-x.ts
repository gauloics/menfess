import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { senderXCredentials, senders } from "../db/schema.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { ApiError } from "./errors.js";
import { refreshAccessToken } from "./x-oauth.js";

export type SaveSenderXTokensInput = {
  senderId: string;
  xUserId: string;
  xUsername?: string | null;
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: Date | null;
  scope?: string | null;
};

/**
 * Encrypts and saves or updates X OAuth 2.0 tokens for a sender.
 */
export async function saveSenderXTokens(input: SaveSenderXTokensInput) {
  const encAccess = encryptSecret(input.accessToken);
  const encRefresh = input.refreshToken ? encryptSecret(input.refreshToken) : null;

  await db
    .insert(senderXCredentials)
    .values({
      senderId: input.senderId,
      xUserId: input.xUserId,
      xUsername: input.xUsername ? input.xUsername.toLowerCase() : null,
      xAccessTokenEnc: encAccess,
      xRefreshTokenEnc: encRefresh,
      xTokenExpiresAt: input.expiresAt ?? null,
      scope: input.scope ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: senderXCredentials.senderId,
      set: {
        xUserId: input.xUserId,
        xUsername: input.xUsername ? input.xUsername.toLowerCase() : null,
        xAccessTokenEnc: encAccess,
        xRefreshTokenEnc: encRefresh,
        xTokenExpiresAt: input.expiresAt ?? null,
        scope: input.scope ?? null,
        updatedAt: new Date(),
      },
    });
}

/**
 * Retrieves the raw credentials record for a sender, if any.
 */
export async function getSenderXCredentials(senderId: string) {
  const [row] = await db
    .select()
    .from(senderXCredentials)
    .where(eq(senderXCredentials.senderId, senderId))
    .limit(1);
  return row ?? null;
}

/**
 * Returns a live, valid decrypted Access Token for the sender.
 * Automatically refreshes the token using the refresh_token if it is within 2 minutes of expiration.
 */
export async function liveSenderXAccess(senderId: string): Promise<string> {
  const row = await getSenderXCredentials(senderId);
  if (!row) throw new ApiError("AUTH_X_DENIED");

  let access = decryptSecret(row.xAccessTokenEnc);
  const exp = row.xTokenExpiresAt?.getTime() ?? 0;

  // If expired or about to expire in less than 2 minutes, attempt auto-refresh
  if (exp > 0 && exp - Date.now() < 120_000 && row.xRefreshTokenEnc) {
    try {
      const refreshed = await refreshAccessToken(decryptSecret(row.xRefreshTokenEnc), "Analitik");
      access = refreshed.accessToken;
      await db
        .update(senderXCredentials)
        .set({
          xAccessTokenEnc: encryptSecret(refreshed.accessToken),
          xRefreshTokenEnc: refreshed.refreshToken ? encryptSecret(refreshed.refreshToken) : row.xRefreshTokenEnc,
          xTokenExpiresAt: refreshed.expiresAt,
          updatedAt: new Date(),
        })
        .where(eq(senderXCredentials.senderId, senderId));
    } catch (err) {
      console.error(`Failed to refresh X token for sender ${senderId}:`, err);
      if (exp <= Date.now()) {
        throw new ApiError("AUTH_X_DENIED");
      }
    }
  }

  return access;
}

/**
 * Finds and returns a live X Access Token for an account (which may have an X sender or linked Telegram).
 */
export async function liveAccountXAccess(accountId: string): Promise<string> {
  const [xSender] = await db
    .select({ id: senders.id })
    .from(senders)
    .where(and(eq(senders.accountId, accountId), eq(senders.channel, "x")))
    .limit(1);

  if (!xSender) throw new ApiError("AUTH_X_DENIED");
  return liveSenderXAccess(xSender.id);
}

