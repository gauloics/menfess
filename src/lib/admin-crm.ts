export interface RawUserAccount {
  id: string;
  credits: number;
  profileTelegramChatId?: bigint | null;
  createdAt: Date;
}

export interface RawSenderIdentity {
  id: string;
  channel: "x" | "telegram";
  handle?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
  platformSubject?: string | null;
  bannedAt?: Date | null;
  banReason?: string | null;
  createdAt: Date;
}

export interface UserCrmStats {
  submissions_count: number;
  trakteer_orders_count: number;
  trakteer_credits_received: number;
  last_activity_at: Date;
}

export interface FormattedUserCrmItem {
  account_id: string;
  credits: number;
  created_at: Date;
  telegram_chat_linked: boolean;
  identities: Array<{
    id: string;
    channel: "x" | "telegram";
    handle: string | null;
    display_name: string | null;
    avatar_url: string | null;
    platform_subject: string | null;
    banned_at: Date | null;
    ban_reason: string | null;
    has_credentials: boolean;
    created_at: Date;
  }>;
  unfollow_subscription: {
    is_active: boolean;
    channel: string | null;
  };
  stats: UserCrmStats;
  is_banned: boolean;
  ban_reason: string | null;
}

export function calculatePagination(total: number, page: number, limit: number) {
  const safePage = Math.max(1, Math.floor(page || 1));
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit || 25)));
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  const offset = (safePage - 1) * safeLimit;
  const start = total === 0 ? 0 : offset + 1;
  const end = Math.min(offset + safeLimit, total);

  return {
    page: safePage,
    limit: safeLimit,
    totalPages,
    offset,
    start,
    end,
  };
}

export function formatUserCrmItem(
  account: RawUserAccount,
  senders: RawSenderIdentity[],
  notifMap: Map<string, { channel: string }>,
  credMap: Map<string, { xUsername?: string | null }>,
  subMap: Map<string, { count: number | bigint; lastSubmission: Date | null }>,
  tip?: { count: number | bigint; totalCredits: number },
): FormattedUserCrmItem {
  let isBanned = false;
  let banReason: string | null = null;
  let unfollowActive = false;
  let unfollowChannel: string | null = null;
  let totalSubmissions = 0;
  let latestActivity: Date = account.createdAt;

  const identities = senders.map((s) => {
    if (s.bannedAt) {
      isBanned = true;
      banReason = s.banReason ?? "Banned";
    }
    const notif = notifMap.get(s.id);
    if (notif && notif.channel !== "none") {
      unfollowActive = true;
      unfollowChannel = notif.channel;
    }
    const cred = credMap.get(s.id);
    const subInfo = subMap.get(s.id);
    if (subInfo) {
      totalSubmissions += Number(subInfo.count);
      if (subInfo.lastSubmission && new Date(subInfo.lastSubmission) > latestActivity) {
        latestActivity = new Date(subInfo.lastSubmission);
      }
    }

    return {
      id: s.id,
      channel: s.channel,
      handle: s.handle ?? null,
      display_name: s.displayName ?? null,
      avatar_url: s.avatarUrl ?? null,
      platform_subject: s.platformSubject ?? null,
      banned_at: s.bannedAt ?? null,
      ban_reason: s.banReason ?? null,
      has_credentials: Boolean(cred),
      created_at: s.createdAt,
    };
  });

  return {
    account_id: account.id,
    credits: account.credits,
    created_at: account.createdAt,
    telegram_chat_linked: Boolean(account.profileTelegramChatId),
    identities,
    unfollow_subscription: {
      is_active: unfollowActive,
      channel: unfollowChannel,
    },
    stats: {
      submissions_count: totalSubmissions,
      trakteer_orders_count: Number(tip?.count ?? 0),
      trakteer_credits_received: Number(tip?.totalCredits ?? 0),
      last_activity_at: latestActivity,
    },
    is_banned: isBanned,
    ban_reason: banReason,
  };
}
