import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { baseCredentials, bases } from "../db/schema.js";
import { encryptSecret } from "./crypto.js";
import { ApiError } from "./errors.js";
import { slugFromUsername, type XProfile } from "./x-oauth.js";

export async function assertXAccountFree(xUserId: string, exceptBaseId?: string) {
  const rows = await db.select({ id: bases.id }).from(bases).where(eq(bases.xUserId, xUserId)).limit(2);
  const taken = rows.find((r) => r.id !== exceptBaseId);
  if (taken) throw new ApiError("BASE_X_TAKEN");
}

export async function uniqueSlug(username: string, exceptBaseId?: string) {
  const baseSlug = slugFromUsername(username);
  for (let i = 0; i < 8; i++) {
    const slug = i === 0 ? baseSlug : `${baseSlug}-${i + 1}`;
    const [hit] = await db.select({ id: bases.id }).from(bases).where(eq(bases.slug, slug)).limit(1);
    if (!hit || hit.id === exceptBaseId) return slug;
  }
  return `${baseSlug}-${crypto.randomUUID().slice(0, 6)}`;
}

export async function saveBaseXAccount(input: {
  baseId: string;
  profile: XProfile;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
  fillIdentity: boolean;
}) {
  const [base] = await db.select().from(bases).where(eq(bases.id, input.baseId)).limit(1);
  if (base?.xUserId && base.xUserId !== input.profile.id) throw new ApiError("BASE_X_MISMATCH");
  await assertXAccountFree(input.profile.id, input.baseId);
  const handle = input.profile.username.replace(/[^a-z0-9_]/g, "").slice(0, 15);
  await db
    .update(bases)
    .set({
      xUserId: input.profile.id,
      xUsername: input.profile.username,
      handleX: handle || "user",
      ...(input.fillIdentity
        ? {
            name: input.profile.name.slice(0, 80),
            tagline: input.profile.description || null,
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(eq(bases.id, input.baseId));
  await db
    .update(baseCredentials)
    .set({
      xTokenStatus: "valid",
      xAccessTokenEnc: encryptSecret(input.accessToken),
      xRefreshTokenEnc: input.refreshToken ? encryptSecret(input.refreshToken) : null,
      xTokenExpiresAt: input.expiresAt,
      xConnectedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(baseCredentials.baseId, input.baseId));
}
