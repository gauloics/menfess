import {
  bigint,
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const byteaCol = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const baseStatus = pgEnum("base_status", ["draft", "active", "paused", "disabled"]);
export const xTokenStatus = pgEnum("x_token_status", [
  "missing",
  "valid",
  "expired",
  "revoked",
  "mismatch",
]);
export const telegramStatus = pgEnum("telegram_status", ["missing", "ok", "webhook_fail"]);
export const senderChannel = pgEnum("sender_channel", ["x", "telegram"]);
export const submissionStatus = pgEnum("submission_status", [
  "received",
  "rejected",
  "queued",
  "publishing",
  "published",
  "failed",
  "cancelled",
  "deleted",
]);
export const filterScope = pgEnum("filter_scope", ["global", "base"]);
export const filterKind = pgEnum("filter_kind", ["word", "pattern"]);
export const sessionKind = pgEnum("session_kind", ["admin", "sender"]);

export const admins = pgTable("admins", {
  id: uuid("id").primaryKey(),
  xUserId: text("x_user_id").unique(),
  xUsername: text("x_username"),
  telegramUserId: bigint("telegram_user_id", { mode: "bigint" }).unique(),
  displayName: text("display_name").notNull(),
  xAccessTokenEnc: byteaCol("x_access_token_enc"),
  xRefreshTokenEnc: byteaCol("x_refresh_token_enc"),
  xTokenExpiresAt: timestamp("x_token_expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const bases = pgTable("bases", {
  id: uuid("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  slugLockedAt: timestamp("slug_locked_at", { withTimezone: true }),
  name: text("name").notNull(),
  tagline: text("tagline"),
  handleX: text("handle_x").notNull(),
  xUserId: text("x_user_id"),
  xUsername: text("x_username"),
  rulesText: text("rules_text").notNull().default(""),
  status: baseStatus("status").notNull().default("draft"),
  isListed: boolean("is_listed").notNull().default(false),
  killSwitch: boolean("kill_switch").notNull().default(false),
  autoPublish: boolean("auto_publish").notNull().default(false),
  activitySubscriptionId: text("activity_subscription_id"),
  minIntervalSec: integer("min_interval_sec").notNull().default(45),
  maxPerHour: integer("max_per_hour").notNull().default(40),
  maxPerDay: integer("max_per_day").notNull().default(300),
  quotaPerSenderHour: integer("quota_per_sender_hour").notNull().default(3),
  quotaPerSenderDay: integer("quota_per_sender_day").notNull().default(8),
  rejectUrls: boolean("reject_urls").notNull().default(true),
  minChars: integer("min_chars").notNull().default(10),
  maxChars: integer("max_chars").notNull().default(250),
  prefix: text("prefix").notNull().default(""),
  suffix: text("suffix").notNull().default(""),
  maxMentions: integer("max_mentions").notNull().default(2),
  maxHashtags: integer("max_hashtags").notNull().default(3),
  duplicateWindowHours: integer("duplicate_window_hours").notNull().default(48),
  collapseWhitespace: boolean("collapse_whitespace").notNull().default(true),
  telegramBotUsername: text("telegram_bot_username"),
  telegramBotUserId: bigint("telegram_bot_user_id", { mode: "bigint" }),
  lastPublishedAt: timestamp("last_published_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const followChecks = pgTable(
  "follow_checks",
  {
    baseId: uuid("base_id")
      .notNull()
      .references(() => bases.id, { onDelete: "cascade" }),
    xUserId: text("x_user_id").notNull(),
    follows: boolean("follows").notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.baseId, t.xUserId] })],
);

export const baseCredentials = pgTable("base_credentials", {
  baseId: uuid("base_id")
    .primaryKey()
    .references(() => bases.id, { onDelete: "cascade" }),
  xTokenStatus: xTokenStatus("x_token_status").notNull().default("missing"),
  xAccessTokenEnc: byteaCol("x_access_token_enc"),
  xRefreshTokenEnc: byteaCol("x_refresh_token_enc"),
  xTokenExpiresAt: timestamp("x_token_expires_at", { withTimezone: true }),
  xConnectedAt: timestamp("x_connected_at", { withTimezone: true }),
  telegramStatus: telegramStatus("telegram_status").notNull().default("missing"),
  telegramBotTokenEnc: byteaCol("telegram_bot_token_enc"),
  telegramWebhookSecret: text("telegram_webhook_secret"),
  telegramConnectedAt: timestamp("telegram_connected_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const filterRules = pgTable(
  "filter_rules",
  {
    id: uuid("id").primaryKey(),
    scope: filterScope("scope").notNull(),
    baseId: uuid("base_id").references(() => bases.id, { onDelete: "cascade" }),
    kind: filterKind("kind").notNull(),
    value: text("value").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("filter_rules_lookup_idx").on(t.baseId, t.enabled)],
);

export const platformSettings = pgTable("platform_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const accounts = pgTable("accounts", {
  id: uuid("id").primaryKey(),
  credits: integer("credits").notNull().default(0),
  points: integer("points").notNull().default(0),
  profileTelegramChatId: bigint("profile_telegram_chat_id", { mode: "bigint" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const currencyTransactions = pgTable(
  "currency_transactions",
  {
    id: uuid("id").primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    currency: text("currency").notNull(), // 'credit' | 'point'
    amount: integer("amount").notNull(),
    action: text("action").notNull(), // 'menfess_submit' | 'menfess_reward' | 'convert_exchange' | 'unfollow_charge' | 'admin_adjust'
    referenceId: text("reference_id"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("currency_tx_account_idx").on(t.accountId)],
);

export const accountDetaches = pgTable("account_detaches", {
  id: uuid("id").primaryKey(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  executeAt: timestamp("execute_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const senders = pgTable("senders", {
  id: uuid("id").primaryKey(),
  channel: senderChannel("channel").notNull(),
  subjectHash: byteaCol("subject_hash").notNull(),
  accountId: uuid("account_id").references(() => accounts.id),
  platformSubject: text("platform_subject"),
  displayName: text("display_name"),
  handle: text("handle"),
  avatarUrl: text("avatar_url"),
  bio: text("bio"),
  bannedAt: timestamp("banned_at", { withTimezone: true }),
  banReason: text("ban_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const senderXCredentials = pgTable(
  "sender_x_credentials",
  {
    senderId: uuid("sender_id")
      .primaryKey()
      .references(() => senders.id, { onDelete: "cascade" }),
    xUserId: text("x_user_id").notNull(),
    xUsername: text("x_username"),
    xAccessTokenEnc: byteaCol("x_access_token_enc").notNull(),
    xRefreshTokenEnc: byteaCol("x_refresh_token_enc"),
    xTokenExpiresAt: timestamp("x_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sender_x_credentials_user_id_idx").on(t.xUserId)],
);

export const instantDetachRequests = pgTable(
  "instant_detach_requests",
  {
    id: uuid("id").primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    initiatorSenderId: uuid("initiator_sender_id")
      .notNull()
      .references(() => senders.id, { onDelete: "cascade" }),
    leavingSenderId: uuid("leaving_sender_id")
      .notNull()
      .references(() => senders.id, { onDelete: "cascade" }),
    targetChannel: text("target_channel").notNull(),
    status: text("status").notNull().default("pending"),
    telegramChatId: bigint("telegram_chat_id", { mode: "bigint" }),
    telegramMessageId: integer("telegram_message_id"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("instant_detach_account_status_idx").on(t.accountId, t.status)],
);

export const linkCodes = pgTable("link_codes", {
  code: text("code").primaryKey(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const payCodes = pgTable("pay_codes", {
  code: text("code").primaryKey(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const trakteerOrders = pgTable("trakteer_orders", {
  orderId: text("order_id").primaryKey(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id),
  quantity: integer("quantity").notNull(),
  credits: integer("credits").notNull(),
  supportMessage: text("support_message"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const senderBaseBans = pgTable(
  "sender_base_bans",
  {
    senderId: uuid("sender_id")
      .notNull()
      .references(() => senders.id, { onDelete: "cascade" }),
    baseId: uuid("base_id")
      .notNull()
      .references(() => bases.id, { onDelete: "cascade" }),
    bannedAt: timestamp("banned_at", { withTimezone: true }).notNull().defaultNow(),
    reason: text("reason"),
  },
  (t) => [primaryKey({ columns: [t.senderId, t.baseId] })],
);

export const submissions = pgTable(
  "submissions",
  {
    id: uuid("id").primaryKey(),
    baseId: uuid("base_id")
      .notNull()
      .references(() => bases.id),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => senders.id),
    body: text("body").notNull(),
    bodyNorm: text("body_norm").notNull(),
    bodyHash: byteaCol("body_hash").notNull(),
    status: submissionStatus("status").notNull().default("received"),
    errorCode: text("error_code"),
    errorDetail: text("error_detail"),
    xPostId: text("x_post_id").unique(),
    adminChatId: bigint("admin_chat_id", { mode: "bigint" }),
    adminMessageId: integer("admin_message_id"),
    retryCount: integer("retry_count").notNull().default(0),
    publishingAt: timestamp("publishing_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("submissions_sender_lookup_idx").on(t.senderId, t.createdAt),
  ],
);

export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey(),
  kind: sessionKind("kind").notNull(),
  tokenHash: byteaCol("token_hash").notNull().unique(),
  adminId: uuid("admin_id").references(() => admins.id, { onDelete: "cascade" }),
  senderId: uuid("sender_id").references(() => senders.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const oauthStates = pgTable("oauth_states", {
  id: uuid("id").primaryKey(),
  purpose: text("purpose").notNull(),
  state: text("state").notNull().unique(),
  codeVerifier: text("code_verifier").notNull(),
  returnTo: text("return_to"),
  baseId: uuid("base_id").references(() => bases.id, { onDelete: "cascade" }),
  senderId: uuid("sender_id").references(() => senders.id, { onDelete: "cascade" }),
  telegramMessageId: integer("telegram_message_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const adminAuditLog = pgTable("admin_audit_log", {
  id: uuid("id").primaryKey(),
  adminId: uuid("admin_id").references(() => admins.id),
  baseId: uuid("base_id").references(() => bases.id),
  action: text("action").notNull(),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: uuid("id").primaryKey(),
    source: text("source").notNull(),
    eventType: text("event_type"),
    externalEventId: text("external_event_id"),
    payload: jsonb("payload").notNull().default({}),
    status: text("status").notNull().default("received"),
    error: text("error"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("webhook_events_source_created_idx").on(table.source, table.createdAt),
    index("webhook_events_external_id_idx").on(table.externalEventId),
    index("webhook_events_status_idx").on(table.status),
  ],
);

export const creatorMetricSnapshots = pgTable(
  "creator_metric_snapshots",
  {
    id: uuid("id").primaryKey(),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => senders.id, { onDelete: "cascade" }),
    xUserId: text("x_user_id").notNull(),
    followersCount: integer("followers_count").notNull().default(0),
    followingCount: integer("following_count").notNull().default(0),
    tweetCount: integer("tweet_count").notNull().default(0),
    listedCount: integer("listed_count").notNull().default(0),
    likeCount: integer("like_count").notNull().default(0),
    activeFollowerCount: integer("active_follower_count"),
    snapshotDate: date("snapshot_date").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("creator_metric_snapshots_sender_date_idx").on(t.senderId, t.snapshotDate),
    index("creator_metric_snapshots_user_idx").on(t.xUserId, t.snapshotDate),
  ],
);

export const apiUsage = pgTable(
  "api_usage",
  {
    id: uuid("id").primaryKey(),
    provider: text("provider").notNull(),
    operation: text("operation").notNull(),
    units: integer("units").notNull().default(0),
    unitMicros: integer("unit_micros").notNull().default(0),
    costMicros: integer("cost_micros").notNull().default(0),
    httpStatus: integer("http_status"),
    source: text("source"),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("api_usage_created_idx").on(t.createdAt),
    index("api_usage_operation_created_idx").on(t.operation, t.createdAt),
    index("api_usage_source_created_idx").on(t.source, t.createdAt),
  ],
);

export const creatorFollowerEvents = pgTable(
  "creator_follower_events",
  {
    id: uuid("id").primaryKey(),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => senders.id, { onDelete: "cascade" }),
    xUserId: text("x_user_id").notNull(),
    eventType: text("event_type").notNull(),
    targetUserId: text("target_user_id").notNull(),
    targetUsername: text("target_username"),
    targetDisplayName: text("target_display_name"),
    targetAvatarUrl: text("target_avatar_url"),
    isMutual: boolean("is_mutual").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("creator_follower_events_sender_idx").on(t.senderId, t.createdAt),
    index("creator_follower_events_target_idx").on(t.targetUserId),
  ],
);

export const creatorNotificationSettings = pgTable(
  "creator_notification_settings",
  {
    senderId: uuid("sender_id")
      .primaryKey()
      .references(() => senders.id, { onDelete: "cascade" }),
    channel: text("channel").notNull().default("none"),
    xDmOptinAt: timestamp("x_dm_optin_at", { withTimezone: true }),
    xDmVerified: boolean("x_dm_verified").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("creator_notif_channel_idx").on(t.channel)],
);

export const creatorAiPersonas = pgTable(
  "creator_ai_personas",
  {
    senderId: uuid("sender_id")
      .primaryKey()
      .references(() => senders.id, { onDelete: "cascade" }),
    xUserId: text("x_user_id").notNull(),
    bio: text("bio"),
    locationHint: text("location_hint"),
    personaSummary: jsonb("persona_summary"),
    styleCard: jsonb("style_card"),
    sampleTweets: jsonb("sample_tweets").$type<string[]>().default([]),
    status: text("status").notNull().default("ready"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("creator_ai_personas_expires_idx").on(t.expiresAt)],
);

export const creatorAiGenerations = pgTable(
  "creator_ai_generations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => senders.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    kind: text("kind").notNull().default("generate"),
    billing: text("billing").notNull(),
    pointsCost: integer("points_cost").notNull().default(0),
    status: text("status").notNull(),
    angles: jsonb("angles"),
    personaSnapshot: jsonb("persona_snapshot"),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("creator_ai_generations_sender_idempotency_idx").on(t.senderId, t.idempotencyKey),
    index("creator_ai_generations_sender_created_idx").on(t.senderId, t.createdAt),
  ],
);

export const saveabilityAudits = pgTable(
  "saveability_audits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => senders.id, { onDelete: "cascade" }),
    inputHash: text("input_hash").notNull(),
    inputText: text("input_text").notNull(),
    score: integer("score").notNull(),
    breakdown: jsonb("breakdown").notNull(),
    edits: jsonb("edits").notNull().default([]),
    warnings: jsonb("warnings").notNull().default([]),
    billing: text("billing").notNull(),
    pointsCost: integer("points_cost").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("saveability_audits_sender_idx").on(t.senderId, t.createdAt),
    index("saveability_audits_hash_idx").on(t.senderId, t.inputHash),
  ],
);
