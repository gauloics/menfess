// public/analytics.js - Unfollow tracker
(function () {
  "use strict";

  const tg = window.Telegram?.WebApp;
  if (tg?.initData) {
    tg.ready();
    tg.expand();
  }

  async function api(path, opts = {}) {
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (tg?.initData) {
      headers["X-Telegram-Init-Data"] = tg.initData;
    }
    const res = await fetch(path, {
      credentials: "include",
      ...opts,
      headers,
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  let currentUser = null;

  // DOM Elements
  const authSlot = document.getElementById("auth-slot");
  const profileCard = document.getElementById("profile-card");
  const profileAvatar = document.getElementById("profile-avatar");
  const profileName = document.getElementById("profile-name");
  const profileHandle = document.getElementById("profile-handle");
  const profileBio = document.getElementById("profile-bio");
  const profileXLink = document.getElementById("profile-x-link");
  const studioAuthWarn = document.getElementById("studio-auth-warn");
  const warnTitle = document.getElementById("warn-title");
  const warnDesc = document.getElementById("warn-desc");
  const warnActionBtn = document.getElementById("warn-action-btn");
  const studioContent = document.getElementById("studio-content");

  const syncBtn = document.getElementById("sync-btn");
  const syncIcon = document.getElementById("sync-icon");
  const syncText = document.getElementById("sync-text");

  const unfollowList = document.getElementById("unfollow-list");
  const unfollowSubBtn = document.getElementById("unfollow-sub-btn");

  const fallbackAvatar = "https://abs.twimg.com/sticky/default_profile_images/default_profile_bigger.png";

  function faceFrom(user) {
    const x = (user.identities || []).find((row) => row.channel === "x");
    const source = x || user.profile || {};
    return {
      name: source.name || "Profil",
      handle: source.handle || "",
      avatar: source.avatar_url || user.profile?.avatar_url || fallbackAvatar,
      bio: source.bio || user.profile?.bio || "",
    };
  }

  function renderAuthProfile(user) {
    if (!user) {
      if (profileCard) profileCard.hidden = true;
      authSlot.innerHTML = `
        <div class="user-box" style="margin-bottom: 1.25rem;">
          <span class="meta">Mode tamu — belum login</span>
        </div>
      `;
      return;
    }
    const face = faceFrom(user);
    authSlot.innerHTML = "";
    if (profileCard) profileCard.hidden = false;
    if (profileAvatar) {
      profileAvatar.src = face.avatar;
      profileAvatar.alt = face.name;
    }
    if (profileName) profileName.textContent = face.name;
    if (profileHandle) profileHandle.textContent = face.handle ? `@${face.handle.replace(/^@/, "")}` : "";
    if (profileBio) {
      profileBio.textContent = face.bio;
      profileBio.hidden = !face.bio;
    }
    if (profileXLink && face.handle) {
      profileXLink.href = `https://x.com/${encodeURIComponent(face.handle.replace(/^@/, ""))}`;
    }
  }

  document.getElementById("logout-btn")?.addEventListener("click", async () => {
    await api("/v1/auth/logout", { method: "POST" });
    window.location.reload();
  });

  function escapeHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Load User Info
  async function initAuth() {
    try {
      const { res, data } = await api("/v1/me");
      if (!res.ok || !data.ok) {
        showGuestState();
        return;
      }

      currentUser = data;
      // [TEMPORARY_ADMIN_GATE] Hapus blok ini saat tool siap dipublikasikan ke semua user
      isAdminUser = Boolean(data.is_admin);
      if (isAdminUser) {
        const nav = document.getElementById("studio-nav-tabs");
        if (nav) nav.hidden = false;
        document.querySelectorAll('.studio-tab-btn[data-tab="ideas"], .studio-tab-btn[data-tab="saveability"], .studio-tab-btn[data-tab="visibility"]').forEach((btn) => {
          btn.hidden = false;
        });
            } else {
        switchStudioTab("unfollow", false);
      }
      if (typeof data.credits === "number") {
        currentCredits = data.credits;
        refreshCreditDisplay();
      }
      renderAuthProfile(data);
      const visInput = document.getElementById("visibility-target-input");
      if (visInput && !visInput.value && data.profile?.handle) {
        visInput.value = String(data.profile.handle).replace(/^@/, "");
      }
      paintTelegramWarn(data);

      if (data.needs_x_link) {
        showNeedXLink();
        return;
      }

      if (!data.has_x) {
        showGuestState();
        return;
      }

      // User is authenticated with X!
      studioAuthWarn.hidden = true;
      studioContent.hidden = false;
      loadStudio();
    } catch (err) {
      console.error("Failed to load user:", err);
      showGuestState();
    }
  }

  function paintTelegramWarn(user) {
    const box = document.getElementById("profile-tg-warn");
    const link = document.getElementById("profile-tg-link");
    const desc = document.getElementById("profile-tg-desc");
    if (!box) return;
    if (!user || user.telegram_linked) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    if (user.telegram_bot_url && link) {
      link.href = user.telegram_bot_url;
      link.hidden = false;
      link.textContent = "Buka bot";
    } else if (desc) {
      desc.textContent = "Bot Telegram belum dipasang. Daftar unfollow tetap tersimpan di halaman ini.";
      if (link) link.hidden = true;
    }
  }

  const tgWebApp = window.Telegram?.WebApp;

  document.getElementById("profile-tg-link")?.addEventListener("click", (e) => {
    const url = currentUser?.telegram_bot_url;
    if (!url) return;
    const ibox = document.getElementById("profile-tg-input-box");
    if (ibox) ibox.hidden = false;
    const desc = document.getElementById("profile-tg-desc");
    if (desc) desc.textContent = "Bot dibuka. Salin kode 6-digit dari bot lalu masukkan di bawah ini:";
    if (tgWebApp?.openTelegramLink) {
      e.preventDefault();
      tgWebApp.openTelegramLink(url);
    }
  });

  document.getElementById("profile-tg-toggle-input")?.addEventListener("click", () => {
    const ibox = document.getElementById("profile-tg-input-box");
    if (ibox) {
      ibox.hidden = !ibox.hidden;
      if (!ibox.hidden) document.getElementById("profile-tg-code")?.focus();
    }
  });

  document.getElementById("profile-tg-claim-btn")?.addEventListener("click", async () => {
    await submitLinkClaimCode("profile-tg-code", "profile-tg-claim-btn", "profile-tg-msg", () => {
      paintTelegramWarn(null);
      checkBotVerification(false);
    });
  });

  document.getElementById("tg-connect-btn")?.addEventListener("click", (e) => {
    const url = document.getElementById("tg-connect-btn")?.href;
    if (!url) return;
    const ibox = document.getElementById("tg-action-input-box");
    if (ibox) ibox.hidden = false;
    if (tgWebApp?.openTelegramLink) {
      e.preventDefault();
      tgWebApp.openTelegramLink(url);
    }
  });

  document.getElementById("tg-action-toggle-input")?.addEventListener("click", () => {
    const ibox = document.getElementById("tg-action-input-box");
    if (ibox) {
      ibox.hidden = !ibox.hidden;
      if (!ibox.hidden) document.getElementById("tg-action-code")?.focus();
    }
  });

  document.getElementById("tg-action-claim-btn")?.addEventListener("click", async () => {
    await submitLinkClaimCode("tg-action-code", "tg-action-claim-btn", "tg-action-msg", () => {
      paintTelegramWarn(null);
      checkBotVerification(false);
    });
  });

  async function submitLinkClaimCode(inputId, btnId, msgId, onSuccess) {
    const input = document.getElementById(inputId);
    const code = (input?.value || "").trim();
    const msg = document.getElementById(msgId);
    const btn = document.getElementById(btnId);
    if (!code) {
      if (msg) {
        msg.className = "msg err";
        msg.textContent = "Masukkan kode 6 digit.";
      }
      return;
    }
    if (btn) btn.disabled = true;
    if (msg) {
      msg.className = "msg";
      msg.textContent = "Menautkan…";
    }
    try {
      const { res, data } = await api("/v1/me/link-claim", {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      if (res.ok) {
        if (msg) {
          msg.className = "msg ok";
          msg.textContent = "✅ Berhasil tertaut!";
        }
        if (input) input.value = "";
        if (onSuccess) onSuccess();
        loadAuthUser();
      } else {
        if (msg) {
          msg.className = "msg err";
          msg.textContent = data.message || "Kode tidak valid atau kedaluwarsa.";
        }
        if (btn) btn.disabled = false;
      }
    } catch {
      if (msg) {
        msg.className = "msg err";
        msg.textContent = "Terjadi kesalahan koneksi.";
      }
      if (btn) btn.disabled = false;
    }
  }

  const isTg = Boolean(tg?.initData);
  const TG_LOGIN_HINT =
    "Gunakan username, email, atau nomor ponsel dan kata sandi akun X. Tombol 'Login Google' tidak didukung di Telegram Mini App karena tidak akan kembali ke aplikasi.";

  const warnTermsChk = document.getElementById("warn-terms-chk");
  function syncWarnTerms() {
    const agreed = Boolean(warnTermsChk?.checked);
    if (agreed) {
      warnActionBtn.classList.remove("disabled");
      warnActionBtn.removeAttribute("aria-disabled");
    } else {
      warnActionBtn.classList.add("disabled");
      warnActionBtn.setAttribute("aria-disabled", "true");
    }
  }
  warnTermsChk?.addEventListener("change", syncWarnTerms);

  function showGuestState() {
    renderAuthProfile(null);
    paintTelegramWarn(null);
    warnTitle.textContent = "Login X Diperlukan";
    warnDesc.textContent = isTg
      ? TG_LOGIN_HINT
      : "Masuk dengan akun X untuk memakai Tools (unfollow, visibilitas, AI) pada akun Anda — terpisah dari kirim menfess ke base.";
    warnActionBtn.textContent = "Masuk dengan X";
    warnActionBtn.href = "/v1/auth/x/start?return_to=/profil";
    syncWarnTerms();
    studioAuthWarn.hidden = false;
    studioContent.hidden = true;
  }

  function showNeedXLink() {
    warnTitle.textContent = "Tautkan Akun X Anda";
    warnDesc.textContent = isTg
      ? TG_LOGIN_HINT
      : "Silakan tautkan akun X Anda untuk melanjutkan.";
    warnActionBtn.textContent = "Tautkan Akun X Sekarang";
    warnActionBtn.href = "/";
    syncWarnTerms();
    studioAuthWarn.hidden = false;
    studioContent.hidden = true;
  }

  function showXTokenExpiredWarning() {
    warnTitle.textContent = "Sesi X Kedaluwarsa";
    warnDesc.textContent = "Token akses X Anda sudah tidak valid atau kedaluwarsa. Silakan masuk kembali dengan akun X untuk memulihkan koneksi bot.";
    warnActionBtn.textContent = "Masuk Ulang dengan X";
    warnActionBtn.href = `/v1/auth/x/start?return_to=${encodeURIComponent(location.pathname + location.search)}`;
    syncWarnTerms();
    studioAuthWarn.hidden = false;
  }

  async function loadStudio() {
    const tasks = [loadUnfollows(), loadNotificationSettings()];
    if (isAdminUser) {
      tasks.push(loadAiContentStudio(), loadSaveabilityStudio());
    }
    await Promise.all(tasks);
  }

  let unfollowPricing = null;
  let isAdminUser = false; // [TEMPORARY_ADMIN_GATE]
  let currentCredits = 0;
  let currentPoints = 0;
  let isUnfollowSubscribed = false;

  let currentTelegramLinked = false;
  let notificationSettings = null;

  const channelLabels = {
    none: "Nonaktif",
    telegram: "Telegram Saja",
    x_dm: "Bot X DM",
    both: "Telegram & Bot X DM",
  };

  function updateNotifSummary(channel) {
    const summary = document.getElementById("notif-active-summary");
    if (!summary) return;

    if (channel === "none" || !channel) {
      summary.textContent = "Nonaktif";
      summary.style.color = "var(--muted)";
      return;
    }

    const isTgReady = Boolean(currentTelegramLinked);
    const isXDmReady = Boolean(notificationSettings?.xDmVerified);

    let isOperational = true;
    let label = channelLabels[channel] || channel;

    if (channel === "telegram" && !isTgReady) {
      isOperational = false;
      label = "⚠️ Telegram Saja (Belum Tertaut)";
    } else if (channel === "x_dm" && !isXDmReady) {
      isOperational = false;
      label = "⚠️ Bot X DM (Belum Izin DM)";
    } else if (channel === "both" && (!isTgReady || !isXDmReady)) {
      isOperational = false;
      label = "⚠️ Keduanya (Syarat Belum Lengkap)";
    } else {
      label = "🟢 " + label + " (Siap)";
    }

    summary.textContent = label;
    summary.style.color = isOperational ? "#34d399" : "#f87171";
  }

  function refreshCreditDisplay() {
    const creditHint = document.getElementById("user-credits-hint");
    if (creditHint) {
      creditHint.textContent = `Saldo: ${currentCredits} Kredit · ${currentPoints} Poin Tools`;
    }
    const toolbarCredits = document.getElementById("toolbar-credits-text");
    if (toolbarCredits) {
      toolbarCredits.textContent = `🪙 ${currentCredits} Cr · 💎 ${currentPoints} Poin`;
    }
  }

  function updateUnfollowBtn(subscribed, pricing) {
    const creditHint = document.getElementById("user-credits-hint");
    if (creditHint) {
      creditHint.hidden = Boolean(subscribed);
    }
    const notifDetails = document.getElementById("notif-settings-details");
    if (notifDetails) {
      notifDetails.hidden = !subscribed;
      if (!subscribed) {
        notifDetails.open = false;
      }
    }
    refreshCreditDisplay();

    if (!unfollowSubBtn) return;
    if (subscribed) {
      unfollowSubBtn.textContent = "Jejak unfollow terdaftar";
      unfollowSubBtn.disabled = true;
      return;
    }
    unfollowSubBtn.disabled = false;
    const signup = pricing?.signupCost ?? pricing?.cost ?? 1;
    const perEvent = pricing?.eventCost ?? 1;
    const price = signup > 0 ? `${signup} poin daftar` : "Daftar gratis";
    const each = perEvent > 0 ? `, ${perEvent} poin tiap unfollow` : "";
    unfollowSubBtn.textContent = `Daftarkan jejak unfollow · ${price}${each}`;
  }

  async function loadUnfollows() {
    try {
      const { res, data } = await api("/v1/analytics/overview");
      if (!res.ok) return;
      if (typeof data.userCredits === "number") {
        currentCredits = data.userCredits;
      }
      if (typeof data.userPoints === "number") {
        currentPoints = data.userPoints;
      }
      refreshCreditDisplay();
      isUnfollowSubscribed = Boolean(data.unfollowSubscribed);
      unfollowPricing = data.pricing;
      updateUnfollowBtn(data.unfollowSubscribed, data.pricing);
      renderUnfollowList(data.unfollows || []);
    } catch (err) {
      console.error("Unfollow list error:", err);
    }
  }

  function renderUnfollowList(events) {
      if (!events || events.length === 0) {
        unfollowList.innerHTML = `
        <div class="meta" style="text-align: center; padding: 2.5rem 1rem;">
          <strong style="color: var(--ink);">Belum ada nama.</strong>
          <p style="margin: 0.35rem 0 0;">Daftar ini hanya terisi saat X mengirim event bahwa seseorang berhenti mengikuti akun ini. Selama langganan event itu belum aktif, daftar tetap kosong.</p>
        </div>
      `;
        return;
      }

      let html = "";
      events.forEach((ev) => {
        const avatar = ev.targetAvatarUrl || "https://abs.twimg.com/sticky/default_profile_images/default_profile_bigger.png";
        const name = escapeHtml(ev.targetDisplayName || ev.targetUsername || "Pengguna X");
        const handle = ev.targetUsername ? `@${escapeHtml(ev.targetUsername)}` : "Anonim";
        const dateStr = new Date(ev.createdAt).toLocaleDateString("id-ID", {
          day: "numeric",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });
        const mutualBadge = ev.isMutual
          ? `<span class="chip" style="background: rgba(245, 158, 11, 0.15); color: #fbbf24; font-size: 0.72rem; padding: 0.15rem 0.45rem;">Mutual</span>`
          : `<span class="chip" style="background: rgba(255, 255, 255, 0.05); color: var(--muted); font-size: 0.72rem; padding: 0.15rem 0.45rem;">Bukan Mutual</span>`;

        html += `
        <div class="event-item">
          <div class="event-user">
            <img src="${avatar}" class="event-avatar" alt="${name}" onerror="this.src='https://abs.twimg.com/sticky/default_profile_images/default_profile_bigger.png';" />
            <div class="event-meta">
              <div style="display: flex; align-items: center; gap: 0.4rem;">
                <span class="event-name">${name}</span>
                ${mutualBadge}
              </div>
              <div class="event-handle">${handle} &bull; <span style="color: var(--muted);">${dateStr}</span></div>
            </div>
          </div>
          ${ev.targetUsername
            ? `<a class="btn-ghost btn-sm" href="https://x.com/${encodeURIComponent(ev.targetUsername)}" target="_blank" rel="noopener noreferrer">Profil X ↗</a>`
            : ""
          }
        </div>
      `;
      });

      unfollowList.innerHTML = html;
    }

    unfollowSubBtn?.addEventListener("click", async () => {
      const cost = unfollowPricing?.signupCost ?? unfollowPricing?.cost ?? 1;
      const perEvent = unfollowPricing?.eventCost ?? 1;
      if (cost > 0 || perEvent > 0) {
        const confirmMsg = `Daftarkan jejak unfollow? Biaya daftar ${cost} poin, lalu ${perEvent} poin setiap ada yang unfollow.`;
        if (!confirm(confirmMsg)) {
          return;
        }
      }

      const previousHtml = unfollowSubBtn.innerHTML;
      unfollowSubBtn.disabled = true;
      unfollowSubBtn.textContent = "Mendaftarkan...";
      try {
        const { res, data } = await api("/v1/analytics/unfollow-subscription", { method: "POST" });
        if (!res.ok) throw new Error(data.message || "Gagal mendaftar");

        if (typeof data.credits === "number") {
          currentCredits = data.credits;
        }
        if (typeof data.points === "number") {
          currentPoints = data.points;
        }
        isUnfollowSubscribed = true;
        updateUnfollowBtn(true, unfollowPricing);
        if (cost > 0 && !data.already) {
          alert(`Berhasil mendaftarkan jejak unfollow! Biaya ${cost} poin telah terpotong. Sisa: ${data.credits ?? currentCredits} kredit · ${data.points ?? currentPoints} poin.`);
        }
      } catch (err) {
        unfollowSubBtn.disabled = false;
        unfollowSubBtn.innerHTML = previousHtml;
        alert(err.message);
      }
    });

    syncBtn?.addEventListener("click", async () => {
      syncBtn.disabled = true;
      syncText.textContent = "Memperbarui...";
      try {
        await loadStudio();
        syncText.textContent = "Daftar diperbarui";
        setTimeout(() => {
          syncText.textContent = "Perbarui daftar";
        }, 2000);
      } catch (err) {
        syncText.textContent = "Perbarui daftar";
      } finally {
        syncBtn.disabled = false;
      }
    });

    // Notification Settings DOM Elements
    const channelRadios = document.querySelectorAll('input[name="notif_channel"]');
    const botConnectStrip = document.getElementById("bot-connect-strip");
    const botVerifiedBanner = document.getElementById("bot-verified-banner");
    const botFollowLink = document.getElementById("bot-follow-link");
    const botDmLink = document.getElementById("bot-dm-link");
    const botOptinTime = document.getElementById("bot-optin-time");
    const botAutoCheckHint = document.getElementById("bot-auto-check-hint");
    const xdmAutoCheckHint = document.getElementById("xdm-auto-check-hint");
    const recheckOptinBtn = document.getElementById("recheck-optin-btn");
    const testNotifBtn = document.getElementById("test-notif-btn");

    let botConfig = null;
    let autoCheckTimer = null;
    let autoCheckAttempts = 0;
    let dmFollowStatus = null;

    function followNotConfirmed() {
      return dmFollowStatus === "not_following" || dmFollowStatus === "unknown";
    }

    function syncDmHint() {
      let sentence = "Menunggu konfirmasi bot…";
      if (dmFollowStatus === "not_following") {
        sentence = "Follow bot dulu. Status berubah sendiri setelah follow terkonfirmasi.";
      } else if (dmFollowStatus === "unknown") {
        sentence = "Follow bot atau kirim DM halo ke bot jika status follow belum terdeteksi.";
      }
      for (const el of [botAutoCheckHint, xdmAutoCheckHint]) {
        if (!el) continue;
        el.innerHTML = `<span class="pulse-dot"></span> ${sentence}`;
      }
    }

    function applyChannelLockState(telegramLinked, xDmVerified) {
      const isTgReady = Boolean(telegramLinked);
      const isXDmReady = Boolean(xDmVerified);
      const isBothReady = isTgReady && isXDmReady;

      const radioTg = document.getElementById("radio-channel-telegram");
      const radioXDm = document.getElementById("radio-channel-xdm");
      const radioBoth = document.getElementById("radio-channel-both");

      const labelTg = document.getElementById("opt-telegram-label");
      const labelXDm = document.getElementById("opt-xdm-label");
      const labelBoth = document.getElementById("opt-both-label");

      const badgeTg = document.getElementById("tg-lock-badge");
      const badgeXDm = document.getElementById("xdm-lock-badge");
      const badgeBoth = document.getElementById("both-lock-badge");

      const actionTg = document.getElementById("tg-action-box");
      const actionXDm = document.getElementById("xdm-action-box");
      const actionBoth = document.getElementById("both-action-box");
      const textBoth = document.getElementById("both-lock-text");

      // Keep radios enabled so clicking them triggers direct verification!
      if (radioTg) radioTg.disabled = false;
      if (radioXDm) radioXDm.disabled = false;
      if (radioBoth) radioBoth.disabled = false;

      // 1. Telegram
      if (labelTg) labelTg.classList.toggle("is-locked", !isTgReady);
      if (actionTg) actionTg.hidden = isTgReady;
      if (badgeTg) {
        if (isTgReady) {
          badgeTg.className = "channel-lock-badge ready";
          badgeTg.textContent = "🟢 Aktif & Siap";
        } else {
          badgeTg.className = "channel-lock-badge action-needed";
          badgeTg.textContent = "⚡ Perlu Disambungkan";
        }
      }

      // 2. Bot X DM
      if (labelXDm) labelXDm.classList.toggle("is-locked", !isXDmReady);
      if (actionXDm) actionXDm.hidden = isXDmReady;
      if (badgeXDm) {
        if (isXDmReady) {
          badgeXDm.className = "channel-lock-badge ready";
          badgeXDm.textContent = "🟢 Aktif & Siap";
        } else if (!isUnfollowSubscribed) {
          badgeXDm.className = "channel-lock-badge action-needed";
          badgeXDm.textContent = "🔒 Belum Langganan";
        } else if (followNotConfirmed()) {
          badgeXDm.className = "channel-lock-badge action-needed";
          badgeXDm.textContent = "⚡ Perlu Follow";
        } else {
          badgeXDm.className = "channel-lock-badge action-needed";
          badgeXDm.textContent = "⚡ Perlu Kirim Pesan";
        }
      }

      // 3. Both
      if (labelBoth) labelBoth.classList.toggle("is-locked", !isBothReady);
      if (actionBoth) actionBoth.hidden = isBothReady;
      if (badgeBoth) {
        if (isBothReady) {
          badgeBoth.className = "channel-lock-badge ready";
          badgeBoth.textContent = "🟢 Aktif & Siap";
        } else {
          badgeBoth.className = "channel-lock-badge action-needed";
          badgeBoth.textContent = "⚡ Syarat Belum Lengkap";
        }
      }
      if (textBoth) {
        if (!isTgReady && !isXDmReady) {
          textBoth.textContent = "⚠️ Kedua syarat (Telegram & Bot X) belum terpenuhi. Klik opsi ini untuk panduan aktivasi.";
        } else if (!isTgReady) {
          textBoth.textContent = "⚠️ Syarat Telegram belum tersambung. Klik opsi ini untuk menyambungkan Telegram.";
        } else if (!isXDmReady) {
          textBoth.textContent = !isUnfollowSubscribed
            ? "⚠️ Belum mendaftar langganan pelacak unfollow. Daftarkan di atas terlebih dahulu."
            : followNotConfirmed()
              ? "Follow bot dulu agar saluran Bot X terbuka."
              : "Pesan ke bot belum tercatat. Kirim satu pesan pada opsi Bot X di atas.";
        }
      }
    }

    // Stop propagation on action links/buttons inside cards
    document.querySelectorAll(".channel-option").forEach((label) => {
      label.addEventListener("click", (e) => {
        if (e.target.closest("a") || e.target.closest("button")) {
          e.stopPropagation();
        }
      });
    });

    async function loadNotificationSettings() {
      try {
        const { res, data } = await api("/v1/analytics/notifications");
        if (!res.ok || !data.ok) return;

        currentTelegramLinked = Boolean(data.telegramLinked);
        notificationSettings = data.settings || {};
        botConfig = data.botConfig || {};

        // 1. Configure bot and connect links
        const tgUrl = data.telegramBotUrl || currentUser?.telegram_bot_url || "https://t.me/";
        const tgConnectBtn = document.getElementById("tg-connect-btn");
        if (tgConnectBtn) tgConnectBtn.href = tgUrl;

        const botUser = botConfig.botUsername || "menfess_bot";
        const botId = botConfig.botUserId || "";
        const followUrl = `https://x.com/${encodeURIComponent(botUser)}`;
        if (botFollowLink) {
          botFollowLink.href = followUrl;
          botFollowLink.textContent = `Follow @${botUser} ↗`;
        }

        const xdmFollowBtn = document.getElementById("xdm-follow-btn");
        if (xdmFollowBtn) {
          xdmFollowBtn.href = followUrl;
          xdmFollowBtn.textContent = `👤 1. Follow @${botUser} ↗`;
          xdmFollowBtn.onclick = () => startAutoCheck();
        }

        const text = encodeURIComponent("Halo, saya menyetujui bot mengirimkan notifikasi unfollow ke akun saya.");
        const dmComposeUrl = botId
          ? `https://x.com/messages/compose?recipient_id=${encodeURIComponent(botId)}&text=${text}`
          : `https://x.com/${encodeURIComponent(botUser)}`;

        if (botDmLink) botDmLink.href = dmComposeUrl;

        const xdmConnectBtn = document.getElementById("xdm-connect-btn");
        if (xdmConnectBtn) {
          xdmConnectBtn.href = dmComposeUrl;
          xdmConnectBtn.onclick = () => startAutoCheck();
        }

        // 2. Apply Lock state to radios
        applyChannelLockState(currentTelegramLinked, notificationSettings?.xDmVerified);

        // 3. Update radio button
        const activeChannel = notificationSettings.channel || "none";
        channelRadios.forEach((r) => {
          r.checked = r.value === activeChannel;
        });
        updateNotifSummary(activeChannel);

        // 4. Update Bot Opt-in status
        updateOptinUI(notificationSettings);

        // 5. Show/hide panel based on selection
        toggleBotOptinPanel(activeChannel);
        checkBotVerification(true).finally(() => {
          if (!notificationSettings?.xDmVerified) startAutoCheck();
        });
      } catch (err) {
        console.error("Failed to load notification settings:", err);
      }
    }

    function toggleBotOptinPanel(channel) {
      const isBotChannel = channel === "x_dm" || channel === "both";
      if (!isBotChannel) {
        if (botConnectStrip) botConnectStrip.hidden = true;
        if (botVerifiedBanner) botVerifiedBanner.hidden = true;
        stopAutoCheck();
        return;
      }

      const isVerified = Boolean(notificationSettings?.xDmVerified);
      if (botConnectStrip) botConnectStrip.hidden = isVerified;
      if (botVerifiedBanner) botVerifiedBanner.hidden = !isVerified;
    }

    function updateOptinUI(settings) {
      const isVerified = Boolean(settings?.xDmVerified);
      if (botConnectStrip) botConnectStrip.hidden = isVerified;
      if (botVerifiedBanner) botVerifiedBanner.hidden = !isVerified;

      if (isVerified && botOptinTime && settings?.xDmOptinAt) {
        const d = new Date(settings.xDmOptinAt).toLocaleDateString("id-ID", {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        });
        botOptinTime.textContent = `Aktif sejak ${d}`;
      }
    }

    async function checkBotVerification(silent = false) {
      try {
        const { res, data } = await api("/v1/analytics/notifications/verify-status");
        if (!res.ok) return;

        if (data.tokenError) {
          showXTokenExpiredWarning();
        }

        const wasTgReady = currentTelegramLinked;
        const wasXDmReady = Boolean(notificationSettings?.xDmVerified);

        currentTelegramLinked = Boolean(data.telegramLinked);
        if (typeof data.followStatus === "string") dmFollowStatus = data.followStatus;
        else if (data.isFollowing === true) dmFollowStatus = "following";
        else if (data.isFollowing === false) dmFollowStatus = "unknown";

        notificationSettings = {
          ...notificationSettings,
          ...(data.settings || {}),
          xDmVerified: data.verified === true,
          xDmOptinAt: data.optinAt || data.settings?.xDmOptinAt || notificationSettings?.xDmOptinAt,
        };
        syncDmHint();

        applyChannelLockState(currentTelegramLinked, notificationSettings?.xDmVerified);
        updateOptinUI(notificationSettings);

        const currentActive = document.querySelector('input[name="notif_channel"]:checked')?.value || notificationSettings?.channel || "none";
        updateNotifSummary(currentActive);

        if (!wasTgReady && currentTelegramLinked && !silent) {
          alert("✅ Akun Telegram berhasil tersambung! Opsi 'Telegram Saja' sekarang terbuka dan siap dipilih.");
        }

        if (!wasXDmReady && notificationSettings?.xDmVerified) {
          stopAutoCheck();
        }
      } catch (err) {
        if (!silent) console.error("checkBotVerification error:", err);
      }
    }

    function startAutoCheck() {
      syncDmHint();
      if (botAutoCheckHint) botAutoCheckHint.hidden = false;
      if (xdmAutoCheckHint) xdmAutoCheckHint.hidden = false;
      stopAutoCheck();
      autoCheckAttempts = 0;
      autoCheckTimer = setInterval(async () => {
        autoCheckAttempts++;
        await checkBotVerification(true);
        if (notificationSettings?.xDmVerified || autoCheckAttempts >= 25) {
          stopAutoCheck();
        }
      }, 2500);
    }

    function stopAutoCheck() {
      if (autoCheckTimer) {
        clearInterval(autoCheckTimer);
        autoCheckTimer = null;
      }
      if (botAutoCheckHint && notificationSettings?.xDmVerified) {
        botAutoCheckHint.hidden = true;
      }
      if (xdmAutoCheckHint && notificationSettings?.xDmVerified) {
        xdmAutoCheckHint.hidden = true;
      }
    }

    async function saveNotificationChannel(selected) {
      toggleBotOptinPanel(selected);
      updateNotifSummary(selected);

      try {
        const { res, data } = await api("/v1/analytics/notifications", {
          method: "POST",
          body: JSON.stringify({ channel: selected }),
        });
        if (!res.ok) throw new Error(data.message || "Gagal menyimpan pengaturan");
        notificationSettings = data.settings || {};
        applyChannelLockState(currentTelegramLinked, notificationSettings?.xDmVerified);
      } catch (err) {
        alert(err.message);
        revertChannelRadio();
      }
    }

    function revertChannelRadio() {
      const prev = notificationSettings?.channel || "none";
      channelRadios.forEach((r) => {
        r.checked = r.value === prev;
      });
      updateNotifSummary(prev);
      toggleBotOptinPanel(prev);
      applyChannelLockState(currentTelegramLinked, notificationSettings?.xDmVerified);
    }

    // Direct Radio Verification on click
    channelRadios.forEach((radio) => {
      radio.addEventListener("click", async (e) => {
        const selected = radio.value;
        const botUser = botConfig?.botUsername || "menfess_bot";

        // 1. None
        if (selected === "none") return;

        // 2. Telegram
        if (selected === "telegram") {
          if (!currentTelegramLinked) {
            e.preventDefault();
            const badgeTg = document.getElementById("tg-lock-badge");
            if (badgeTg) badgeTg.textContent = "Memeriksa...";
            await checkBotVerification(true);

            if (currentTelegramLinked) {
              radio.checked = true;
              await saveNotificationChannel("telegram");
              alert("✅ Akun Telegram berhasil tersambung dan saluran langsung diaktifkan!");
            } else {
              revertChannelRadio();
              alert(
                "⚠️ Akun Telegram belum tersambung ke bot kami.\n\n" +
                "Silakan klik tombol [Sambungkan Telegram ↗] di dalam kartu ini terlebih dahulu, lalu tekan tombol Start di Telegram."
              );
            }
            return;
          }
        }

        // 3. Bot X (DM)
        if (selected === "x_dm") {
          // Check if subscribed to paid unfollow webhook
          if (!isUnfollowSubscribed) {
            e.preventDefault();
            revertChannelRadio();
            alert(
              "⚠️ Anda belum mendaftarkan langganan pelacak unfollow (event webhook berbayar).\n\n" +
              "Silakan klik tombol [Daftarkan jejak unfollow] pada kartu di atas terlebih dahulu sebelum mengaktifkan saluran notifikasi Bot X (DM)."
            );
            return;
          }

          // Check if already verified
          if (!notificationSettings?.xDmVerified) {
            e.preventDefault();
            const badgeXDm = document.getElementById("xdm-lock-badge");
            if (badgeXDm) badgeXDm.textContent = "Memeriksa...";
            await checkBotVerification(true);

            if (notificationSettings?.xDmVerified) {
              radio.checked = true;
              await saveNotificationChannel("x_dm");
              alert("✅ Status Bot X berhasil terverifikasi dan saluran 'Bot X (DM)' langsung aktif!");
            } else {
              revertChannelRadio();
              alert(
                followNotConfirmed()
                  ? "Follow bot dulu. Status di halaman ini berubah sendiri setelah follow terkonfirmasi."
                  : "Kirim satu pesan ke bot. Status di halaman ini berubah sendiri setelah bot menerimanya."
              );
            }
            return;
          }
        }

        // 4. Both
        if (selected === "both") {
          if (!isUnfollowSubscribed) {
            e.preventDefault();
            revertChannelRadio();
            alert(
              "⚠️ Anda belum mendaftarkan langganan pelacak unfollow (event webhook berbayar).\n\n" +
              "Silakan klik tombol [Daftarkan jejak unfollow] pada kartu di atas terlebih dahulu."
            );
            return;
          }

          const isTgOk = currentTelegramLinked;
          const isXOk = Boolean(notificationSettings?.xDmVerified);
          if (!isTgOk || !isXOk) {
            e.preventDefault();
            const badgeBoth = document.getElementById("both-lock-badge");
            if (badgeBoth) badgeBoth.textContent = "Memeriksa...";
            await checkBotVerification(true);

            if (currentTelegramLinked && notificationSettings?.xDmVerified) {
              radio.checked = true;
              await saveNotificationChannel("both");
              alert("✅ Kedua saluran berhasil terverifikasi dan langsung diaktifkan!");
            } else {
              revertChannelRadio();
              let missing = [];
              if (!currentTelegramLinked) missing.push("- Akun Telegram belum tersambung");
              if (!notificationSettings?.xDmVerified) {
                missing.push(followNotConfirmed() ? "Follow bot belum terkonfirmasi" : "Pesan ke bot belum tercatat");
              }
              alert(
                "⚠️ Syarat saluran 'Keduanya' belum lengkap:\n\n" +
                missing.join("\n") + "\n\n" +
                "Silakan lengkapi syarat di atas terlebih dahulu."
              );
            }
            return;
          }
        }
      });

      // Change event fires when radio is validly selected
      radio.addEventListener("change", async (e) => {
        const selected = e.target.value;
        await saveNotificationChannel(selected);
      });
    });

    // When user clicks Hubungkan Bot X, start auto-check polling
    botDmLink?.addEventListener("click", () => {
      startAutoCheck();
    });

    // Re-check button on verified banner
    recheckOptinBtn?.addEventListener("click", async () => {
      recheckOptinBtn.textContent = "Mengecek...";
      recheckOptinBtn.disabled = true;
      await checkBotVerification(false);
      recheckOptinBtn.disabled = false;
      recheckOptinBtn.textContent = "Cek Ulang";
    });

    // Manual instant check in Bot X action box
    const xdmManualCheckBtn = document.getElementById("xdm-manual-check-btn");
    xdmManualCheckBtn?.addEventListener("click", async () => {
      xdmManualCheckBtn.disabled = true;
      xdmManualCheckBtn.textContent = "🔄 Mengecek...";
      await checkBotVerification(false);
      xdmManualCheckBtn.disabled = false;
      xdmManualCheckBtn.textContent = "🔄 Cek Status Sekarang";
    });

    // Manual confirm button in Bot X action box
    const xdmManualConfirmBtn = document.getElementById("xdm-manual-confirm-btn");
    xdmManualConfirmBtn?.addEventListener("click", async () => {
      const botName = botConfig?.botUsername || "bot";
      if (!confirm(`Apakah Anda yakin sudah mem-follow @${botName} dan mengirim minimal 1 pesan DM di X?`)) {
        return;
      }
      xdmManualConfirmBtn.disabled = true;
      xdmManualConfirmBtn.textContent = "Mengonfirmasi...";
      try {
        const { res, data } = await api("/v1/analytics/notifications/verify-bot", {
          method: "POST",
        });
        if (!res.ok) throw new Error(data.message || "Gagal konfirmasi");

        notificationSettings = {
          ...notificationSettings,
          xDmVerified: true,
          xDmOptinAt: data.optinAt || new Date().toISOString(),
        };
        applyChannelLockState(currentTelegramLinked, true);
        updateOptinUI(notificationSettings);

        if (isUnfollowSubscribed) {
          const radioXDm = document.getElementById("radio-channel-xdm");
          if (radioXDm) radioXDm.checked = true;
          await saveNotificationChannel("x_dm");
          alert("✅ Status Bot X berhasil dikonfirmasi dan saluran 'Bot X (DM)' langsung aktif!");
        } else {
          alert("✅ Status Bot X berhasil dikonfirmasi! Silakan daftarkan jejak unfollow di atas untuk mulai menerima notifikasi.");
        }
      } catch (err) {
        alert("Gagal: " + err.message);
      } finally {
        xdmManualConfirmBtn.disabled = false;
        xdmManualConfirmBtn.textContent = "Konfirmasi Manual";
      }
    });

    // Window focus & visibility detection: automatically verify when user returns from Telegram or X
    window.addEventListener("focus", () => {
      checkBotVerification(true);
      if (!notificationSettings?.xDmVerified) {
        startAutoCheck();
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        checkBotVerification(true);
        if (!notificationSettings?.xDmVerified) {
          startAutoCheck();
        }
      }
    });

    // Handle test notification send button
    testNotifBtn?.addEventListener("click", async () => {
      const selectedChannel = document.querySelector('input[name="notif_channel"]:checked')?.value || "none";
      if (selectedChannel === "none") {
        alert("Pilih salah satu saluran notifikasi aktif (Telegram, Bot X DM, atau Keduanya) sebelum melakukan tes.");
        return;
      }

      if (selectedChannel === "telegram" && !currentTelegramLinked) {
        alert("⚠️ Akun Telegram belum tersambung. Tekan tombol [Sambungkan Telegram ↗] terlebih dahulu sebelum melakukan tes.");
        return;
      }
      if (selectedChannel === "x_dm" && !notificationSettings?.xDmVerified) {
        alert("⚠️ Bot X belum terverifikasi. Tekan tombol [Kirim Pesan ke Bot X ↗] terlebih dahulu sebelum melakukan tes.");
        return;
      }
      if (selectedChannel === "both" && (!currentTelegramLinked || !notificationSettings?.xDmVerified)) {
        alert("⚠️ Syarat saluran belum lengkap. Pastikan Telegram tersambung dan Bot X terverifikasi sebelum melakukan tes.");
        return;
      }

      testNotifBtn.disabled = true;
      testNotifBtn.textContent = "Mengirim tes...";
      try {
        const { res, data } = await api("/v1/analytics/notifications/test-send", {
          method: "POST",
          body: JSON.stringify({ channel: selectedChannel }),
        });
        if (!res.ok) throw new Error(data.message || "Gagal mengirim tes");

        let summary = [];
        if (selectedChannel === "telegram" || selectedChannel === "both") {
          summary.push(data.results?.telegram?.ok ? "✅ Telegram: Berhasil terkirim!" : `❌ Telegram: ${data.results?.telegram?.error || "Gagal"}`);
        }
        if (selectedChannel === "x_dm" || selectedChannel === "both") {
          summary.push(data.results?.xDm?.ok ? "✅ X DM: Berhasil terkirim!" : `❌ X DM: ${data.results?.xDm?.error || "Gagal"}`);
        }
        alert("Hasil Pengiriman Tes:\n\n" + summary.join("\n"));
      } catch (err) {
        alert("Gagal: " + err.message);
      } finally {
        testNotifBtn.disabled = false;
        testNotifBtn.textContent = "⚡ Tes Notifikasi";
      }
    });

    // Topup Modal Setup
    const topupPop = document.getElementById("topup-pop");
    const topupCode = document.getElementById("topup-code");
    const topupPageLink = document.getElementById("topup-page-link");
    const topupCopyBtn = document.getElementById("topup-copy-btn");
    const topupPopMsg = document.getElementById("topup-pop-msg");
    const topupPopClose = document.getElementById("topup-pop-close");
    const topupClaimEmail = document.getElementById("topup-claim-email");
    const topupClaimBtn = document.getElementById("topup-claim-btn");
    const topupClaimMsg = document.getElementById("topup-claim-msg");

    async function openTopupModal() {
      if (!topupPop) return;
      topupPop.hidden = false;
      topupPop.classList.add("is-open");
      if (topupCode) topupCode.textContent = "Membuat kode...";
      if (topupPopMsg) {
        topupPopMsg.textContent = "";
        topupPopMsg.className = "msg";
      }
      const topupConvertMsg = document.getElementById("topup-convert-msg");
      if (topupConvertMsg) {
        topupConvertMsg.textContent = "";
        topupConvertMsg.className = "msg";
      }

      try {
        const { res, data } = await api("/v1/me/pay-code", { method: "POST" });
        if (!res.ok) {
          if (topupPopMsg) {
            topupPopMsg.className = "msg err";
            topupPopMsg.textContent = data.message || "Gagal membuat kode bayar.";
          }
          return;
        }
        if (topupCode) topupCode.textContent = data.code;
        if (topupPageLink && data.page_url) {
          topupPageLink.href = data.page_url;
        }
      } catch {
        if (topupPopMsg) {
          topupPopMsg.className = "msg err";
          topupPopMsg.textContent = "Terjadi kesalahan jaringan.";
        }
      }
    }

    function closeTopupModal() {
      if (!topupPop) return;
      topupPop.classList.remove("is-open");
      topupPop.hidden = true;
    }

    topupPopClose?.addEventListener("click", closeTopupModal);
    topupPop?.addEventListener("click", (e) => {
      if (e.target === topupPop) closeTopupModal();
    });

    document.getElementById("quick-topup-btn")?.addEventListener("click", openTopupModal);
    document.getElementById("toolbar-topup-btn")?.addEventListener("click", openTopupModal);

    document.querySelectorAll(".btn-topup-convert").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const cr = Number(btn.dataset.credits);
        const msg = document.getElementById("topup-convert-msg");
        if (msg) {
          msg.className = "msg";
          msg.textContent = "Memproses penukaran...";
        }
        try {
          const { res, data } = await api("/v1/analytics/convert-credits", {
            method: "POST",
            body: JSON.stringify({ credits: cr }),
          });
          if (!res.ok) {
            if (msg) {
              msg.className = "msg err";
              msg.textContent = data.message || "Gagal melakukan penukaran.";
            }
            return;
          }
          currentCredits = data.credits;
          currentPoints = data.points;
          refreshCreditDisplay();
          if (msg) {
            msg.className = "msg ok";
            msg.textContent = `Berhasil menukar ${cr} Kredit menjadi ${data.pointsAdded} Poin Tools!`;
          }
        } catch {
          if (msg) {
            msg.className = "msg err";
            msg.textContent = "Terjadi kesalahan jaringan.";
          }
        }
      });
    });

    topupCopyBtn?.addEventListener("click", async () => {
      const code = topupCode?.textContent?.trim();
      if (!code || code === "MF-..." || code.startsWith("Membuat")) return;
      try {
        await navigator.clipboard.writeText(code);
        if (topupPopMsg) {
          topupPopMsg.className = "msg ok";
          topupPopMsg.textContent = "Kode berhasil disalin! Tempel di pesan dukungan Trakteer.";
        }
      } catch {
        if (topupPopMsg) {
          topupPopMsg.className = "msg err";
          topupPopMsg.textContent = "Salin manual kode di atas.";
        }
      }
    });

    topupClaimBtn?.addEventListener("click", async () => {
      const email = topupClaimEmail?.value?.trim();
      if (!email) {
        if (topupClaimMsg) {
          topupClaimMsg.className = "msg err";
          topupClaimMsg.textContent = "Masukkan email akun Trakteer Anda.";
        }
        return;
      }
      topupClaimBtn.disabled = true;
      topupClaimBtn.textContent = "Mengecek...";
      if (topupClaimMsg) topupClaimMsg.textContent = "";

      try {
        const { res, data } = await api("/v1/me/pay-claim", {
          method: "POST",
          body: JSON.stringify({ email }),
        });
        if (topupClaimMsg) {
          topupClaimMsg.className = `msg ${res.ok && data.matched ? "ok" : "err"}`;
          topupClaimMsg.textContent = data.message || (res.ok ? "Berhasil klaim!" : "Gagal klaim.");
        }
        if (res.ok && data.matched) {
          const { res: meRes, data: meData } = await api("/v1/me");
          if (meRes.ok) {
            if (typeof meData.credits === "number") {
              currentCredits = meData.credits;
              refreshCreditDisplay();
              updateUnfollowBtn(false, unfollowPricing);
            }
          }
        }
      } catch {
        if (topupClaimMsg) {
          topupClaimMsg.className = "msg err";
          topupClaimMsg.textContent = "Gagal menghubungi server.";
        }
      } finally {
        topupClaimBtn.disabled = false;
        topupClaimBtn.textContent = "Klaim";
      }
    });

    
  /* ========================================================
     AI Daily Content Idea Generator (Grok Beta) Studio Logic
     ======================================================== */
  let aiContentPricing = null;
  let aiLatestIdeas = null;
  let aiTrendSnapshot = null;
  let aiSelectedTrendId = null;
  let aiTrendMode = "x_trends";

  function formatMinutesAgo(isoStr) {
    if (!isoStr) return "";
    const diffMin = Math.max(0, Math.round((Date.now() - new Date(isoStr).getTime()) / 60000));
    if (diffMin < 1) return "baru saja";
    if (diffMin < 60) return `diperbarui ${diffMin} menit lalu`;
    const hours = Math.floor(diffMin / 60);
    return `diperbarui ${hours} jam lalu`;
  }

  function renderAiTrendPreview(opt) {
    const preview = document.getElementById("ai-trend-preview");
    if (!preview) return;
    if (!opt) {
      preview.hidden = true;
      preview.innerHTML = "";
      return;
    }
    preview.innerHTML = `
      <div><strong>📌 ${escapeHtml(opt.label)}</strong>${opt.volume ? ` <span class="meta">(${opt.volume.toLocaleString("id-ID")} posts)</span>` : ""}</div>
      <div style="color: var(--text);">${escapeHtml(opt.summary || "")}</div>
      <div class="meta">🔥 ${escapeHtml(opt.whyTrending || "")}</div>
      <div style="color: #38bdf8;">💡 Sudut menfess: ${escapeHtml(opt.angleHint || "")}</div>
      ${opt.safety === "caution" && opt.safetyNote ? `<div style="color: #fbbf24;">⚠️ ${escapeHtml(opt.safetyNote)}</div>` : ""}
    `;
    preview.hidden = false;
  }

  function updateTrendChipsActiveState() {
    const chipsContainer = document.getElementById("ai-trends-chips");
    if (!chipsContainer) return;
    chipsContainer.querySelectorAll(".ai-trend-chip").forEach((btn) => {
      const isSelected = btn.getAttribute("data-trend-id") === aiSelectedTrendId;
      btn.style.background = isSelected ? "rgba(56, 189, 248, 0.22)" : "var(--surface-2)";
      btn.style.borderColor = isSelected ? "#38bdf8" : "var(--line)";
      btn.style.color = isSelected ? "#38bdf8" : "var(--text)";
    });
  }

  function updateTrendModeButtons() {
    document.querySelectorAll(".ai-trend-mode-btn").forEach((btn) => {
      const isActive = btn.getAttribute("data-trend-mode") === aiTrendMode;
      btn.style.background = isActive ? "rgba(56, 189, 248, 0.22)" : "transparent";
      btn.style.color = isActive ? "#38bdf8" : "var(--muted)";
    });
  }

  function renderAiTrends(snapshot) {
    const section = document.getElementById("ai-trends-section");
    const updatedAt = document.getElementById("ai-trends-updated-at");
    const chipsContainer = document.getElementById("ai-trends-chips");
    if (!section || !chipsContainer) return;

    section.hidden = false;
    updateTrendModeButtons();

    if (!snapshot || !Array.isArray(snapshot.options) || snapshot.options.length === 0) {
      aiTrendSnapshot = null;
      if (updatedAt) updatedAt.textContent = "";
      const emptyMsg = aiTrendMode === "x_trends"
        ? "Daftar tren resmi X sedang tidak tersedia — klik tab '💬 Ramai Dibicarakan' atau ketik topik manual."
        : "Topik ramai dibicarakan sedang tidak tersedia — klik tab '🔥 Tren di X' atau ketik topik manual.";
      chipsContainer.innerHTML = `<span class="meta" style="font-size: 0.76rem;">${emptyMsg}</span>`;
      return;
    }

    aiTrendSnapshot = snapshot;
    if (updatedAt) {
      updatedAt.textContent = formatMinutesAgo(snapshot.capturedAt);
    }

    chipsContainer.innerHTML = "";
    snapshot.options.forEach((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ai-trend-chip";
      btn.setAttribute("data-trend-id", opt.id);
      btn.style.cssText = "padding: 0.28rem 0.65rem; font-size: 0.78rem; border-radius: var(--radius-pill); background: var(--surface-2); color: var(--text); border: 1px solid var(--line); cursor: pointer; transition: all 0.15s ease;";
      btn.textContent = opt.label;
      btn.addEventListener("click", () => {
        const focusInput = document.getElementById("ai-focus-input");
        if (aiSelectedTrendId === opt.id) {
          aiSelectedTrendId = null;
          if (focusInput) focusInput.value = "";
          renderAiTrendPreview(null);
        } else {
          aiSelectedTrendId = opt.id;
          if (focusInput) focusInput.value = opt.query;
          renderAiTrendPreview(opt);
        }
        updateTrendChipsActiveState();
      });
      chipsContainer.appendChild(btn);
    });

    updateTrendChipsActiveState();
  }

  async function loadAiTrends(forceRefresh = false, mode = aiTrendMode) {
    const chipsContainer = document.getElementById("ai-trends-chips");
    const section = document.getElementById("ai-trends-section");
    if (section) section.hidden = false;
    updateTrendModeButtons();
    if (chipsContainer) {
      chipsContainer.innerHTML = '<span class="meta" style="font-size: 0.76rem;">Memuat opsi topik…</span>';
    }
    try {
      const params = new URLSearchParams({ mode });
      if (forceRefresh) params.set("refresh", "1");
      const { res, data } = await api(`/v1/analytics/ai-content/trends?${params.toString()}`);
      if (res.ok && data.ok) {
        renderAiTrends(data.snapshot || null);
      } else {
        renderAiTrends(null);
      }
    } catch (err) {
      console.warn("Failed to load live AI trends:", err);
      renderAiTrends(null);
    }
  }

  function renderAiIdeas(angles) {
    const container = document.getElementById("ai-ideas-container");
    if (!container) return;
    if (!angles || !Array.isArray(angles) || angles.length === 0) {
      container.hidden = true;
      return;
    }

    container.innerHTML = "";
    angles.forEach((item, index) => {
      const angleColors = {
        humor: { bg: "rgba(56, 189, 248, 0.12)", color: "#38bdf8", border: "rgba(56, 189, 248, 0.3)" },
        discussion: { bg: "rgba(168, 85, 247, 0.12)", color: "#c084fc", border: "rgba(168, 85, 247, 0.3)" },
        hot_take: { bg: "rgba(251, 191, 36, 0.12)", color: "#fbbf24", border: "rgba(251, 191, 36, 0.3)" },
      };
      const theme = angleColors[item.angle] || angleColors.humor;
      const charCount = (item.tweetText || "").length;

      const card = document.createElement("div");
      card.style.cssText = "background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--radius-md); padding: 0.85rem 1rem; display: flex; flex-direction: column; gap: 0.6rem;";

      card.innerHTML = `
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 0.4rem;">
          <div style="display: flex; align-items: center; gap: 0.45rem;">
            <span style="font-size: 0.72rem; font-weight: 700; padding: 0.15rem 0.5rem; border-radius: var(--radius-pill); background: ${theme.bg}; color: ${theme.color}; border: 1px solid ${theme.border};">
              ${escapeHtml(item.title || item.angle)}
            </span>
            <span class="meta" style="font-size: 0.75rem;">${charCount} / 280 karakter</span>
          </div>
          <div style="display: flex; gap: 0.4rem;">
            <button type="button" class="btn-ghost btn-sm copy-idea-btn" data-idx="${index}" style="padding: 0.2rem 0.55rem; font-size: 0.75rem; border: 1px solid var(--line); border-radius: var(--radius-pill);">
              📋 Salin
            </button>
            <a href="https://twitter.com/intent/tweet?text=${encodeURIComponent(item.tweetText || '')}" target="_blank" rel="noopener noreferrer" class="btn btn-sm" style="padding: 0.2rem 0.65rem; font-size: 0.75rem; text-decoration: none; border-radius: var(--radius-pill); background: #1d9bf0; color: #fff;">
              🚀 Buka di X
            </a>
          </div>
        </div>
        <div style="font-size: 0.92rem; line-height: 1.45; white-space: pre-wrap; color: var(--text); background: rgba(0,0,0,0.15); padding: 0.65rem 0.8rem; border-radius: var(--radius-sm); border-left: 3px solid ${theme.color};">
          ${escapeHtml(item.tweetText || '')}
        </div>
        ${item.hook ? `<div style="font-size: 0.78rem; color: var(--text);"><strong>🪝 Hook:</strong> ${escapeHtml(item.hook)}</div>` : ""}
        ${item.replyBait ? `<div style="font-size: 0.78rem; color: var(--text);"><strong>💬 Pancingan Reply:</strong> ${escapeHtml(item.replyBait)}</div>` : ""}
        ${item.whyItFits ? `<div style="font-size: 0.75rem; color: var(--muted);">✨ ${escapeHtml(item.whyItFits)}</div>` : ""}
        <div style="font-size: 0.75rem; color: var(--muted); display: flex; align-items: center; gap: 0.3rem;">
          <span>🔥 <em>${escapeHtml(item.trendContext || '')}</em></span>
        </div>
      `;

      const copyBtn = card.querySelector(".copy-idea-btn");
      if (copyBtn) {
        copyBtn.addEventListener("click", () => {
          navigator.clipboard.writeText(item.tweetText || "").then(() => {
            const orig = copyBtn.textContent;
            copyBtn.textContent = "✅ Tersalin!";
            setTimeout(() => { copyBtn.textContent = orig; }, 1800);
          }).catch(() => {
            alert("Gagal menyalin otomatis. Silakan salin teks secara manual.");
          });
        });
      }

      container.appendChild(card);
    });

    container.hidden = false;
  }

  async function loadAiContentStudio() {
    const badge = document.getElementById("ai-persona-badge");
    const personaText = document.getElementById("ai-persona-text");
    const quotaHint = document.getElementById("ai-quota-hint");
    const genBtn = document.getElementById("ai-generate-btn");

    try {
      const { res, data } = await api("/v1/analytics/ai-content/overview");
      if (!res.ok || !data.ok) return;

      aiContentPricing = data.pricing;
      aiLatestIdeas = data.latestIdeas;

      if (badge && personaText) {
        if (data.persona) {
          if (data.persona.status === "cold_start") {
            badge.textContent = "❄️ Cold Start";
            badge.style.color = "#38bdf8";
            personaText.textContent = "Ide disesuaikan dari bio & tren lokal (belum ada tweet lama).";
          } else {
            badge.textContent = "🟢 Siap";
            badge.style.color = "#34d399";
            const summary = data.persona.summary || {};
            personaText.textContent = `${summary.tone || "Santai"} · ${summary.stylePattern || "Relatable"}`;
          }
        } else {
          badge.textContent = "⚪ Belum Dianalisis";
          personaText.textContent = "Klik 'Dapatkan 3 Ide' untuk menganalisis tweet Anda.";
        }
      }

      if (quotaHint && genBtn) {
        if (data.freeEligibleToday) {
          quotaHint.textContent = "1x Gratis Hari Ini";
          quotaHint.style.color = "#34d399";
          genBtn.textContent = "✨ Dapatkan 3 Ide Hari Ini";
        } else {
          const cost = data.pricing?.repeatCost || 11;
          quotaHint.textContent = `Biaya: ${cost} Poin`;
          quotaHint.style.color = "#fbbf24";
          genBtn.textContent = `✨ Generate Lagi (${cost} Poin)`;
        }
      }

      if (data.latestIdeas && Array.isArray(data.latestIdeas)) {
        renderAiIdeas(data.latestIdeas);
      }
      loadAiTrends(false);
    } catch (err) {
      console.warn("Failed to load AI content studio overview:", err);
    }
  }

  // Clear selectedTrendId when user manually edits focus input
  const aiFocusInputEl = document.getElementById("ai-focus-input");
  if (aiFocusInputEl) {
    aiFocusInputEl.addEventListener("input", () => {
      if (!aiSelectedTrendId || !aiTrendSnapshot) return;
      const currentOpt = aiTrendSnapshot.options.find((o) => o.id === aiSelectedTrendId);
      if (!currentOpt || aiFocusInputEl.value.trim() !== currentOpt.query) {
        aiSelectedTrendId = null;
        renderAiTrendPreview(null);
        updateTrendChipsActiveState();
      }
    });
  }

  document.querySelectorAll(".ai-trend-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextMode = btn.getAttribute("data-trend-mode");
      if (!nextMode || nextMode === aiTrendMode) return;
      aiTrendMode = nextMode;
      aiSelectedTrendId = null;
      renderAiTrendPreview(null);
      loadAiTrends(false, aiTrendMode);
    });
  });

  const aiRefreshTrendsBtn = document.getElementById("ai-refresh-trends-btn");
  if (aiRefreshTrendsBtn) {
    aiRefreshTrendsBtn.addEventListener("click", async () => {
      aiRefreshTrendsBtn.disabled = true;
      const orig = aiRefreshTrendsBtn.textContent;
      aiRefreshTrendsBtn.textContent = "Memuat…";
      try {
        await loadAiTrends(true, aiTrendMode);
      } finally {
        aiRefreshTrendsBtn.disabled = false;
        aiRefreshTrendsBtn.textContent = orig;
      }
    });
  }

  // Setup AI Content Action Listeners
  const aiGenBtn = document.getElementById("ai-generate-btn");
  if (aiGenBtn) {
    aiGenBtn.addEventListener("click", async () => {
      aiGenBtn.disabled = true;
      const loading = document.getElementById("ai-ideas-loading");
      const container = document.getElementById("ai-ideas-container");
      if (loading) loading.hidden = false;
      if (container) container.hidden = true;

      try {
        const focusInput = document.getElementById("ai-focus-input");
        const focus = focusInput ? focusInput.value.trim() : "";
        const payload = { idempotencyKey: crypto.randomUUID() };
        if (focus) payload.focus = focus;
        if (aiSelectedTrendId) {
          payload.selectedTrendId = aiSelectedTrendId;
          payload.trendMode = aiTrendMode;
        }

        const { res, data } = await api("/v1/analytics/ai-content/generate", {
          method: "POST",
          body: JSON.stringify(payload),
        });

        if (!res.ok || !data.ok) {
          alert(data?.message || "Gagal menghasilkan ide konten dari Grok AI. Poin dan kuota harian Anda tidak dipotong.");
          return;
        }

        const modelBadge = document.getElementById("ai-model-badge");
        if (modelBadge && data.modelUsed) {
          modelBadge.textContent = `Grok AI · ${data.modelUsed}`;
          modelBadge.hidden = false;
        }

        renderAiIdeas(data.angles);
        await Promise.all([loadAiContentStudio(), loadStudio()]);
      } catch (err) {
        alert("Terjadi kesalahan jaringan saat memanggil Grok AI.");
      } finally {
        if (loading) loading.hidden = true;
        aiGenBtn.disabled = false;
      }
    });
  }

  const aiRefreshPersonaBtn = document.getElementById("ai-refresh-persona-btn");
  if (aiRefreshPersonaBtn) {
    aiRefreshPersonaBtn.addEventListener("click", async () => {
      const confirmed = confirm("Perbarui gaya persona dengan membaca tweet terbaru Anda? Biaya: 11 Poin.");
      if (!confirmed) return;

      aiRefreshPersonaBtn.disabled = true;
      const origText = aiRefreshPersonaBtn.textContent;
      aiRefreshPersonaBtn.textContent = "Memperbarui…";

      try {
        const { res, data } = await api("/v1/analytics/ai-content/refresh-persona", { method: "POST" });
        if (!res.ok || !data.ok) {
          alert(data?.message || "Gagal memperbarui persona.");
          return;
        }

        alert("Persona gaya berhasil diperbarui!");
        await Promise.all([loadAiContentStudio(), loadStudio()]);
      } catch {
        alert("Gagal menghubungi server untuk memperbarui persona.");
      } finally {
        aiRefreshPersonaBtn.disabled = false;
        aiRefreshPersonaBtn.textContent = origText;
      }
    });
  }


    
  /* ========================================================
     Post Reach Coach v2 (ex-Saveability Coach) Studio Logic
     ======================================================== */
  let currentReachRewrites = { reach: "", conversation: "" };
  let activeRewriteMode = "reach";

  function countDraftTweets(raw) {
    const trimmed = (raw || "").replace(/\r\n/g, "\n").trim();
    if (!trimmed) return [];
    if (/\n\s*---\s*\n/.test(trimmed)) {
      return trimmed.split(/\n\s*---\s*\n/g).map((t) => t.trim()).filter(Boolean);
    }
    return trimmed.split(/\n\s*\n+/g).map((t) => t.trim()).filter(Boolean);
  }

  function updateReachDraftCounter() {
    const input = document.getElementById("saveability-input-text");
    const counter = document.getElementById("saveability-char-count");
    if (!input || !counter) return;
    const val = input.value;
    const tweets = countDraftTweets(val);
    const overCount = tweets.filter((t) => t.length > 280).length;
    if (tweets.length <= 1) {
      const warn = val.trim().length > 280 ? " (⚠️ > 280 char)" : "";
      counter.textContent = `${val.length} karakter${warn}`;
      counter.style.color = overCount > 0 ? "#fbbf24" : "";
    } else {
      const warn = overCount > 0 ? ` • ⚠️ ${overCount} tweet > 280 char` : "";
      counter.textContent = `${tweets.length} tweet • ${val.length} karakter${warn}`;
      counter.style.color = overCount > 0 ? "#fbbf24" : "";
    }
  }

  function renderMetricBarRow(label, value, color, delta = null, invertDeltaColor = false, suffix = "/100") {
    const safeVal = Math.min(100, Math.max(0, Number(value) || 0));
    let deltaHtml = "";
    if (typeof delta === "number" && delta !== 0) {
      const isGood = invertDeltaColor ? delta < 0 : delta > 0;
      const dColor = isGood ? "#34d399" : "#f87171";
      const sign = delta > 0 ? "+" : "";
      deltaHtml = ` <span style="color: ${dColor}; font-size: 0.7rem; font-weight: 700;">(${sign}${delta})</span>`;
    }
    return `
      <div>
        <div style="display: flex; justify-content: space-between; font-size: 0.75rem; margin-bottom: 0.2rem;">
          <span>${label}</span>
          <span style="font-weight: 600;">${safeVal}${suffix}${deltaHtml}</span>
        </div>
        <div style="height: 6px; background: rgba(255,255,255,0.08); border-radius: 3px; overflow: hidden;">
          <div style="height: 100%; width: ${safeVal}%; background: ${color}; transition: width 0.45s;"></div>
        </div>
      </div>
    `;
  }

  function updateRewritePreviewUI() {
    const preview = document.getElementById("reach-rewrite-preview");
    const tabReach = document.getElementById("rewrite-tab-reach");
    const tabConv = document.getElementById("rewrite-tab-conv");
    if (!preview) return;
    preview.textContent =
      activeRewriteMode === "conversation"
        ? currentReachRewrites.conversation || ""
        : currentReachRewrites.reach || "";
    if (tabReach && tabConv) {
      tabReach.style.opacity = activeRewriteMode === "reach" ? "1" : "0.65";
      tabConv.style.opacity = activeRewriteMode === "conversation" ? "1" : "0.65";
      tabReach.style.border = activeRewriteMode === "reach" ? "1px solid #a855f7" : "1px solid var(--line)";
      tabConv.style.border = activeRewriteMode === "conversation" ? "1px solid #a855f7" : "1px solid var(--line)";
    }
  }

  function renderSaveabilityResult(result) {
    const container = document.getElementById("saveability-result-container");
    if (!container || !result) return;

    const scoreNum = document.getElementById("saveability-score-num");
    const scoreDeltaEl = document.getElementById("saveability-score-delta");
    const scoreLabel = document.getElementById("saveability-score-label");
    const archetypeBadge = document.getElementById("reach-archetype-badge");
    const barsBox = document.getElementById("reach-metrics-bars");
    const warningsBox = document.getElementById("saveability-warnings-box");
    const editsList = document.getElementById("saveability-edits-list");
    const rewritesBox = document.getElementById("reach-rewrites-box");
    const postPublishBox = document.getElementById("reach-postpublish-box");
    const postPublishText = document.getElementById("reach-postpublish-text");

    const score = result.score || 0;
    if (scoreNum) scoreNum.textContent = score;

    if (scoreDeltaEl) {
      if (typeof result.scoreDelta === "number" && result.scoreDelta !== 0) {
        const sign = result.scoreDelta > 0 ? "+" : "";
        scoreDeltaEl.textContent = `${sign}${result.scoreDelta} dari audit sebelumnya`;
        scoreDeltaEl.style.color = result.scoreDelta > 0 ? "#34d399" : "#f87171";
        scoreDeltaEl.hidden = false;
      } else {
        scoreDeltaEl.hidden = true;
      }
    }

    if (scoreLabel) {
      if (score >= 75) {
        scoreLabel.textContent = "🚀 Potensi Distribusi Kuat";
        scoreLabel.style.color = "#34d399";
      } else if (score >= 55) {
        scoreLabel.textContent = "👍 Cukup Siap Terbit";
        scoreLabel.style.color = "#38bdf8";
      } else {
        scoreLabel.textContent = "⚠️ Rentan Skip / Penalti";
        scoreLabel.style.color = "#fbbf24";
      }
    }

    if (archetypeBadge) {
      if (result.archetype) {
        archetypeBadge.textContent = result.archetype;
        archetypeBadge.hidden = false;
      } else {
        archetypeBadge.hidden = true;
      }
    }

    // 5-Metric Proxy Bars (v2) or legacy 3-Metric Bars (v1)
    if (barsBox) {
      const m = result.metrics || (result.breakdown && result.breakdown.metrics);
      if (m) {
        const pColor = m.penaltyRisk >= 50 ? "#f87171" : m.penaltyRisk >= 30 ? "#fbbf24" : "#34d399";
        const md = result.metricsDelta || (result.breakdown && result.breakdown.metricsDelta) || {};
        barsBox.innerHTML =
          renderMetricBarRow("⚡ Stop Power (Kekuatan 1–2 Baris Awal)", m.stopPower, "#38bdf8", md.stopPower) +
          renderMetricBarRow("🧲 Hold Power (Dwell Time / Alasan Baca)", m.holdPower, "#a855f7", md.holdPower) +
          renderMetricBarRow("💬 Reply Gravity (Pemicu Diskusi Organik)", m.replyGravity, "#34d399", md.replyGravity) +
          renderMetricBarRow("🔖 Save & Share Worth (Bookmark / Quote)", m.saveShareWorth, "#f59e0b", md.saveShareWorth) +
          renderMetricBarRow("🛡️ Penalty Risk (Makin Rendah Makin Aman)", m.penaltyRisk, pColor, md.penaltyRisk, true);
      } else {
        const bd = result.breakdown || { utility: 0, specificity: 0, evergreen: 0 };
        barsBox.innerHTML =
          renderMetricBarRow("📐 Utilitas (Audit v1)", bd.utility || 0, "#38bdf8") +
          renderMetricBarRow("🎯 Spesifisitas (Audit v1)", bd.specificity || 0, "#a855f7") +
          renderMetricBarRow("🌲 Evergreen (Audit v1)", bd.evergreen || 0, "#34d399");
      }
    }

    // Detected Language & Tweet Context
    const ctxBar = document.getElementById("reach-context-bar");
    const langEl = document.getElementById("reach-detected-lang");
    const ctxEl = document.getElementById("reach-tweet-context");
    const srcEl = document.getElementById("reach-eval-source");
    const detectedLang = result.detectedLanguage || (result.breakdown && result.breakdown.detectedLanguage);
    const tweetCtx = result.tweetContext || (result.breakdown && result.breakdown.tweetContext);
    const evalSrc = result.evaluationSource || (result.breakdown && result.breakdown.evaluationSource);
    if (ctxBar) {
      if (detectedLang || tweetCtx) {
        if (langEl) langEl.textContent = detectedLang ? `🌐 Bahasa: ${detectedLang}` : "🌐 Bahasa terdeteksi otomatis";
        if (ctxEl) ctxEl.textContent = tweetCtx ? `🧠 Konteks: ${tweetCtx}` : "";
        const modelUsed = result.modelUsed || (result.breakdown && result.breakdown.modelUsed);
        if (srcEl) {
          if (evalSrc === "fallback") {
            srcEl.textContent = "Riwayat Mode Lokal (v1/lama)";
            srcEl.hidden = false;
          } else if (modelUsed) {
            srcEl.textContent = `Grok • ${modelUsed}`;
            srcEl.style.background = "rgba(52, 211, 153, 0.14)";
            srcEl.style.color = "#34d399";
            srcEl.hidden = false;
          } else {
            srcEl.hidden = true;
          }
        }
        ctxBar.hidden = false;
      } else {
        ctxBar.hidden = true;
      }
    }

    // Warnings
    if (warningsBox) {
      warningsBox.innerHTML = "";
      if (Array.isArray(result.warnings) && result.warnings.length > 0) {
        result.warnings.forEach((w) => {
          const wDiv = document.createElement("div");
          wDiv.style.cssText =
            "background: rgba(251, 191, 36, 0.12); border: 1px solid rgba(251, 191, 36, 0.3); color: #fbbf24; border-radius: var(--radius-sm); padding: 0.5rem 0.75rem; font-size: 0.78rem; display: flex; align-items: flex-start; gap: 0.4rem;";
          wDiv.innerHTML = `<span>⚠️</span> <span>${escapeHtml(w.message || w)}</span>`;
          warningsBox.appendChild(wDiv);
        });
        warningsBox.hidden = false;
      } else {
        warningsBox.hidden = true;
      }
    }

    // Prioritized Edits (max 3)
    if (editsList) {
      editsList.innerHTML = "";
      if (Array.isArray(result.edits) && result.edits.length > 0) {
        result.edits.forEach((e, idx) => {
          const item = document.createElement("div");
          const prio = e.priority || idx + 1;
          const borderColor = prio === 1 ? "#f87171" : prio === 2 ? "#fbbf24" : "#a855f7";
          item.style.cssText = `background: rgba(0,0,0,0.2); border-left: 3px solid ${borderColor}; border-radius: var(--radius-sm); padding: 0.6rem 0.8rem; font-size: 0.82rem;`;
          const whyHtml = e.whyItMatters
            ? `<div style="color: var(--muted); font-size: 0.75rem; margin-bottom: 0.25rem;">📉 Dampak: ${escapeHtml(e.whyItMatters)}</div>`
            : "";
          item.innerHTML = `
            <div style="font-weight: 700; color: #c084fc; margin-bottom: 0.2rem; font-size: 0.74rem;">
              Prioritas #${prio} • Tweet ${e.tweetIndex || 1}, Baris ${e.line || 1}
            </div>
            <div style="color: var(--text); margin-bottom: 0.2rem; font-weight: 500;">${escapeHtml(e.problem)}</div>
            ${whyHtml}
            <div style="color: #34d399; font-size: 0.78rem;">👉 ${escapeHtml(e.suggestion)}</div>
          `;
          editsList.appendChild(item);
        });
      } else {
        editsList.innerHTML =
          '<div class="meta" style="font-size: 0.8rem;">Tidak ada masalah distribusi kritis. Draf sudah siap diuji!</div>';
      }
    }

    // Auto-Rewrites (v2)
    const rw = result.rewrites || (result.breakdown && result.breakdown.rewrites);
    if (rewritesBox) {
      if (rw && (rw.reach || rw.conversation)) {
        currentReachRewrites = { reach: rw.reach || "", conversation: rw.conversation || "" };
        activeRewriteMode = "reach";
        updateRewritePreviewUI();
        rewritesBox.hidden = false;
      } else {
        rewritesBox.hidden = true;
      }
    }

    // Post-Publish Tip (v2)
    const tip = result.postPublishTip || (result.breakdown && result.breakdown.postPublishTip);
    if (postPublishBox && postPublishText) {
      if (tip) {
        postPublishText.textContent = tip;
        postPublishBox.hidden = false;
      } else {
        postPublishBox.hidden = true;
      }
    }

    container.hidden = false;
  }

  function renderReachHistory(history) {
    const section = document.getElementById("reach-history-section");
    const list = document.getElementById("reach-history-list");
    if (!section || !list) return;
    if (!Array.isArray(history) || history.length === 0) {
      section.hidden = true;
      return;
    }

    list.innerHTML = "";
    history.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.style.cssText =
        "display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; width: 100%; text-align: left; background: var(--surface-2); border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 0.5rem 0.75rem; color: var(--text); cursor: pointer; font-size: 0.78rem;";
      const dateStr = item.createdAt
        ? new Date(item.createdAt).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
        : "";
      const scoreColor = item.score >= 75 ? "#34d399" : item.score >= 55 ? "#38bdf8" : "#fbbf24";
      btn.innerHTML = `
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1;">
          <span style="color: var(--muted); font-size: 0.72rem; margin-right: 0.4rem;">${escapeHtml(dateStr)}</span>
          ${escapeHtml(item.inputPreview || "")}
        </span>
        <span style="font-weight: 700; color: ${scoreColor}; flex-shrink: 0;">${item.score}/100</span>
      `;
      btn.addEventListener("click", () => {
        const input = document.getElementById("saveability-input-text");
        if (input && item.inputText) {
          input.value = item.inputText;
          updateReachDraftCounter();
        }
        renderSaveabilityResult(item);
      });
      list.appendChild(btn);
    });
    section.hidden = false;
  }

  async function loadSaveabilityStudio() {
    const quotaHint = document.getElementById("saveability-quota-hint");
    try {
      const { res, data } = await api("/v1/analytics/saveability/overview");
      if (!res.ok || !data.ok) return;

      if (quotaHint) {
        const rem = typeof data.dailyRemaining === "number" ? ` (sisa ${data.dailyRemaining}/${data.dailyLimit} hari ini)` : "";
        if (data.freeEligibleToday) {
          quotaHint.textContent = `1x Cek Gratis Hari Ini${rem}`;
          quotaHint.style.color = "#34d399";
        } else {
          quotaHint.textContent = `Biaya: 1 Poin${rem}`;
          quotaHint.style.color = "#fbbf24";
        }
      }

      if (data.lastAudit) {
        renderSaveabilityResult(data.lastAudit);
      }
      if (Array.isArray(data.history)) {
        renderReachHistory(data.history);
      }
    } catch (err) {
      console.warn("Failed to load Post Reach Coach overview:", err);
    }
  }

  // Setup Post Reach Coach Actions
  const saveabilityInput = document.getElementById("saveability-input-text");
  if (saveabilityInput) {
    saveabilityInput.addEventListener("input", updateReachDraftCounter);
  }

  const tabReachBtn = document.getElementById("rewrite-tab-reach");
  const tabConvBtn = document.getElementById("rewrite-tab-conv");
  if (tabReachBtn) {
    tabReachBtn.addEventListener("click", () => {
      activeRewriteMode = "reach";
      updateRewritePreviewUI();
    });
  }
  if (tabConvBtn) {
    tabConvBtn.addEventListener("click", () => {
      activeRewriteMode = "conversation";
      updateRewritePreviewUI();
    });
  }

  const applyRewriteBtn = document.getElementById("reach-apply-rewrite-btn");
  if (applyRewriteBtn) {
    applyRewriteBtn.addEventListener("click", () => {
      const text =
        activeRewriteMode === "conversation"
          ? currentReachRewrites.conversation
          : currentReachRewrites.reach;
      if (!text || !saveabilityInput) return;
      saveabilityInput.value = text;
      updateReachDraftCounter();
      saveabilityInput.focus();
    });
  }

  const copyRewriteBtn = document.getElementById("reach-copy-rewrite-btn");
  if (copyRewriteBtn) {
    copyRewriteBtn.addEventListener("click", async () => {
      const text =
        activeRewriteMode === "conversation"
          ? currentReachRewrites.conversation
          : currentReachRewrites.reach;
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        const orig = copyRewriteBtn.textContent;
        copyRewriteBtn.textContent = "✅ Tersalin!";
        setTimeout(() => {
          copyRewriteBtn.textContent = orig;
        }, 1500);
      } catch {
        alert("Gagal menyalin otomatis. Silakan salin manual dari kotak preview.");
      }
    });
  }

  async function openXComposerIntent(rawText, triggerBtn) {
    const trimmed = (rawText || "").trim();
    if (!trimmed) {
      alert("Belum ada teks draf untuk diposting ke X.");
      return;
    }
    const tweets = countDraftTweets(trimmed);
    const firstTweet = tweets[0] || trimmed;
    const intentUrl = `https://x.com/intent/post?text=${encodeURIComponent(firstTweet)}`;
    window.open(intentUrl, "_blank", "noopener,noreferrer");

    if (tweets.length > 1) {
      const restText = tweets.slice(1).join("\n\n---\n\n");
      try {
        await navigator.clipboard.writeText(restText);
        if (triggerBtn) {
          const orig = triggerBtn.textContent;
          triggerBtn.textContent = `✅ #1 dibuka, #2-${tweets.length} disalin`;
          setTimeout(() => {
            triggerBtn.textContent = orig;
          }, 2600);
        }
      } catch {
        alert(`Tweet #1 dibuka di X. Silakan salin manual Tweet #2 sampai #${tweets.length} untuk balasan thread.`);
      }
    }
  }

  const postDraftBtn = document.getElementById("reach-post-draft-btn");
  if (postDraftBtn) {
    postDraftBtn.addEventListener("click", () => {
      const text = saveabilityInput ? saveabilityInput.value.trim() : "";
      if (!text && saveabilityInput) saveabilityInput.focus();
      openXComposerIntent(text, postDraftBtn);
    });
  }

  const postRewriteBtn = document.getElementById("reach-post-rewrite-btn");
  if (postRewriteBtn) {
    postRewriteBtn.addEventListener("click", () => {
      const text =
        activeRewriteMode === "conversation"
          ? currentReachRewrites.conversation
          : currentReachRewrites.reach;
      openXComposerIntent(text, postRewriteBtn);
    });
  }

  const saveabilityBtn = document.getElementById("saveability-audit-btn");
  if (saveabilityBtn) {
    saveabilityBtn.addEventListener("click", async () => {
      const text = saveabilityInput ? saveabilityInput.value.trim() : "";
      if (!text) {
        alert("Tempel atau ketik draf tweet Anda terlebih dahulu di kotak teks.");
        if (saveabilityInput) saveabilityInput.focus();
        return;
      }

      const goalSelect = document.getElementById("reach-coach-goal");
      const goal = goalSelect ? goalSelect.value : "auto";

      saveabilityBtn.disabled = true;
      const loading = document.getElementById("saveability-loading");
      const container = document.getElementById("saveability-result-container");
      if (loading) loading.hidden = false;
      if (container) container.hidden = true;

      try {
        const { res, data } = await api("/v1/analytics/saveability/audit", {
          method: "POST",
          body: JSON.stringify({ text, goal }),
        });

        if (!res.ok || !data.ok) {
          alert(data?.message || "Gagal mengaudit draf. Silakan coba lagi.");
          return;
        }

        renderSaveabilityResult(data);
        await Promise.all([loadSaveabilityStudio(), loadStudio()]);
      } catch (err) {
        alert("Terjadi kesalahan jaringan saat mengaudit draf.");
      } finally {
        if (loading) loading.hidden = true;
        saveabilityBtn.disabled = false;
      }
    });
  }

  /* ========================================================
     Studio Segmented Tab Navigation Logic
     ======================================================== */
  const visTargetInput = document.getElementById("visibility-target-input");
  const visResetBtn = document.getElementById("visibility-reset-btn");
  const getOwnHandle = () => String(currentUser?.profile?.handle || "").replace(/^@/, "").trim();

  if (visTargetInput) {
    visTargetInput.addEventListener("input", () => {
      const cleaned = visTargetInput.value.replace(/^@+/, "");
      if (cleaned !== visTargetInput.value) visTargetInput.value = cleaned;
      const own = getOwnHandle();
      if (visResetBtn) {
        visResetBtn.hidden = !own || cleaned.trim().toLowerCase() === own.toLowerCase();
      }
      const resEl = document.getElementById("visibility-result");
      if (resEl) resEl.hidden = true;
    });
  }

  if (visResetBtn && visTargetInput) {
    visResetBtn.addEventListener("click", () => {
      visTargetInput.value = getOwnHandle();
      visResetBtn.hidden = true;
      const resEl = document.getElementById("visibility-result");
      if (resEl) resEl.hidden = true;
      const msgEl = document.getElementById("visibility-msg");
      if (msgEl) msgEl.hidden = true;
    });
  }

  const visibilityBtn = document.getElementById("visibility-check-btn");
  if (visibilityBtn) {
    visibilityBtn.addEventListener("click", async () => {
      const msg = document.getElementById("visibility-msg");
      const loading = document.getElementById("visibility-loading");
      const result = document.getElementById("visibility-result");
      const hadResult = Boolean(result && !result.hidden && result.childElementCount);
      const targetHandle = (visTargetInput?.value || getOwnHandle()).replace(/^@/, "").trim();

      visibilityBtn.disabled = true;
      if (msg) {
        msg.hidden = true;
        msg.textContent = "";
      }
      if (result) result.hidden = true;
      if (loading) loading.hidden = false;
      try {
        const { res, data } = await api("/v1/analytics/visibility", {
          method: "POST",
          body: JSON.stringify({ targetHandle }),
        });
        if (!res.ok || !data.ok || !Array.isArray(data.checks)) {
          if (msg) {
            msg.hidden = false;
            msg.textContent = data?.message || "Pengecekan gagal. Coba lagi.";
          }
          return;
        }
        renderVisibility(data);
      } catch {
        if (hadResult && result) result.hidden = false;
        if (msg) {
          msg.hidden = false;
          msg.textContent = "Terjadi kesalahan jaringan saat mengecek visibilitas.";
        }
      } finally {
        if (loading) loading.hidden = true;
        visibilityBtn.disabled = false;
      }
    });
  }

  function renderVisibility(report) {
    const root = document.getElementById("visibility-result");
    if (!root) return;
    root.replaceChildren();
    if (report.handle) {
      const targetBar = document.createElement("div");
      targetBar.style.cssText = "display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.75rem; font-size: 0.85rem; font-weight: 650;";
      const handleSpan = document.createElement("span");
      handleSpan.textContent = "@" + report.handle;
      const scopeBadge = document.createElement("span");
      const isSelf = report.isSelf !== false;
      scopeBadge.style.cssText = isSelf
        ? "font-size: 0.68rem; padding: 0.12rem 0.5rem; border-radius: 999px; background: rgba(52, 211, 153, 0.15); color: #34d399; border: 1px solid rgba(52, 211, 153, 0.3);"
        : "font-size: 0.68rem; padding: 0.12rem 0.5rem; border-radius: 999px; background: rgba(251, 191, 36, 0.15); color: #fbbf24; border: 1px solid rgba(251, 191, 36, 0.3);";
      scopeBadge.textContent = isSelf ? "Akun Saya" : "Akun Lain";
      targetBar.append(handleSpan, scopeBadge);
      root.append(targetBar);
    }
    if (report.observerConfigured === false) {
      const notice = document.createElement("div");
      notice.style.cssText = "margin-bottom: 0.75rem; padding: 0.55rem 0.75rem; border-radius: var(--radius-sm); background: rgba(56, 189, 248, 0.1); border: 1px solid rgba(56, 189, 248, 0.25); font-size: 0.78rem; color: #38bdf8;";
      notice.textContent = "ℹ️ Sesi pengamat tidak terpakai. Isi X_OBSERVER_AUTH_TOKEN (boleh cookie utuh auth_token=...; ct0=...) di cloud. Tanpa itu tiga baris bawah hampir selalu ?.";
      root.append(notice);
    } else {
      const unknownN = (report.checks || []).filter((c) => c.status !== "ok" && c.status !== "banned").length;
      if (unknownN >= 3) {
        const notice = document.createElement("div");
        notice.style.cssText = "margin-bottom: 0.75rem; padding: 0.55rem 0.75rem; border-radius: var(--radius-sm); background: rgba(251, 191, 36, 0.12); border: 1px solid rgba(251, 191, 36, 0.3); font-size: 0.78rem; color: #fbbf24;";
        notice.textContent = "⚠️ Token pengamat terdeteksi, tetapi X masih menolak 3 cek GraphQL. Cookie auth_token mungkin kedaluwarsa, atau ct0 tidak ikut tersimpan. Perbarui cookie auth_token + ct0 dari browser akun pengamat.";
        root.append(notice);
      }
    }
    const list = document.createElement("div");
    list.className = "visibility-list";
    for (const check of report.checks) {
      const status = check.status === "ok" || check.status === "banned" ? check.status : "unknown";
      const details = document.createElement("details");
      details.className = "visibility-row";
      if (status === "unknown") details.open = true;
      const summary = document.createElement("summary");
      const mark = document.createElement("span");
      mark.className = `visibility-mark visibility-mark-${status}`;
      mark.textContent = status === "ok" ? "✓" : status === "banned" ? "✕" : "?";
      const title = document.createElement("span");
      title.textContent = check.label || "";
      summary.append(mark, title);
      if (check.source && check.source !== "none") {
        const srcBadge = document.createElement("span");
        srcBadge.style.cssText = "font-size: 0.65rem; padding: 0.1rem 0.4rem; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--line); color: var(--muted); margin-left: 0.4rem;";
        srcBadge.textContent = check.source === "observer_ui" ? "UI Pengamat" : check.source === "official_api" ? "Resmi API" : "Tamu";
        summary.append(srcBadge);
      }
      const detail = document.createElement("p");
      detail.className = "meta visibility-detail";
      detail.textContent = check.detail || "";
      details.append(summary, detail);
      list.append(details);
    }
    root.append(list);
    root.hidden = false;
  }

  const VALID_STUDIO_TABS = ["unfollow", "ideas", "saveability", "visibility"];

  function switchStudioTab(tabKey, updateHash = true) {
    const PUBLIC_TABS = ["unfollow", "visibility"];
    const key = ((isAdminUser || PUBLIC_TABS.includes(tabKey)) && VALID_STUDIO_TABS.includes(tabKey)) ? tabKey : "unfollow"; // [TEMPORARY_ADMIN_GATE]
    const tabBtns = document.querySelectorAll(".studio-tab-btn");
    const panels = document.querySelectorAll(".studio-tool-panel");

    let targetPanelId = null;
    tabBtns.forEach((btn) => {
      const isMatch = btn.getAttribute("data-tab") === key;
      btn.classList.toggle("active", isMatch);
      btn.setAttribute("aria-selected", isMatch ? "true" : "false");
      if (isMatch) {
        targetPanelId = btn.getAttribute("data-target");
      }
    });

    panels.forEach((panel) => {
      panel.hidden = panel.id !== targetPanelId;
    });

    try {
      localStorage.setItem("studio_active_tab", key);
    } catch {}

    if (updateHash && window.location.hash !== "#" + key) {
      history.replaceState(null, "", "#" + key);
    }
  }

  function initStudioTabs() {
    const tabBtns = document.querySelectorAll(".studio-tab-btn");
    tabBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        const tabKey = btn.getAttribute("data-tab");
        if (tabKey) switchStudioTab(tabKey, true);
      });
    });

    const hashKey = (window.location.hash || "").replace(/^#/, "");
    let initialTab = "unfollow";
    if (VALID_STUDIO_TABS.includes(hashKey)) {
      initialTab = hashKey;
    } else {
      try {
        const saved = localStorage.getItem("studio_active_tab");
        if (saved && VALID_STUDIO_TABS.includes(saved)) {
          initialTab = saved;
        }
      } catch {}
    }

    switchStudioTab(initialTab, Boolean(hashKey));

    window.addEventListener("hashchange", () => {
      const nextHash = (window.location.hash || "").replace(/^#/, "");
      if (VALID_STUDIO_TABS.includes(nextHash)) {
        switchStudioTab(nextHash, false);
      }
    });
  }

  initStudioTabs();



    // Start initialization
    initAuth();
  }) ();

