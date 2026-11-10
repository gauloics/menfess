import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { admins } from "../db/schema.js";
import { env } from "../env.js";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { ApiError } from "./errors.js";
import { fetchXUserByUsername, refreshAccessToken, type XProfile } from "./x-oauth.js";

export function isAllowlistedAdmin(xUserId: string) {
  return env.adminXUserIds.includes(xUserId);
}

export async function liveAdminAccess(adminId: string): Promise<string> {
  const [row] = await db.select().from(admins).where(eq(admins.id, adminId)).limit(1);
  if (!row?.xAccessTokenEnc) throw new ApiError("ADMIN_X_EXPIRED");
  let access = decryptSecret(row.xAccessTokenEnc);
  const exp = row.xTokenExpiresAt?.getTime() ?? 0;
  if (exp - Date.now() < 120_000 && row.xRefreshTokenEnc) {
    try {
      const next = await refreshAccessToken(decryptSecret(row.xRefreshTokenEnc), "Admin");
      access = next.accessToken;
      await db
        .update(admins)
        .set({
          xAccessTokenEnc: encryptSecret(next.accessToken),
          xRefreshTokenEnc: encryptSecret(next.refreshToken),
          xTokenExpiresAt: next.expiresAt,
        })
        .where(eq(admins.id, adminId));
    } catch {
      throw new ApiError("ADMIN_X_EXPIRED");
    }
  }
  return access;
}

export async function lookupBaseProfile(adminId: string, username: string): Promise<XProfile> {
  const access = await liveAdminAccess(adminId);
  return fetchXUserByUsername(access, username);
}

export async function upsertAllowlistedAdmin(profile: XProfile) {
  const [existing] = await db.select().from(admins).where(eq(admins.xUserId, profile.id)).limit(1);
  if (existing) return existing;
  const id = crypto.randomUUID();
  const [created] = await db
    .insert(admins)
    .values({
      id,
      xUserId: profile.id,
      xUsername: profile.username,
      displayName: profile.name.slice(0, 80),
    })
    .returning();
  return created!;
}

export async function saveAdminXTokens(input: {
  adminId: string;
  profile: XProfile;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
}) {
  await db
    .update(admins)
    .set({
      xUserId: input.profile.id,
      xUsername: input.profile.username,
      displayName: input.profile.name.slice(0, 80),
      xAccessTokenEnc: encryptSecret(input.accessToken),
      xRefreshTokenEnc: input.refreshToken ? encryptSecret(input.refreshToken) : null,
      xTokenExpiresAt: input.expiresAt,
    })
    .where(eq(admins.id, input.adminId));
}
