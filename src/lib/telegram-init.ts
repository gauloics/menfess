import { createHmac, timingSafeEqual } from "node:crypto";

export type TelegramUser = { id: number; username?: string; firstName?: string; photoUrl?: string };

export function parseAndVerifyInitData(initData: string, botToken: string): TelegramUser | null {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const dataCheckString = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const digest = createHmac("sha256", secret).update(dataCheckString).digest("hex");
  const a = Buffer.from(digest, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Date.now() / 1000 - authDate > 86400) return null;
  const raw = params.get("user");
  if (!raw) return null;
  try {
    const user = JSON.parse(raw) as {
      id?: number;
      username?: string;
      first_name?: string;
      photo_url?: string;
    };
    if (!user.id) return null;
    return {
      id: user.id,
      username: user.username,
      firstName: user.first_name,
      photoUrl: user.photo_url,
    };
  } catch {
    return null;
  }
}

export function timingSafeHeader(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
