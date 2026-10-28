import type { ErrorCode } from "./errors.js";

export type FilterRule = {
  kind: "word" | "pattern";
  value: string;
};

const URL_RE = /https?:\/\/|www\./i;
const MENTION_RE = /(^|[^a-zA-Z0-9_])@[a-zA-Z0-9_]{1,15}/g;
const HASHTAG_RE = /#[\p{L}0-9_]{1,50}/gu;

export function effectiveLength(body: string, prefix: string, suffix: string): number {
  return `${prefix}${body}${suffix}`.length;
}

export function contentFilter(input: {
  body: string;
  rejectUrls: boolean;
  maxMentions: number;
  maxHashtags: number;
  rules: FilterRule[];
}): ErrorCode | null {
  if (input.rejectUrls && URL_RE.test(input.body)) return "FILTER_URL";

  const mentions = input.body.match(MENTION_RE) ?? [];
  if (mentions.length > input.maxMentions) return "FILTER_MENTIONS";

  const hashtags = input.body.match(HASHTAG_RE) ?? [];
  if (hashtags.length > input.maxHashtags) return "FILTER_HASHTAGS";

  const lower = input.body.toLowerCase();
  for (const rule of input.rules) {
    if (rule.kind === "word") {
      if (lower.includes(rule.value.trim().toLowerCase())) return "FILTER_BLOCKED";
      continue;
    }
    try {
      if (new RegExp(rule.value, "i").test(input.body)) return "FILTER_BLOCKED";
    } catch {
      continue;
    }
  }
  return null;
}
