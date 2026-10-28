import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../env.js";

function secretKey() {
  return createHash("sha256").update(env.appSecret).digest();
}

export function encryptSecret(plain: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]);
}

export function decryptSecret(payload: Buffer): string {
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const enc = payload.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", secretKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

export function senderHash(channel: "x" | "telegram", subject: string): Buffer {
  return createHmac("sha256", env.senderPepper)
    .update(`${channel}:${subject}`)
    .digest();
}

export function sha256(value: string | Buffer): Buffer {
  return createHmac("sha256", env.appSecret).update(value).digest();
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function normalizeBody(body: string, collapseWhitespace: boolean): string {
  const trimmed = body.trim();
  if (!collapseWhitespace) return trimmed;
  return trimmed.replace(/\s+/g, " ");
}

export function bodyHash(norm: string): Buffer {
  return createHmac("sha256", "menfess-dup").update(norm.toLowerCase()).digest();
}
