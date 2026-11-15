import { $, esc, api, formatTime, showToast, showModal, hideModal } from "./admin-common.js";

let usersPage = 1;
const usersLimit = 25;
let usersTotal = 0;
let usersTotalPages = 1;
let usersSearchDebounce = null;
let currentTargetAccountId = null;

export async function loadUsersStats() {
  const { res, data } = await api("/v1/admin/users/stats");
  if (!res.ok) return;

  const stats = data.stats || {};
  if ($("stat-total-users")) $("stat-total-users").textContent = (stats.total_accounts ?? 0).toLocaleString("id-ID");
  if ($("stat-active-users")) $("stat-active-users").textContent = (stats.active_users_7d ?? 0).toLocaleString("id-ID");
  if ($("stat-unfoll-subs")) $("stat-unfoll-subs").textContent = (stats.unfollow_subscribers ?? 0).toLocaleString("id-ID");
  if ($("stat-circulating-credits")) $("stat-circulating-credits").textContent = (stats.circulating_credits ?? 0).toLocaleString("id-ID");
  if ($("stat-total-submissions")) $("stat-total-submissions").textContent = (stats.total_submissions ?? 0).toLocaleString("id-ID");
}

export function renderIdentities(identities = [], tgChatLinked = false) {
  if (!identities.length) {
    return tgChatLinked
      ? '<span class="chip chip-tg">✈️ Chat Tertaut (Tanpa Profil)</span>'
      : '<span class="meta">(Tanpa identitas tersambung)</span>';
  }

  return identities
    .map((id) => {
      const channelIcon = id.channel === "x" ? "𝕏" : "✈️";
      const channelChip = id.channel === "x" ? "chip-x" : "chip-tg";
      const handleStr = id.handle ? `@${esc(id.handle.replace(/^@/, ""))}` : "";
      const nameStr = id.display_name ? esc(id.display_name) : handleStr || "Pengguna";
      const avatarHtml = id.avatar_url
        ? `<img src="${esc(id.avatar_url)}" alt="" style="width: 28px; height: 28px; border-radius: 50%; object-fit: cover; border: 1px solid rgba(255,255,255,0.15);" onerror="this.style.display='none'" />`
        : `<div style="width: 28px; height: 28px; border-radius: 50%; background: rgba(255,255,255,0.08); display: flex; align-items: center; justify-content: center; font-size: 0.8rem;">${channelIcon}</div>`;

      const subjectBadge = id.platform_subject
        ? `<span class="mono" style="font-size: 0.72rem; color: var(--muted); background: rgba(255,255,255,0.04); padding: 0.1rem 0.35rem; border-radius: 4px;" title="Platform User ID">ID: ${esc(id.platform_subject)}</span>`
        : "";

      return `
        <div style="display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.35rem;">
          ${avatarHtml}
          <div style="min-width: 0;">
            <div style="display: flex; align-items: center; gap: 0.35rem; flex-wrap: wrap;">
              <span class="chip ${channelChip}" style="font-size: 0.7rem; padding: 0.1rem 0.35rem;">${channelIcon} ${esc(id.channel)}</span>
              <strong style="font-size: 0.85rem; color: var(--ink);">${nameStr}</strong>
              ${handleStr && handleStr !== nameStr ? `<span class="meta" style="font-size: 0.78rem;">${handleStr}</span>` : ""}
              ${subjectBadge}
            </div>
          </div>
        </div>
      `;
    })
    .join("");
}

export function unfollowBadge(sub) {
  if (!sub || !sub.is_active) {
    return '<span class="badge" style="background: rgba(255,255,255,0.05); color: var(--muted); font-size: 0.75rem;">Belum Aktif</span>';
  }
  const channel = sub.channel === "telegram" ? "Telegram" : "DM X";
  return `<span class="badge badge-published" style="font-size: 0.75rem; background: rgba(16, 185, 129, 0.15); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.3);">🔔 Aktif (${esc(channel)})</span>`;
}

export async function loadUsers() {
  const tbody = $("users-tbody");
  const table = $("users-table");
  const empty = $("users-empty");
  if (!tbody || !table || !empty) return;

  empty.hidden = false;
  empty.textContent = "Memuat data pengguna...";
  table.hidden = true;

  const channel = $("users-channel-filter")?.value || "all";
  const unfollow = $("users-unfollow-filter")?.value || "all";
  const qStr = $("users-search")?.value.trim() || "";

  const q = new URLSearchParams({
    channel,
    unfollow,
    q: qStr,
    page: String(usersPage),
    limit: String(usersLimit),
  });

  const { res, data } = await api(`/v1/admin/users?${q}`);
  if (!res.ok) {
    empty.textContent = data.message || "Gagal memuat daftar pengguna.";
    return;
  }

  const list = data.users || [];
  usersTotal = data.total || 0;
  usersTotalPages = data.total_pages || 1;

  if (!list.length) {
    empty.textContent =
      qStr || channel !== "all" || unfollow !== "all"
        ? "Tidak ada pengguna yang cocok dengan kriteria pencarian/filter."
        : "Belum ada akun pengguna yang terdaftar di database.";
    if ($("users-meta")) $("users-meta").textContent = `Menampilkan 0 dari ${usersTotal} pengguna`;
    if ($("users-prev-btn")) $("users-prev-btn").disabled = usersPage <= 1;
    if ($("users-next-btn")) $("users-next-btn").disabled = true;
    return;
  }

  empty.hidden = true;
  table.hidden = false;

  tbody.innerHTML = list
    .map((u) => {
      const banBadge = u.is_banned
        ? `<span class="badge badge-failed" style="font-size: 0.72rem;" title="${esc(u.ban_reason || 'Banned')}">🚫 DIBAN</span>`
        : "";

      const firstIdentity = u.identities?.[0];
      const preferredTargetId = firstIdentity?.id || u.account_id;
      const preferredLabel = firstIdentity?.handle
        ? `@${firstIdentity.handle}`
        : firstIdentity?.display_name || u.account_id.slice(0, 8);

      return `
      <tr style="border-bottom: 1px solid rgba(255,255,255,0.06); vertical-align: middle; ${u.is_banned ? 'background: rgba(239, 68, 68, 0.05);' : ''}">
        <td style="padding: 0.65rem 0.75rem; max-width: 300px;">
          <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 0.5rem;">
            <div>
              ${renderIdentities(u.identities, u.telegram_chat_linked)}
              <div style="display: flex; align-items: center; gap: 0.4rem; margin-top: 0.25rem;">
                <span class="mono" style="font-size: 0.72rem; color: var(--muted);" title="Account UUID">${esc(u.account_id.slice(0, 13))}…</span>
                <button type="button" class="btn-sm ghost copy-id-btn" data-copy="${esc(u.account_id)}" style="font-size: 0.7rem; padding: 0.1rem 0.35rem; height: auto;" title="Salin UUID Akun">📋</button>
                ${banBadge}
              </div>
            </div>
          </div>
        </td>
        <td style="padding: 0.65rem 0.75rem; white-space: nowrap;">
          <div style="display: flex; align-items: center; gap: 0.4rem;">
            <strong style="font-size: 1.05rem; color: #fbbf24; font-family: var(--mono);">${(u.credits ?? 0).toLocaleString("id-ID")}</strong>
            <span class="meta" style="font-size: 0.75rem;">kredit</span>
          </div>
        </td>
        <td style="padding: 0.65rem 0.75rem; white-space: nowrap;">
          ${unfollowBadge(u.unfollow_subscription)}
        </td>
        <td style="padding: 0.65rem 0.75rem; font-size: 0.8rem;">
          <div><strong style="color: var(--ink);">${u.stats.submissions_count}</strong> <span class="meta">menfess</span></div>
          ${u.stats.trakteer_orders_count > 0 ? `<div class="meta" style="font-size: 0.75rem; color: #f59e0b;">☕ ${u.stats.trakteer_orders_count} tip (${u.stats.trakteer_credits_received} cr)</div>` : ""}
          <div class="meta" style="font-size: 0.72rem; margin-top: 0.15rem;" title="Terakhir aktif">${formatTime(u.stats.last_activity_at || u.created_at)}</div>
        </td>
        <td style="padding: 0.65rem 0.75rem; text-align: right; white-space: nowrap;">
          <div style="display: flex; gap: 0.35rem; justify-content: flex-end;">
            <button type="button" class="btn-ghost btn-sm quick-credit-btn" data-account-id="${esc(u.account_id)}" data-label="${esc(preferredLabel)}" style="font-size: 0.78rem; padding: 0.2rem 0.5rem;" title="Ubah Saldo Kredit">⚡ Kredit</button>
            ${u.is_banned
              ? `<button type="button" class="btn-ghost btn-sm unban-btn" data-account-id="${esc(u.account_id)}" style="font-size: 0.78rem; padding: 0.2rem 0.5rem; color: #10b981; border-color: rgba(16,185,129,0.3);" title="Buka Ban Pengguna">🛡️ Unban</button>`
              : `<button type="button" class="btn-ghost btn-sm ban-btn" data-account-id="${esc(u.account_id)}" data-label="${esc(preferredLabel)}" style="font-size: 0.78rem; padding: 0.2rem 0.5rem; color: #ef4444; border-color: rgba(239,68,68,0.3);" title="Ban Pengguna dari Platform">🚫 Ban</button>`
            }
          </div>
        </td>
      </tr>
      `;
    })
    .join("");

  const start = (usersPage - 1) * usersLimit + 1;
  const end = Math.min(usersPage * usersLimit, usersTotal);
  if ($("users-meta")) $("users-meta").textContent = `Menampilkan ${start}–${end} dari ${usersTotal} pengguna (Hal. ${usersPage}/${usersTotalPages})`;

  if ($("users-prev-btn")) $("users-prev-btn").disabled = usersPage <= 1;
  if ($("users-next-btn")) $("users-next-btn").disabled = usersPage >= usersTotalPages;
}

export function openQuickCreditModal(accountId, label) {
  currentTargetAccountId = accountId;
  const targetInfo = $("quick-credit-target-info");
  if (targetInfo) {
    targetInfo.innerHTML = `Akun: <strong>${esc(label)}</strong> <code class="mono" style="font-size: 0.75rem; color: var(--muted);">(${esc(accountId.slice(0, 10))}…)</code>`;
  }
  const deltaInput = $("quick-credit-delta");
  if (deltaInput) deltaInput.value = "10";
  const msg = $("quick-credit-msg");
  if (msg) msg.textContent = "";

  showModal("quick-credit-pop");
}

export function initUsersModule() {
  const usersBtn = $("admin-users-btn");
  const usersPop = $("admin-users-pop");
  const closeBtn = $("admin-users-close");
  const refreshBtn = $("users-refresh-btn");
  const channelFilter = $("users-channel-filter");
  const unfollowFilter = $("users-unfollow-filter");
  const searchInput = $("users-search");
  const prevBtn = $("users-prev-btn");
  const nextBtn = $("users-next-btn");

  const openUsers = () => {
    showModal("admin-users-pop");
    usersPage = 1;
    loadUsersStats();
    loadUsers();
  };

  if (usersBtn) usersBtn.onclick = openUsers;
  if (closeBtn) closeBtn.onclick = () => hideModal("admin-users-pop");
  if (refreshBtn) {
    refreshBtn.onclick = () => {
      loadUsersStats();
      loadUsers();
    };
  }

  if (channelFilter) {
    channelFilter.onchange = () => {
      usersPage = 1;
      loadUsers();
    };
  }

  if (unfollowFilter) {
    unfollowFilter.onchange = () => {
      usersPage = 1;
      loadUsers();
    };
  }

  if (searchInput) {
    searchInput.oninput = () => {
      clearTimeout(usersSearchDebounce);
      usersSearchDebounce = setTimeout(() => {
        usersPage = 1;
        loadUsers();
      }, 350);
    };
  }

  if (prevBtn) {
    prevBtn.onclick = () => {
      if (usersPage > 1) {
        usersPage--;
        loadUsers();
      }
    };
  }

  if (nextBtn) {
    nextBtn.onclick = () => {
      if (usersPage < usersTotalPages) {
        usersPage++;
        loadUsers();
      }
    };
  }

  // Handle table row button events (Quick credit, Ban, Unban, Copy UUID)
  const tbody = $("users-tbody");
  if (tbody) {
    tbody.onclick = async (e) => {
      const target = e.target.closest("button");
      if (!target) return;

      // Copy UUID
      const copyVal = target.getAttribute("data-copy");
      if (copyVal) {
        navigator.clipboard?.writeText(copyVal).then(() => {
          showToast("UUID akun disalin ke clipboard.", true);
        });
        return;
      }

      // Quick Credit
      if (target.classList.contains("quick-credit-btn")) {
        const accId = target.getAttribute("data-account-id");
        const label = target.getAttribute("data-label") || accId;
        openQuickCreditModal(accId, label);
        return;
      }

      // Ban
      if (target.classList.contains("ban-btn")) {
        const accId = target.getAttribute("data-account-id");
        const label = target.getAttribute("data-label") || accId;
        const confirmBan = confirm(`Apakah Anda yakin ingin memblokir/ban akun ${label} dari seluruh platform?`);
        if (!confirmBan) return;

        const { res, data } = await api("/v1/admin/bans/platform", {
          method: "POST",
          body: JSON.stringify({ account_id: accId, reason: "Diblokir oleh admin melalui CRM" }),
        });

        if (res.ok) {
          showToast(`Akun ${label} berhasil diban.`, true);
          loadUsers();
        } else {
          showToast(data.message || "Gagal memblokir akun.", false);
        }
        return;
      }

      // Unban
      if (target.classList.contains("unban-btn")) {
        const accId = target.getAttribute("data-account-id");
        const { res, data } = await api("/v1/admin/bans/platform/unban", {
          method: "POST",
          body: JSON.stringify({ account_id: accId }),
        });

        if (res.ok) {
          showToast("Status ban berhasil dicabut.", true);
          loadUsers();
        } else {
          showToast(data.message || "Gagal membuka ban akun.", false);
        }
        return;
      }
    };
  }

  // Quick Credit Modal Actions
  const quickCreditClose = $("quick-credit-close");
  if (quickCreditClose) quickCreditClose.onclick = () => hideModal("quick-credit-pop");

  const deltaButtons = document.querySelectorAll(".quick-delta-btn");
  deltaButtons.forEach((btn) => {
    btn.onclick = () => {
      const deltaVal = btn.getAttribute("data-delta");
      const deltaInput = $("quick-credit-delta");
      if (deltaInput && deltaVal) deltaInput.value = deltaVal;
    };
  });

  const quickCreditSubmit = $("quick-credit-submit");
  if (quickCreditSubmit) {
    quickCreditSubmit.onclick = async () => {
      if (!currentTargetAccountId) return;
      const deltaInput = $("quick-credit-delta");
      const delta = Number(deltaInput?.value || 0);
      const msg = $("quick-credit-msg");

      if (isNaN(delta) || delta === 0) {
        if (msg) msg.textContent = "Masukkan jumlah delta kredit yang valid (bukan 0).";
        return;
      }

      quickCreditSubmit.disabled = true;
      try {
        const { res, data } = await api("/v1/admin/accounts/credit", {
          method: "POST",
          body: JSON.stringify({ account_id: currentTargetAccountId, delta }),
        });

        if (res.ok) {
          showToast(`Saldo berhasil diubah: ${data.credits} kredit sekarang.`, true);
          hideModal("quick-credit-pop");
          loadUsersStats();
          loadUsers();
        } else {
          if (msg) msg.textContent = data.message || "Gagal mengubah kredit.";
        }
      } finally {
        quickCreditSubmit.disabled = false;
      }
    };
  }
}
