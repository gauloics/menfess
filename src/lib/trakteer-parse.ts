import { createHash } from "node:crypto";

export const PAY_RE = /\bMF-[A-HJ-NP-Z2-9]{6}\b/i;

export type TipEvent = {
  orderId: string;
  quantity: number;
  message: string;
  status: string;
  email: string;
  supporterName: string;
  amount: string;
  updatedAt: string;
};

export function extractPayCode(message: string) {
  const m = message.toUpperCase().match(PAY_RE);
  return m?.[0] ?? null;
}

export function parseTipPayload(body: unknown): TipEvent | null {
  if (!body || typeof body !== "object") return null;
  const root = body as Record<string, unknown>;
  const data =
    root.data && typeof root.data === "object" && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : root;
  const quantity = Number(data.quantity ?? data.qty ?? 0);
  const message = String(data.supporter_message ?? data.support_message ?? data.message ?? "");
  const status = String(data.status ?? data.type ?? "success").toLowerCase();
  const email = String(data.supporter_email ?? data.email ?? "").trim().toLowerCase();
  const supporterName = String(data.supporter_name ?? data.supporterName ?? "");
  const amount = String(data.amount ?? data.price ?? data.net_amount ?? "");
  const updatedAt = String(data.updated_at ?? data.updatedAt ?? data.created_at ?? "");
  const namedId = data.order_id ?? data.orderId ?? root.order_id;
  const orderId =
    typeof namedId === "string" && namedId.trim()
      ? namedId.trim()
      : `wh-${createHash("sha256")
          .update(`${message}|${quantity}|${String(data.price ?? "")}|${String(data.supporter_name ?? "")}`)
          .digest("hex")
          .slice(0, 24)}`;
  if (quantity < 1 && !message) return null;
  return {
    orderId,
    quantity: Number.isFinite(quantity) ? quantity : 0,
    message,
    status,
    email,
    supporterName,
    amount,
    updatedAt,
  };
}
