import type { ErrorCode } from "./errors.js";

export type BaseStatus = "draft" | "active" | "paused" | "disabled";
export type XTokenStatus = "missing" | "valid" | "expired" | "revoked" | "mismatch";

const allowed: Record<BaseStatus, BaseStatus[]> = {
  draft: ["active", "disabled"],
  active: ["paused", "disabled"],
  paused: ["active", "disabled"],
  disabled: ["draft"],
};

export function canTransition(from: BaseStatus, to: BaseStatus): boolean {
  if (from === to) return true;
  return allowed[from].includes(to);
}

export function readyForActive(xStatus: XTokenStatus): ErrorCode | null {
  if (xStatus !== "valid") return "BASE_NOT_READY";
  return null;
}

export function publicBaseError(
  status: BaseStatus,
  xStatus: XTokenStatus,
): ErrorCode | null {
  if (status === "draft") return "BASE_DRAFT";
  if (status === "paused") return "BASE_PAUSED";
  if (status === "disabled") return "BASE_DISABLED";
  if (xStatus !== "valid") return "BASE_NOT_READY";
  return null;
}

export function submitBlocked(status: BaseStatus): ErrorCode | null {
  if (status === "draft") return "BASE_DRAFT";
  if (status === "paused") return "BASE_PAUSED";
  if (status === "disabled") return "BASE_DISABLED";
  return null;
}
