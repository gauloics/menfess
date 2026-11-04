import { createHmac } from "node:crypto";

export function composePostText(prefix: string, body: string, suffix: string) {
  return `${prefix}${body}${suffix}`;
}

export function intentPostUrl(text: string) {
  const url = `https://x.com/intent/post?text=${encodeURIComponent(text)}`;
  return url.length <= 2000 ? url : null;
}

export function webhookSignature(secret: string, message: string) {
  return `sha256=${createHmac("sha256", secret).update(message).digest("base64")}`;
}

type Waiting = { id: string; text: string; createdAt: Date };

export function pickQueuedMatch(input: { text: string; createdAt: Date; waiting: Waiting[] }) {
  return (
    input.waiting
      .filter((row) => row.text === input.text && input.createdAt >= row.createdAt)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0] ?? null
  );
}
