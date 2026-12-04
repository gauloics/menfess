import { env } from "../env.js";
/**
 * Visibility of the logged-in account as seen by a logged-out visitor.
 * Parsers stay pure so tests never call X.
 */

const WEB_BEARER =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs=1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const QUERY_TTL_MS = 6 * 60 * 60 * 1000;
const GUEST_TTL_MS = 30 * 60 * 1000;
const COOLDOWN_MS = 60_000;
const OPS = [
  "UserByScreenName",
  "UserTweets",
  "UserTweetsAndReplies",
  "SearchTimeline",
  "TweetDetail",
] as const;
type OperationName = (typeof OPS)[number];

const FIELD_TOGGLES = {
  withArticleRichContentState: true,
  withArticlePlainText: false,
  withGrokAnalyze: false,
  withDisallowedReplyControls: false,
};

const BASE_FEATURES: Record<string, boolean> = {
  rweb_video_screen_enabled: false,
  profile_label_improvements_pcf_label_in_post_enabled: true,
  rweb_tipjar_consumption_enabled: true,
  verified_phone_label_enabled: false,
  creator_subscriptions_tweet_preview_api_enabled: true,
  responsive_web_graphql_timeline_navigation_enabled: true,
  responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
  premium_content_api_read_enabled: false,
  communities_web_enable_tweet_community_results_fetch: true,
  c9s_tweet_anatomy_moderator_badge_enabled: true,
  responsive_web_grok_analyze_button_fetch_trends_enabled: false,
  responsive_web_grok_analyze_post_followups_enabled: false,
  responsive_web_jetfuel_frame: true,
  responsive_web_grok_share_attachment_enabled: true,
  articles_preview_enabled: false,
  responsive_web_edit_tweet_api_enabled: true,
  graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
  view_counts_everywhere_api_enabled: true,
  longform_notetweets_consumption_enabled: true,
  responsive_web_twitter_article_tweet_consumption_enabled: true,
  tweet_awards_web_tipping_enabled: false,
  creator_subscriptions_quote_tweet_preview_enabled: false,
  freedom_of_speech_not_reach_fetch_enabled: true,
  standardized_nudges_misinfo: true,
  tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
  longform_notetweets_rich_text_read_enabled: true,
  longform_notetweets_inline_media_enabled: true,
  responsive_web_enhance_cards_enabled: false,
};

const COLLAPSE = /showmore|show_more|unmention|unfiltered|lowquality|low_quality|abusive/i;

export type CheckStatus = "ok" | "banned" | "unknown";
export type VisibilityCheck = {
  key: "exists" | "search_suggestion" | "search" | "ghost" | "reply_deboost";
  status: CheckStatus;
  label: string;
  detail: string;
  source?: "official_api" | "observer_ui" | "guest" | "none";
  confidence?: "high" | "medium" | "low" | "none";
};
export type VisibilityReport = {
  handle: string;
  checkedAt: string;
  checks: VisibilityCheck[];
};
export type UserProbe =
  | { state: "public"; id: string; handle: string }
  | { state: "protected"; id: string; handle: string }
  | { state: "suspended"; handle: string }
  | { state: "missing"; handle: string }
  | { state: "error"; handle: string };
export type ReplySample = "visible" | "deboosted" | "missing" | "error";
export type TimelineTweets = {
  originals: string[];
  replies: { id: string; parentId: string }[];
};

const lastCheck = new Map<string, number>();
let featureState: Record<string, boolean> = { ...BASE_FEATURES };
let guestCache: { token: string; at: number } | null = null;
let queryCache: { at: number; ids: Map<string, string> } | null = null;

export function rememberVisibilityCheck(senderId: string, now = Date.now()) {
  lastCheck.set(senderId, now);
}

export function visibilityCooldownSec(senderId: string, now = Date.now()) {
  const prev = lastCheck.get(senderId);
  if (!prev) return 0;
  const wait = COOLDOWN_MS - (now - prev);
  return wait > 0 ? Math.ceil(wait / 1000) : 0;
}

function row(
  key: VisibilityCheck["key"],
  status: CheckStatus,
  label: string,
  detail: string,
): VisibilityCheck {
  return { key, status, label, detail };
}

function skipped(handle: string, reason: string): VisibilityCheck[] {
  return [
    row("search_suggestion", "unknown", "Saran pencarian tidak bisa dicek", reason),
    row("search", "unknown", "Larangan pencarian tidak bisa dipastikan", reason),
    row("ghost", "unknown", "Ghost ban tidak bisa dipastikan", reason),
    row("reply_deboost", "unknown", "Reply deboosting tidak bisa dipastikan", reason),
  ];
}

function summarizeReplies(samples: ReplySample[] | null, noReplies: boolean): {
  ghost: VisibilityCheck;
  deboost: VisibilityCheck;
} {
  if (samples == null) {
    const detail = "X sedang menolak pengecekan. Coba lagi.";
    return {
      ghost: row("ghost", "unknown", "Ghost ban tidak bisa dipastikan", detail),
      deboost: row("reply_deboost", "unknown", "Reply deboosting tidak bisa dipastikan", detail),
    };
  }
  if (noReplies || samples.length === 0) {
    const detail = "Belum ada balasan untuk dicek.";
    return {
      ghost: row("ghost", "unknown", "Ghost ban tidak bisa dipastikan", detail),
      deboost: row("reply_deboost", "unknown", "Reply deboosting tidak bisa dipastikan", detail),
    };
  }
  const conclusive = samples.filter((s) => s !== "error");
  if (conclusive.length === 0) {
    const detail = "X sedang menolak pengecekan. Coba lagi.";
    return {
      ghost: row("ghost", "unknown", "Ghost ban tidak bisa dipastikan", detail),
      deboost: row("reply_deboost", "unknown", "Reply deboosting tidak bisa dipastikan", detail),
    };
  }
  const missing = conclusive.filter((s) => s === "missing").length;
  const visible = conclusive.filter((s) => s === "visible").length;
  const deboosted = conclusive.filter((s) => s === "deboosted").length;
  const present = visible + deboosted;

  let ghost: VisibilityCheck;
  if (missing === conclusive.length) {
    ghost = row("ghost", "banned", "Ada ghost ban", "Balasan sampel tidak muncul sama sekali di thread.");
  } else if (missing === 0) {
    ghost = row("ghost", "ok", "Tidak ada ghost ban", "Balasan sampel muncul di thread.");
  } else {
    ghost = row(
      "ghost",
      "unknown",
      "Ghost ban tidak bisa dipastikan",
      `Sebagian balasan tidak muncul (${missing} dari ${conclusive.length}). Ini belum cukup untuk menyebut ghost ban.`,
    );
  }

  let deboost: VisibilityCheck;
  if (present === 0) {
    deboost = row(
      "reply_deboost",
      "unknown",
      "Reply deboosting tidak bisa dipastikan",
      "Tidak bisa dinilai karena balasan tidak muncul di thread.",
    );
  } else if (deboosted > 0 && visible === 0) {
    deboost = row(
      "reply_deboost",
      "banned",
      "Ada reply deboosting",
      "Balasan hanya ada di bagian yang dilipat.",
    );
  } else if (visible > 0 && deboosted === 0) {
    deboost = row(
      "reply_deboost",
      "ok",
      "Tidak ada reply deboosting",
      "Balasan sampel tampil di urutan biasa.",
    );
  } else {
    deboost = row(
      "reply_deboost",
      "unknown",
      "Reply deboosting tidak bisa dipastikan",
      `Sebagian balasan dilipat (${deboosted} dari ${present}).`,
    );
  }
  return { ghost, deboost };
}

export function buildVisibilityReport(input: {
  handle: string;
  checkedAt?: string;
  user: UserProbe;
  suggestion?: CheckStatus;
  originals?: string[] | null;
  searchIds?: string[] | null;
  replySamples?: ReplySample[] | null;
}): VisibilityReport {
  const handle = (input.user.state === "public" || input.user.state === "protected"
    ? input.user.handle
    : input.handle
  ).replace(/^@/, "");
  const checkedAt = input.checkedAt ?? new Date().toISOString();
  const at = `@${handle}`;

  if (input.user.state === "error") {
    return {
      handle,
      checkedAt,
      checks: [
        row("exists", "unknown", "Akun tidak bisa dicek.", "X sedang menolak pengecekan. Coba lagi."),
        ...skipped(handle, "X sedang menolak pengecekan. Coba lagi."),
      ],
    };
  }
  if (input.user.state === "missing") {
    return {
      handle,
      checkedAt,
      checks: [
        row("exists", "banned", `${at} tidak ditemukan.`, "Username ini tidak ada atau sudah diganti."),
        ...skipped(handle, "Pengecekan berhenti karena akun tidak ditemukan."),
      ],
    };
  }
  if (input.user.state === "suspended") {
    return {
      handle,
      checkedAt,
      checks: [
        row("exists", "banned", `${at} ditangguhkan.`, "X menandai akun ini suspended."),
        ...skipped(handle, "Pengecekan berhenti karena akun ditangguhkan."),
      ],
    };
  }
  if (input.user.state === "protected") {
    return {
      handle,
      checkedAt,
      checks: [
        row("exists", "ok", `${at} ada.`, "Akun terkunci. Pengecekan ban tidak dijalankan."),
        ...skipped(handle, "Tidak dinilai karena akun terkunci."),
      ],
    };
  }

  const suggestion = input.suggestion ?? "unknown";
  const suggestionRow =
    suggestion === "ok"
      ? row("search_suggestion", "ok", "Tidak ada larangan saran pencarian", "Handle muncul di saran pencarian.")
      : suggestion === "banned"
        ? row("search_suggestion", "banned", "Ada larangan saran pencarian", "Handle tidak muncul di saran pencarian.")
        : row(
            "search_suggestion",
            "unknown",
            "Saran pencarian tidak bisa dicek",
            "Saran pencarian dari tampilan tamu sedang ditutup X, jadi hasilnya tidak bisa dipastikan.",
          );

  let searchRow: VisibilityCheck;
  if (input.originals == null) {
    searchRow = row(
      "search",
      "unknown",
      "Larangan pencarian tidak bisa dipastikan",
      "X sedang menolak pengecekan. Coba lagi.",
    );
  } else if (input.originals.length === 0) {
    searchRow = row(
      "search",
      "unknown",
      "Larangan pencarian tidak bisa dipastikan",
      "Belum ada tweet untuk dicek.",
    );
  } else if (input.searchIds == null) {
    searchRow = row(
      "search",
      "unknown",
      "Larangan pencarian tidak bisa dipastikan",
      "Pencarian dari tampilan tamu sedang ditutup X, jadi hasilnya tidak bisa dipastikan.",
    );
  } else if (input.searchIds.length === 0) {
    searchRow = row(
      "search",
      "banned",
      "Ada larangan pencarian",
      "Ada tweet di profil, tetapi pencarian from:handle kosong.",
    );
  } else {
    searchRow = row("search", "ok", "Tidak ada larangan pencarian", "Tweet akun ini muncul di pencarian.");
  }

  const noReplies = input.replySamples != null && input.replySamples.length === 0;
  const replies = summarizeReplies(input.replySamples === undefined ? null : input.replySamples, noReplies);

  return {
    handle,
    checkedAt,
    checks: [
      row("exists", "ok", `${at} ada.`, "Akun publik ini terlihat oleh pengunjung yang tidak login."),
      suggestionRow,
      searchRow,
      replies.ghost,
      replies.deboost,
    ],
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function parseUser(json: unknown, fallbackHandle: string): UserProbe {
  const handle = fallbackHandle.replace(/^@/, "");
  const root = asRecord(json);
  const data = asRecord(root?.data);
  const bucket = asRecord(data?.user) ?? asRecord(data?.user_result_by_screen_name);
  const result = asRecord(bucket?.result);
  if (!result) return { state: "error", handle };
  const typename = String(result.__typename ?? "");
  const reason = String(result.reason ?? "");
  if (typename === "UserUnavailable" || reason) {
    if (/suspend/i.test(reason)) return { state: "suspended", handle };
    if (/protect/i.test(reason)) return { state: "protected", id: String(result.rest_id ?? ""), handle };
    return { state: "missing", handle };
  }
  const id = String(result.rest_id ?? "");
  if (!id) return { state: "error", handle };
  const legacy = asRecord(result.legacy);
  const core = asRecord(result.core);
  const privacy = asRecord(result.privacy);
  const screen = String(legacy?.screen_name ?? core?.screen_name ?? handle);
  const locked = Boolean(legacy?.protected || privacy?.protected);
  if (locked) return { state: "protected", id, handle: screen };
  return { state: "public", id, handle: screen };
}

export function parseSuggestion(json: unknown, userId: string, handle: string): CheckStatus {
  const root = asRecord(json);
  if (!root) return "unknown";
  const users = root.users;
  if (!Array.isArray(users)) return "unknown";
  const want = handle.replace(/^@/, "").toLowerCase();
  const hit = users.some((item) => {
    const user = asRecord(item);
    if (!user) return false;
    const id = String(user.id_str ?? user.id ?? user.user_id ?? "");
    const name = String(user.screen_name ?? user.username ?? "").toLowerCase();
    return (userId !== "" && id === userId) || name === want;
  });
  return hit ? "ok" : "banned";
}

function unwrapTweet(node: unknown): Record<string, unknown> | null {
  let cur = asRecord(node);
  for (let i = 0; i < 5 && cur; i++) {
    if (asRecord(cur.tweet)) {
      cur = asRecord(cur.tweet);
      continue;
    }
    const nested = asRecord(asRecord(cur.tweet_results)?.result);
    if (nested) {
      cur = nested;
      continue;
    }
    break;
  }
  return cur;
}

function tweetIdOf(tweet: Record<string, unknown> | null): string {
  if (!tweet) return "";
  const legacy = asRecord(tweet.legacy);
  return String(tweet.rest_id ?? legacy?.id_str ?? legacy?.id ?? "");
}

function tweetOwner(tweet: Record<string, unknown>): string {
  const legacy = asRecord(tweet.legacy);
  const core = asRecord(tweet.core);
  const userResults = asRecord(core?.user_results);
  const user = asRecord(userResults?.result);
  return String(legacy?.user_id_str ?? user?.rest_id ?? "");
}

function isRetweet(tweet: Record<string, unknown>): boolean {
  const legacy = asRecord(tweet.legacy);
  return Boolean(legacy?.retweeted_status_result || legacy?.retweeted);
}

function looksLikeTweet(tweet: Record<string, unknown>): boolean {
  const typename = String(tweet.__typename ?? "");
  if (typename === "User" || typename === "UserUnavailable") return false;
  const legacy = asRecord(tweet.legacy);
  if (/Tweet/i.test(typename)) return tweetIdOf(tweet) !== "";
  return Boolean(legacy?.id_str || legacy?.full_text);
}

function eachTweet(node: unknown, visit: (tweet: Record<string, unknown>) => void) {
  const tweet = unwrapTweet(node);
  if (tweet && looksLikeTweet(tweet)) visit(tweet);
  if (Array.isArray(node)) {
    for (const item of node) eachTweet(item, visit);
    return;
  }
  const obj = asRecord(node);
  if (!obj) return;
  for (const value of Object.values(obj)) {
    if (value && typeof value === "object") eachTweet(value, visit);
  }
}

function timelineInstructions(json: unknown): unknown[] | null {
  const result = asRecord(asRecord(asRecord(asRecord(json)?.data)?.user)?.result);
  const v1 = asRecord(asRecord(result?.timeline)?.timeline)?.instructions;
  const v2 = asRecord(asRecord(result?.timeline_v2)?.timeline)?.instructions;
  if (Array.isArray(v1)) return v1;
  if (Array.isArray(v2)) return v2;
  return null;
}

export function parseTimelineTweets(json: unknown, userId: string): TimelineTweets | null {
  const instructions = timelineInstructions(json);
  if (!instructions) return null;
  const originals: string[] = [];
  const replies: { id: string; parentId: string }[] = [];
  const seen = new Set<string>();
  eachTweet(instructions, (tweet) => {
    const id = tweetIdOf(tweet);
    if (!id || seen.has(id)) return;
    const owner = tweetOwner(tweet);
    if (userId && owner !== userId) return;
    if (isRetweet(tweet)) return;
    seen.add(id);
    const parent = String(asRecord(tweet.legacy)?.in_reply_to_status_id_str ?? "");
    if (parent) replies.push({ id, parentId: parent });
    else originals.push(id);
  });
  return { originals: originals.slice(0, 10), replies: replies.slice(0, 3) };
}

function searchInstructions(json: unknown): unknown[] | null {
  const data = asRecord(asRecord(json)?.data);
  const candidates = [
    asRecord(asRecord(asRecord(data?.search_by_raw_query)?.search_timeline)?.timeline)?.instructions,
    asRecord(asRecord(asRecord(asRecord(data?.search_by_raw_query)?.result)?.search_timeline)?.timeline)?.instructions,
    asRecord(asRecord(asRecord(data?.search)?.search_timeline)?.timeline)?.instructions,
    asRecord(asRecord(asRecord(data?.search)?.timeline)?.timeline)?.instructions,
  ];
  for (const inst of candidates) {
    if (Array.isArray(inst)) return inst;
  }
  return null;
}

export function parseVisibleStatusIds(html: string): string[] {
  return [...new Set([...html.matchAll(/status\/(\d{6,})/g)].map((match) => match[1]))].slice(0, 10);
}

export function isXLoginWall(html: string): boolean {
  const statusCount = (html.match(/status\/\d{6,}/g) ?? []).length;
  const login = /\/i\/flow\/login|Sign in to X|Log in to X|Masuk ke X/i.test(html);
  return login && statusCount < 2;
}

export function classifyReplyFromHtml(html: string, replyId: string): ReplySample {
  if (!html || isXLoginWall(html)) return "error";
  const ids = parseVisibleStatusIds(html);
  if (ids.includes(replyId) || html.includes(replyId)) return "visible";
  if (ids.length < 2) return "error";
  return "missing";
}

export function parseSearchIds(json: unknown, userId: string): string[] | null {
  const instructions = searchInstructions(json);
  if (!instructions) return null;
  const ids: string[] = [];
  const seen = new Set<string>();
  eachTweet(instructions, (tweet) => {
    const id = tweetIdOf(tweet);
    if (!id || seen.has(id)) return;
    const owner = tweetOwner(tweet);
    if (userId && owner && owner !== userId) return;
    seen.add(id);
    ids.push(id);
  });
  return ids.slice(0, 20);
}

function threadInstructions(json: unknown): unknown[] | null {
  const data = asRecord(asRecord(json)?.data);
  const v2 = asRecord(data?.threaded_conversation_with_injections_v2)?.instructions;
  const v1 = asRecord(data?.threaded_conversation_with_injections)?.instructions;
  if (Array.isArray(v2)) return v2;
  if (Array.isArray(v1)) return v1;
  return null;
}

function nodeCollapsed(obj: Record<string, unknown>): boolean {
  const content = asRecord(obj.content);
  const client = asRecord(obj.clientEventInfo);
  const itemContent = asRecord(obj.itemContent);
  const blobs = [
    obj.cursorType,
    obj.displayType,
    obj.tweetDisplayType,
    obj.entryId,
    client?.element,
    content?.cursorType,
    content?.displayType,
    itemContent?.tweetDisplayType,
  ];
  return blobs.some((value) => typeof value === "string" && COLLAPSE.test(value));
}

function isShowMoreCursor(node: unknown): boolean {
  const obj = asRecord(node);
  if (!obj) return false;
  const content = asRecord(obj.content);
  const cursor = obj.cursorType ?? content?.cursorType;
  return typeof cursor === "string" && COLLAPSE.test(cursor);
}

function walkPlacement(
  node: unknown,
  collapsed: boolean,
  replyId: string,
  acc: { visible: boolean; deboosted: boolean },
) {
  if (Array.isArray(node)) {
    let flag = collapsed;
    for (const item of node) {
      walkPlacement(item, flag, replyId, acc);
      if (isShowMoreCursor(item)) flag = true;
    }
    return;
  }
  const obj = asRecord(node);
  if (!obj) return;
  const next = collapsed || nodeCollapsed(obj);
  const id = tweetIdOf(unwrapTweet(obj));
  if (id === replyId) {
    if (next) acc.deboosted = true;
    else acc.visible = true;
  }
  for (const value of Object.values(obj)) {
    if (value && typeof value === "object") walkPlacement(value, next, replyId, acc);
  }
}

export function classifyReply(json: unknown, replyId: string): ReplySample {
  const instructions = threadInstructions(json);
  if (!instructions) return "error";
  const acc = { visible: false, deboosted: false };
  walkPlacement(instructions, false, replyId, acc);
  if (acc.visible) return "visible";
  if (acc.deboosted) return "deboosted";
  return "missing";
}

function guestHeaders(token: string): Record<string, string> {
  return {
    authorization: `Bearer ${WEB_BEARER}`,
    "x-guest-token": token,
    "x-twitter-active-user": "yes",
    "x-twitter-client-language": "en",
    "user-agent": UA,
    accept: "*/*",
    referer: "https://x.com/",
  };
}


const RESULT_CACHE_TTL_MS = 15 * 60 * 1000;
const resultCache = new Map<string, { at: number; report: VisibilityReport }>();

export function parseObserverSecrets(input: { authToken?: string; ct0?: string }): {
  authToken: string;
  ct0: string;
} | null {
  const rawAuth = (input.authToken ?? "").trim();
  const rawCt0 = (input.ct0 ?? "").trim();
  const blob = [rawAuth, rawCt0].filter(Boolean).join("; ");
  const cookieVal = (name: string) => {
    const match = blob.match(new RegExp(`(?:^|[;\\s])${name}=([^;\\s]+)`, "i"));
    return match?.[1]?.trim() ?? "";
  };
  const authToken = cookieVal("auth_token") || (rawAuth && !/[;=]/.test(rawAuth) ? rawAuth : "");
  const ct0 = cookieVal("ct0") || (rawCt0 && !/[;=]/.test(rawCt0) ? rawCt0 : "");
  if (!authToken) return null;
  return { authToken, ct0 };
}

function observerSecrets() {
  return parseObserverSecrets({
    authToken: env.xObserverAuthToken,
    ct0: env.xObserverCt0,
  });
}

export function hasObserverSession(): boolean {
  return Boolean(observerSecrets()?.authToken);
}

function observerHeaders(): Record<string, string> {
  const secrets = observerSecrets();
  if (!secrets) return guestHeaders("");
  const cookie = secrets.ct0
    ? `auth_token=${secrets.authToken}; ct0=${secrets.ct0}`
    : `auth_token=${secrets.authToken}`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${WEB_BEARER}`,
    cookie,
    "x-twitter-active-user": "yes",
    "x-twitter-auth-type": "OAuth2Session",
    "x-twitter-client-language": "en",
    "user-agent": UA,
  };
  if (secrets.ct0) headers["x-csrf-token"] = secrets.ct0;
  return headers;
}

export function parseOfficialTimelineTweets(json: unknown): TimelineTweets | null {
  const data = asRecord(json)?.data;
  if (!Array.isArray(data)) return null;
  const originals: string[] = [];
  const replies: { id: string; parentId: string }[] = [];
  for (const item of data) {
    const rec = asRecord(item);
    const id = typeof rec?.id === "string" ? rec.id : "";
    if (!id) continue;
    const refs = Array.isArray(rec?.referenced_tweets) ? rec.referenced_tweets : [];
    const repliedTo = refs.find((r) => asRecord(r)?.type === "replied_to");
    const parentId = asRecord(repliedTo)?.id;
    if (typeof parentId === "string" && parentId) {
      if (replies.length < 3) replies.push({ id, parentId });
    } else {
      if (originals.length < 15) originals.push(id);
    }
  }
  return { originals, replies };
}

async function fetchOfficialTimelineSamples(userToken: string, xUserId: string): Promise<TimelineTweets | null> {
  try {
    const url = `https://api.x.com/2/users/${encodeURIComponent(xUserId)}/tweets?max_results=20&tweet.fields=referenced_tweets,conversation_id`;
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${userToken}`, "user-agent": "menfess-bot/0.1.0" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    return parseOfficialTimelineTweets(json);
  } catch {
    return null;
  }
}

async function guestToken(force = false): Promise<string> {
  if (!force && guestCache && Date.now() - guestCache.at < GUEST_TTL_MS) return guestCache.token;
  const res = await fetch("https://api.x.com/1.1/guest/activate.json", {
    method: "POST",
    headers: { authorization: `Bearer ${WEB_BEARER}`, "user-agent": UA },
    signal: AbortSignal.timeout(12_000),
  });
  const json = (await res.json().catch(() => null)) as { guest_token?: string } | null;
  if (!res.ok || !json?.guest_token) throw new Error("guest");
  guestCache = { token: json.guest_token, at: Date.now() };
  return json.guest_token;
}

function harvest(source: string, into: Map<string, string>) {
  const named = OPS.join("|");
  const patterns = [
    new RegExp(`queryId:"([A-Za-z0-9_-]{10,40})",operationName:"(${named})"`, "g"),
    new RegExp(`operationName:"(${named})",queryId:"([A-Za-z0-9_-]{10,40})"`, "g"),
    new RegExp(`"queryId":"([A-Za-z0-9_-]{10,40})","operationName":"(${named})"`, "g"),
    new RegExp(`"operationName":"(${named})","queryId":"([A-Za-z0-9_-]{10,40})"`, "g"),
  ];
  const known = new Set<string>(OPS);
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const a = match[1] ?? "";
      const b = match[2] ?? "";
      if (known.has(a)) into.set(a, b);
      else if (known.has(b)) into.set(b, a);
    }
  }
}

function scriptRank(url: string) {
  if (url.includes("/main.")) return 0;
  if (url.includes("bundle")) return 1;
  return 2;
}

function harvestRelay(source: string, into: Map<string, string>) {
  const pattern =
    /id:`([A-Za-z0-9_-]{10,80})`,metadata:\{[^}]{0,200}\},name:`([A-Za-z0-9_]+)`,operationKind:`query`/g;
  for (const match of source.matchAll(pattern)) {
    const name = match[2] ?? "";
    const id = match[1] ?? "";
    if (name && id && !into.has(name)) into.set(name, id);
  }
}

async function discoverQueryIds() {
  const ids = new Map<string, string>(queryCache?.ids ?? []);
  const home = await fetch("https://x.com/", {
    headers: { "user-agent": UA, accept: "text/html" },
    signal: AbortSignal.timeout(15_000),
  });
  const html = await home.text();
  harvest(html, ids);
  const urls = [...new Set(html.match(/https:\/\/abs\.twimg\.com\/responsive-web\/client-web\/[^"'\\\s]+\.js/g) ?? [])];
  urls.sort((a, b) => scriptRank(a) - scriptRank(b));
  let fetched = 0;
  for (const url of urls) {
    if (OPS.every((op) => ids.has(op)) || fetched >= 8) break;
    fetched += 1;
    const res = await fetch(url, {
      headers: { "user-agent": UA },
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!res?.ok) continue;
    harvest(await res.text(), ids);
  }
  queryCache = { at: Date.now(), ids };
  const entryUrls = [...new Set(html.match(/https:\/\/abs\.twimg\.com\/x-web\/x-web\/entry-client[^"'\\\s]+\.js/g) ?? [])];
  const assetUrls = new Set<string>();
  for (const entryUrl of entryUrls) {
    const entryRes = await fetch(entryUrl, {
      headers: { "user-agent": UA },
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!entryRes?.ok) continue;
    const entryText = await entryRes.text();
    harvest(entryText, ids);
    harvestRelay(entryText, ids);
    const base = entryUrl.slice(0, entryUrl.lastIndexOf("/") + 1);
    for (const match of entryText.matchAll(/assets\/[A-Za-z0-9._-]+\.js/g)) assetUrls.add(base + match[0]);
  }
  await Promise.all(
    [...assetUrls].slice(0, 15).map(async (url) => {
      const assetRes = await fetch(url, {
        headers: { "user-agent": UA },
        signal: AbortSignal.timeout(20_000),
      }).catch(() => null);
      if (!assetRes?.ok) return;
      const assetText = await assetRes.text();
      harvest(assetText, ids);
      harvestRelay(assetText, ids);
    }),
  );
  queryCache = { at: Date.now(), ids };
  if (!ids.has("UserByScreenName")) throw new Error("query-ids");
}


async function discoverOpFromPage(op: OperationName, pageUrl: string): Promise<string | null> {
  try {
    const res = await fetch(pageUrl, {
      headers: { "user-agent": UA, accept: "text/html" },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const ids = new Map<string, string>();
    harvest(html, ids);
    if (ids.has(op)) {
      const found = ids.get(op)!;
      if (queryCache && !queryCache.ids.has(op)) queryCache.ids.set(op, found);
      return found;
    }
    const urls = [...new Set(html.match(/https:\/\/abs\.twimg\.com\/responsive-web\/client-web\/[^"'\\\s]+\.js/g) ?? [])];
    urls.sort((a, b) => scriptRank(a) - scriptRank(b));
    for (const url of urls.slice(0, 6)) {
      const jsRes = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(12_000) }).catch(() => null);
      if (!jsRes?.ok) continue;
      harvest(await jsRes.text(), ids);
      if (ids.has(op)) {
        const found = ids.get(op)!;
        if (queryCache && !queryCache.ids.has(op)) queryCache.ids.set(op, found);
        return found;
      }
    }
  } catch {
    // Non-fatal: never break primary visibility checks
  }
  return null;
}

async function resolveQueryId(op: OperationName): Promise<string> {
  const fresh = queryCache && Date.now() - queryCache.at < QUERY_TTL_MS && queryCache.ids.has(op);
  if (!fresh) await discoverQueryIds();
  let id = queryCache?.ids.get(op);
  if (!id) {
    const pageByOp: Record<OperationName, string> = {
      UserByScreenName: "https://x.com/X",
      UserTweets: "https://x.com/X",
      UserTweetsAndReplies: "https://x.com/X/with_replies",
      SearchTimeline: "https://x.com/search?q=hello&src=typed_query&f=live",
      TweetDetail: "https://x.com/X/status/20",
    };
    id = (await discoverOpFromPage(op, pageByOp[op])) ?? undefined;
  }
  if (!id) throw new Error(`query-id ${op}`);
  return id;
}

function missingFeatures(json: unknown): string[] {
  const errors = asRecord(json)?.errors;
  if (!Array.isArray(errors)) return [];
  const names: string[] = [];
  for (const item of errors) {
    const message = String(asRecord(item)?.message ?? "");
    const match = message.match(/cannot be null:\s*([^.]+)/i);
    if (!match?.[1]) continue;
    for (const part of match[1].split(",")) {
      const name = part.trim();
      if (name) names.push(name);
    }
  }
  return names;
}

async function gql(op: OperationName, variables: Record<string, unknown>, idRetry = 0, featureRetry = 0): Promise<unknown> {
  const id = await resolveQueryId(op);
  const url = new URL(`https://x.com/i/api/graphql/${id}/${op}`);
  url.searchParams.set("variables", JSON.stringify(variables));
  const useObserver = hasObserverSession();
  if (useObserver) {
    url.searchParams.set("features", JSON.stringify(featureState));
    if (op === "TweetDetail" || op === "UserTweets" || op === "UserTweetsAndReplies") {
      url.searchParams.set("fieldToggles", JSON.stringify(FIELD_TOGGLES));
    }
  }
  let token = useObserver ? "" : await guestToken();
  const activeHeaders = () => (useObserver ? observerHeaders() : guestHeaders(token));
  let res = await fetch(url, { headers: activeHeaders(), signal: AbortSignal.timeout(15_000) });
  if (!useObserver && (res.status === 401 || res.status === 403)) {
    token = await guestToken(true);
    res = await fetch(url, { headers: activeHeaders(), signal: AbortSignal.timeout(15_000) });
  }
  if (useObserver && !res.ok) {
    console.warn(`[x-visibility] gql ${op} HTTP ${res.status} (observer session)`);
  }
  const json = (await res.json().catch(() => null)) as unknown;
  if (res.status === 404 && idRetry < 1) {
    queryCache?.ids.delete(op);
    queryCache = null;
    return gql(op, variables, idRetry + 1, featureRetry);
  }
  let currentRes = res;
  let current = json;
  const variablesState = { ...variables };
  for (let attempt = 0; attempt < 6; attempt++) {
    const errors = Array.isArray(asRecord(current)?.errors) ? (asRecord(current)?.errors as unknown[]) : [];
    const path = asRecord(errors[0])?.path;
    const missing = Array.isArray(path) ? String(path[path.length - 1] ?? "") : "";
    if (currentRes.status !== 422 || !missing || Object.hasOwn(variablesState, missing)) break;
    variablesState[missing] = false;
    const retryUrl = new URL(`https://x.com/i/api/graphql/${id}/${op}`);
    retryUrl.searchParams.set("variables", JSON.stringify(variablesState));
    currentRes = await fetch(retryUrl, { headers: activeHeaders(), signal: AbortSignal.timeout(15_000) });
    current = (await currentRes.json().catch(() => null)) as unknown;
  }
  const gap = missingFeatures(current);
  if (gap.length && featureRetry < 2) {
    let added = false;
    for (const name of gap) {
      if (featureState[name] == null) {
        featureState[name] = false;
        added = true;
      }
    }
    if (added) return gql(op, variablesState, idRetry, featureRetry + 1);
  }
  if (!currentRes.ok && current == null) throw new Error(`gql ${op}`);
  return current;
}

async function safeCall<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

function pageHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "user-agent": UA,
    accept: "text/html,application/xhtml+xml",
    referer: "https://x.com/",
  };
  if (hasObserverSession()) {
    const secrets = observerSecrets();
    headers.cookie = secrets?.ct0
      ? `auth_token=${secrets.authToken}; ct0=${secrets.ct0}`
      : `auth_token=${secrets?.authToken ?? ""}`;
  }
  return headers;
}

async function fetchHtml(url: string): Promise<string | null> {
  const res = await fetch(url, {
    headers: pageHeaders(),
    signal: AbortSignal.timeout(15_000),
    redirect: "follow",
  });
  if (!res.ok) return null;
  return res.text();
}

export type CheckVisibilityInput = string | { handle: string; xUserId?: string; userToken?: string };

export async function checkAccountVisibility(input: CheckVisibilityInput): Promise<VisibilityReport> {
  const rawHandle = typeof input === "string" ? input : input.handle;
  const xUserId = typeof input === "string" ? undefined : input.xUserId;
  const userToken = typeof input === "string" ? undefined : input.userToken;
  const clean = rawHandle.replace(/^@/, "").trim();
  const cacheKey = (userToken && xUserId ? "self:" : "public:") + clean.toLowerCase();

  const cached = resultCache.get(cacheKey);
  if (cached && Date.now() - cached.at < RESULT_CACHE_TTL_MS) {
    return cached.report;
  }

  const useObserver = hasObserverSession();

  try {
    const userJson = await gql("UserByScreenName", {
      screen_name: clean,
      screenName: clean,
      withSafetyModeUserFields: true,
      withIdentity: true,
    });
    const user = parseUser(userJson, clean);
    if (user.state !== "public") return buildVisibilityReport({ handle: clean, user });

    const [suggestionJson, timeline, searchJson] = await Promise.all([
      safeCall(async () => {
        const url = `https://x.com/i/api/1.1/search/typeahead.json?src=search_box&result_type=users&q=${encodeURIComponent(clean)}`;
        if (useObserver) {
          const res = await fetch(url, { headers: observerHeaders(), signal: AbortSignal.timeout(12_000) });
          if (!res.ok) console.warn(`[x-visibility] typeahead HTTP ${res.status}`);
          return res.json().catch(() => null);
        }
        const load = (token: string) =>
          fetch(url, { headers: guestHeaders(token), signal: AbortSignal.timeout(12_000) });
        let res = await load(await guestToken());
        if (res.status === 401 || res.status === 403) res = await load(await guestToken(true));
        return res.json().catch(() => null);
      }),
      safeCall(async () => {
        const variables = {
          userId: user.id,
          count: 20,
          includePromotedContent: false,
          withQuickPromoteEligibilityTweetFields: true,
          withVoice: true,
          withV2Timeline: true,
        };
        const withReplies = await safeCall(() => gql("UserTweetsAndReplies", variables));
        const parsedReplies = withReplies ? parseTimelineTweets(withReplies, user.id) : null;
        if (parsedReplies) return parsedReplies;
        const posts = await gql("UserTweets", variables);
        return parseTimelineTweets(posts, user.id);
      }),
      safeCall(() =>
        gql("SearchTimeline", {
          rawQuery: `from:${clean}`,
          count: 20,
          querySource: "typed_query",
          product: "Latest",
        }),
      ),
    ]);

    const suggestion = suggestionJson ? parseSuggestion(suggestionJson, user.id, user.handle) : "unknown";
    let resolvedTimeline = timeline;
    if (!resolvedTimeline && userToken && xUserId) {
      resolvedTimeline = await fetchOfficialTimelineSamples(userToken, xUserId);
    }
    let originals = resolvedTimeline ? resolvedTimeline.originals : null;
    let replySamples: ReplySample[] | null = null;
    if (resolvedTimeline) {
      replySamples = [];
      for (const reply of resolvedTimeline.replies) {
        const detail = await safeCall(() =>
          gql("TweetDetail", {
            focalTweetId: reply.parentId,
            referrer: "tweet",
            with_rux_injections: false,
            rankingMode: "Relevance",
            includePromotedContent: false,
            withCommunity: true,
            withQuickPromoteEligibilityTweetFields: true,
            withBirdwatchNotes: true,
            withVoice: true,
            withV2Timeline: true,
          }),
        );
        if (detail) {
          replySamples.push(classifyReply(detail, reply.id));
          continue;
        }
        const threadHtml = await safeCall(() =>
          fetchHtml(`https://x.com/i/status/${encodeURIComponent(reply.parentId)}`),
        );
        replySamples.push(threadHtml ? classifyReplyFromHtml(threadHtml, reply.id) : "error");
      }
    } else {
      const profileHtml = await safeCall(async () => {
        const res = await fetch(`https://x.com/${encodeURIComponent(user.handle)}`, {
          headers: { "user-agent": UA, accept: "text/html" },
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) return null;
        return res.text();
      });
      if (profileHtml) {
        originals = parseVisibleStatusIds(profileHtml);
        replySamples = [];
      }
    }

    let searchIds = searchJson ? parseSearchIds(searchJson, user.id) : null;
    if (searchIds == null) {
      const searchHtml = await safeCall(() =>
        fetchHtml(
          `https://x.com/search?q=${encodeURIComponent(`from:${user.handle}`)}&src=typed_query&f=live`,
        ),
      );
      if (searchHtml && !isXLoginWall(searchHtml)) {
        searchIds = parseVisibleStatusIds(searchHtml);
      }
    }

    const report = buildVisibilityReport({
      handle: user.handle,
      user,
      suggestion,
      originals,
      searchIds,
      replySamples,
    });
    const probeSource = useObserver ? "observer_ui" : "guest";
    report.checks = report.checks.map((chk) => {
      if (chk.key === "exists") {
        return { ...chk, source: useObserver ? "observer_ui" : "guest", confidence: "high" };
      }
      if (useObserver && chk.key === "search_suggestion" && chk.status === "unknown") {
        return {
          ...chk,
          source: "none",
          confidence: "none",
          detail: "Endpoint saran pencarian dilindungi anti-bot dinamis X (x-client-transaction-id), sehingga tidak dapat dipastikan.",
        };
      }
      if (!useObserver && chk.status === "unknown") {
        return {
          ...chk,
          source: "none",
          confidence: "none",
          detail: chk.detail.includes("ditutup X") || chk.detail.includes("menolak")
            ? "Mode pengamat (Observer Session) belum diaktifkan di server, dan tampilan tamu dibatasi oleh X."
            : chk.detail,
        };
      }
      return {
        ...chk,
        source: chk.status === "unknown" ? "none" : probeSource,
        confidence: chk.status === "unknown" ? "none" : "medium",
      };
    });
    const unknownCount = report.checks.filter((chk) => chk.status === "unknown").length;
    if (unknownCount < 3) {
      resultCache.set(cacheKey, { at: Date.now(), report });
    }
    return report;
  } catch {
    return buildVisibilityReport({ handle: clean, user: { state: "error", handle: clean } });
  }
}
