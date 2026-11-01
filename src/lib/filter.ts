import type { ErrorCode } from "./errors.js";

export type FilterRule = {
  kind: "word" | "pattern";
  value: string;
};

const COMMON_TLDS = [
  "com", "net", "org", "edu", "gov", "info", "biz", "pro", "xyz", "io", "ai", "app", "dev",
  "tech", "online", "site", "store", "shop", "club", "space", "live", "top", "vip", "icu",
  "link", "click", "cloud", "digital", "news", "today", "best", "world", "zone", "fun",
  "id", "co\\.id", "web\\.id", "my\\.id", "or\\.id", "ac\\.id", "go\\.id", "sch\\.id", "biz\\.id",
  "co", "me", "ly", "to", "tv", "cc", "gg", "gl", "gle", "be", "ee", "la", "is", "in", "us", "uk", "sg", "my",
  "page", "bio", "social", "blog", "wiki",
].join("|");

const URL_PATTERNS = [
  /https?:\/\/|ftp:\/\/|tg:\/\/|wa\.me\//i,
  /\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i,
  new RegExp(`\\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${COMMON_TLDS})(?::\\d+)?(?:\\/[^\\s]*)?(?=[^a-z0-9_.-]|$)`, "i"),
  /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z]{2,24}(?::\d+)?\/[^\s]*/i,
  /\b(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)(?::\d+)?(?:\/[^\s]*)?\b/i,
];

export function hasUrl(body: string): boolean {
  return URL_PATTERNS.some((re) => re.test(body));
}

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
  if (input.rejectUrls && hasUrl(input.body)) return "FILTER_URL";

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
