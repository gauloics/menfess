// public/analytics.js - Unfollow tracker
(function () {
  "use strict";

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
    await fetch("/v1/auth/logout", { method: "POST" });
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
      const res = await fetch("/v1/me");
      if (!res.ok) {
        showGuestState();
        return;
      }
      const data = await res.json();
      if (!data.ok) {
        showGuestState();
        return;
      }

      currentUser = data;
      if (typeof data.credits === "number") {
        currentCredits = data.credits;
        refreshCreditDisplay();
      }
      renderAuthProfile(data);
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

  function showGuestState() {
    renderAuthProfile(null);
    paintTelegramWarn(null);
    warnTitle.textContent = "Login X Diperlukan";
    warnDesc.textContent = "Masuk dengan kata sandi akun X. Login Google tidak bekerja di Mini App Telegram: tombol itu membuka browser lain dan tidak kembali ke aplikasi.";
    warnActionBtn.textContent = "Masuk dengan X";
    warnActionBtn.href = "/v1/auth/x/start?return_to=/profil";
    studioAuthWarn.hidden = false;
    studioContent.hidden = true;
  }

  function showNeedXLink() {
    warnTitle.textContent = "Tautkan Akun X Anda";
    warnDesc.textContent = "Masuk dengan kata sandi akun X. Login Google tidak bekerja di Mini App Telegram: tombol itu membuka browser lain dan tidak kembali ke aplikasi.";
    warnActionBtn.textContent = "Tautkan Akun X Sekarang";
    warnActionBtn.href = "/";
    studioAuthWarn.hidden = false;
    studioContent.hidden = true;
  }

  async function loadStudio() {
    await Promise.all([loadUnfollows(), loadNotificationSettings()]);
  }

  let unfollowPricing = null;
  let currentCredits = 0;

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
      creditHint.textContent = `Saldo Anda: ${currentCredits} Kredit`;
    }
    const toolbarCredits = document.getElementById("toolbar-credits-text");
    if (toolbarCredits) {
      toolbarCredits.textContent = `💎 ${currentCredits} Kredit (Topup)`;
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
    if (!pricing || pricing.tier === "discount") {
      const cost = pricing ? pricing.cost : 10;
      const strike = pricing ? pricing.strikeCost : 24;
      unfollowSubBtn.innerHTML = `Daftarkan jejak unfollow <span class="unfollow-price-badge"><s class="strike-price">${strike}</s><span class="active-price">${cost} Kredit</span></span>`;
    } else if (pricing.tier === "free") {
      unfollowSubBtn.innerHTML = `Daftarkan jejak unfollow <span class="unfollow-price-badge"><span class="free-price">Gratis</span></span>`;
    } else {
      unfollowSubBtn.innerHTML = `Daftarkan jejak unfollow <span class="unfollow-price-badge"><span class="active-price">${pricing.cost} Kredit</span></span>`;
    }
  }

  async function loadUnfollows() {
    try {
      const res = await fetch("/v1/analytics/overview");
      if (!res.ok) return;
      const data = await res.json();
      if (typeof data.userCredits === "number") {
        currentCredits = data.userCredits;
        refreshCreditDisplay();
      }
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
      const cost = unfollowPricing ? unfollowPricing.cost : 10;
      if (cost > 0) {
        const confirmMsg = unfollowPricing?.strikeCost
          ? `Daftarkan akun ke webhook unfollow dengan biaya diskon ${cost} kredit (harga asli: ${unfollowPricing.strikeCost} kredit)?`
          : `Daftarkan akun ke webhook unfollow dengan biaya ${cost} kredit?`;
        if (!confirm(confirmMsg)) {
          return;
        }
      }

      const previousHtml = unfollowSubBtn.innerHTML;
      unfollowSubBtn.disabled = true;
      unfollowSubBtn.textContent = "Mendaftarkan...";
      try {
        const res = await fetch("/v1/analytics/unfollow-subscription", { method: "POST" });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.message || "Gagal mendaftar");

        if (typeof data.credits === "number") {
          currentCredits = data.credits;
        }
        updateUnfollowBtn(true, unfollowPricing);
        if (cost > 0 && !data.already) {
          alert(`Berhasil mendaftarkan jejak unfollow! Biaya ${cost} kredit telah terpotong. Sisa kredit: ${data.credits ?? currentCredits}`);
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

    // Activation Modal DOM Elements
    const notifModal = document.getElementById("notif-activation-modal");
    const notifModalIcon = document.getElementById("notif-modal-icon");
    const notifModalHeading = document.getElementById("notif-modal-heading");
    const notifModalDesc = document.getElementById("notif-modal-desc");
    const notifModalBody = document.getElementById("notif-modal-body");
    const notifModalClose = document.getElementById("notif-modal-close");
    const notifModalCancel = document.getElementById("notif-modal-cancel");
    const notifModalConfirm = document.getElementById("notif-modal-confirm");

    function closeActivationModal() {
      if (!notifModal) return;
      notifModal.hidden = true;
      notifModal.classList.remove("is-open");
      // Ensure the radio visually reflects the active saved channel
      const cur = notificationSettings?.channel || "none";
      channelRadios.forEach((r) => {
        r.checked = r.value === cur;
      });
    }

    notifModalClose?.addEventListener("click", closeActivationModal);
    notifModalCancel?.addEventListener("click", closeActivationModal);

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

      // Keep radios enabled so clicking them triggers direct activation!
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
          badgeTg.textContent = "⚡ Perlu Aktivasi";
        }
      }

      // 2. Bot X DM
      if (labelXDm) labelXDm.classList.toggle("is-locked", !isXDmReady);
      if (actionXDm) actionXDm.hidden = isXDmReady;
      if (badgeXDm) {
        if (isXDmReady) {
          badgeXDm.className = "channel-lock-badge ready";
          badgeXDm.textContent = "🟢 Aktif & Siap";
        } else {
          badgeXDm.className = "channel-lock-badge action-needed";
          badgeXDm.textContent = "⚡ Perlu Aktivasi";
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
          badgeBoth.textContent = "⚡ Perlu Aktivasi";
        }
      }
      if (textBoth) {
        if (!isTgReady && !isXDmReady) {
          textBoth.textContent = "⚠️ Kedua syarat (Telegram & Bot X) belum terpenuhi. Klik opsi ini untuk panduan aktivasi.";
        } else if (!isTgReady) {
          textBoth.textContent = "⚠️ Syarat Telegram belum tersambung. Klik opsi ini untuk menyambungkan Telegram.";
        } else if (!isXDmReady) {
          textBoth.textContent = "⚠️ Izin DM Bot X belum selesai. Klik opsi ini untuk aktivasi Bot X.";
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
        const res = await fetch("/v1/analytics/notifications");
        if (!res.ok) return;
        const data = await res.json();
        if (!data.ok) return;

        currentTelegramLinked = Boolean(data.telegramLinked);
        notificationSettings = data.settings || {};
        botConfig = data.botConfig || {};

        // 1. Configure bot and connect links
        const tgUrl = data.telegramBotUrl || currentUser?.telegram_bot_url || "https://t.me/";
        const tgConnectBtn = document.getElementById("tg-connect-btn");
        if (tgConnectBtn) tgConnectBtn.href = tgUrl;

        const botUser = botConfig.botUsername || "menfess_bot";
        const botId = botConfig.botUserId || "";
        const followUrl = `https://x.com/intent/follow?screen_name=${encodeURIComponent(botUser)}`;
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
        const res = await fetch("/v1/analytics/notifications/verify-status");
        if (!res.ok) return;
        const data = await res.json();

        const wasTgReady = currentTelegramLinked;
        const wasXDmReady = Boolean(notificationSettings?.xDmVerified);

        currentTelegramLinked = Boolean(data.telegramLinked);
        if (data.verified || data.settings?.xDmVerified) {
          notificationSettings = {
            ...notificationSettings,
            xDmVerified: true,
            xDmOptinAt: data.optinAt || data.settings?.xDmOptinAt || new Date().toISOString(),
          };
        }

        applyChannelLockState(currentTelegramLinked, notificationSettings?.xDmVerified);
        updateOptinUI(notificationSettings);

        const currentActive = document.querySelector('input[name="notif_channel"]:checked')?.value || notificationSettings?.channel || "none";
        updateNotifSummary(currentActive);

        if (!wasTgReady && currentTelegramLinked && !silent) {
          alert("✅ Akun Telegram berhasil tersambung! Opsi 'Telegram Saja' sekarang terbuka dan siap dipilih.");
        }

        if (!wasXDmReady && notificationSettings?.xDmVerified) {
          stopAutoCheck();
          alert("✅ Bot X berhasil terverifikasi otomatis! Opsi 'Bot X (DM)' sekarang terbuka dan siap dipilih.");
        } else if (!silent) {
          if (notificationSettings?.xDmVerified) {
            alert("✅ Bot X sudah terverifikasi dan siap digunakan.");
          } else {
            const botName = botConfig?.botUsername || "menfess_bot";
            alert(`ℹ️ Pesan belum terdeteksi. Pastikan Anda sudah follow @${botName} dan mengirim minimal 1 pesan DM di X. Jika akun X Anda digembok (private), Anda dapat menggunakan tombol 'Konfirmasi Manual'.`);
          }
        }
      } catch (err) {
        if (!silent) console.error("checkBotVerification error:", err);
      }
    }

    function startAutoCheck() {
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

    function openActivationModal(targetChannel) {
      if (!notifModal) return;

      const botUser = botConfig?.botUsername || "menfess_bot";
      const botId = botConfig?.botUserId || "";
      const followUrl = `https://x.com/intent/follow?screen_name=${encodeURIComponent(botUser)}`;
      const dmText = encodeURIComponent("Halo, saya menyetujui bot mengirimkan notifikasi unfollow ke akun saya.");
      const dmUrl = botId
        ? `https://x.com/messages/compose?recipient_id=${encodeURIComponent(botId)}&text=${dmText}`
        : `https://x.com/${encodeURIComponent(botUser)}`;
      const tgUrl = botConfig?.telegramBotUrl || currentUser?.telegram_bot_url || "https://t.me/";

      if (targetChannel === "x_dm") {
        if (notifModalIcon) notifModalIcon.textContent = "🤖";
        if (notifModalHeading) notifModalHeading.textContent = "Aktivasi Bot X (Direct Message)";
        if (notifModalDesc) {
          notifModalDesc.textContent =
            "Aturan X mewajibkan 2 langkah ini agar bot diizinkan mengirim notifikasi unfollow ke DM Anda tanpa terfilter spam:";
        }
        if (notifModalBody) {
          notifModalBody.innerHTML = `
            <div style="display: flex; flex-direction: column; gap: 0.65rem; background: var(--surface-2); padding: 0.85rem; border-radius: var(--radius-md); border: 1px solid var(--line);">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap;">
                <div>
                  <strong style="font-size: 0.85rem; display: block; color: var(--ink);">Langkah 1: Follow Bot</strong>
                  <span class="meta" style="font-size: 0.74rem;">Agar DM bot tidak masuk ke Message Requests</span>
                </div>
                <a class="btn btn-sm" href="${followUrl}" target="_blank" rel="noopener noreferrer" style="font-size: 0.78rem;">
                  👤 1. Follow @${botUser} ↗
                </a>
              </div>
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap; border-top: 1px dashed var(--line); padding-top: 0.65rem;">
                <div>
                  <strong style="font-size: 0.85rem; display: block; color: var(--ink);">Langkah 2: Kirim Pesan DM</strong>
                  <span class="meta" style="font-size: 0.74rem;">Kirim minimal 1 pesan persetujuan ke bot</span>
                </div>
                <a class="btn btn-sm" href="${dmUrl}" target="_blank" rel="noopener noreferrer" style="font-size: 0.78rem; color: #38bdf8; border-color: rgba(56, 189, 248, 0.4); background: rgba(56, 189, 248, 0.12);">
                  💬 2. Kirim Pesan ke Bot ↗
                </a>
              </div>
            </div>
            <p class="meta" style="margin: 0.75rem 0 0; font-size: 0.78rem; color: #fbbf24; font-weight: 500;">
              ⚡ Sudah menyelesaikan 2 langkah di atas? Klik tombol hijau di bawah untuk langsung memverifikasi &amp; mengaktifkan saluran.
            </p>
          `;
        }

        if (notifModalConfirm) {
          notifModalConfirm.textContent = "✅ Sudah, Verifikasi & Aktifkan Sekarang";
          notifModalConfirm.onclick = async () => {
            notifModalConfirm.disabled = true;
            notifModalConfirm.textContent = "Mengaktifkan...";
            try {
              const res = await fetch("/v1/analytics/notifications/verify-bot", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
              });
              const data = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(data.message || "Gagal mengonfirmasi Bot X");

              notificationSettings = {
                ...notificationSettings,
                xDmVerified: true,
                xDmOptinAt: data.optinAt || new Date().toISOString(),
                channel: "x_dm",
              };

              await fetch("/v1/analytics/notifications", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ channel: "x_dm" }),
              });

              applyChannelLockState(currentTelegramLinked, true);
              updateOptinUI(notificationSettings);
              const radioXDm = document.getElementById("radio-channel-xdm");
              if (radioXDm) radioXDm.checked = true;
              updateNotifSummary("x_dm");
              toggleBotOptinPanel("x_dm");
              closeActivationModal();
              alert("✅ Saluran Bot X (DM) berhasil diaktifkan dan disimpan!");
            } catch (err) {
              alert("Gagal mengaktifkan: " + err.message);
            } finally {
              notifModalConfirm.disabled = false;
              notifModalConfirm.textContent = "✅ Sudah, Verifikasi & Aktifkan Sekarang";
            }
          };
        }
      } else if (targetChannel === "telegram") {
        if (notifModalIcon) notifModalIcon.textContent = "✈️";
        if (notifModalHeading) notifModalHeading.textContent = "Sambungkan Akun Telegram";
        if (notifModalDesc) {
          notifModalDesc.textContent =
            "Notifikasi peringatan unfollow akan dikirim langsung ke obrolan Telegram Anda. Silakan sambungkan akun Anda ke bot kami:";
        }
        if (notifModalBody) {
          notifModalBody.innerHTML = `
            <div style="display: flex; flex-direction: column; gap: 0.65rem; background: var(--surface-2); padding: 0.85rem; border-radius: var(--radius-md); border: 1px solid var(--line);">
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap;">
                <div>
                  <strong style="font-size: 0.85rem; display: block; color: var(--ink);">Buka Obrolan Bot Telegram</strong>
                  <span class="meta" style="font-size: 0.74rem;">Tekan tombol Start (/start) di dalam bot</span>
                </div>
                <a class="btn btn-sm btn-connect-tg" href="${tgUrl}" target="_blank" rel="noopener noreferrer" style="font-size: 0.8rem; background: rgba(56, 189, 248, 0.15); color: #38bdf8; border-color: rgba(56, 189, 248, 0.4);">
                  ✈️ Buka Bot Telegram ↗
                </a>
              </div>
            </div>
            <p class="meta" style="margin: 0.75rem 0 0; font-size: 0.78rem; color: #fbbf24; font-weight: 500;">
              ⚡ Sudah menekan Start di bot Telegram? Klik tombol di bawah untuk memeriksa sambungan &amp; mengaktifkan.
            </p>
          `;
        }

        if (notifModalConfirm) {
          notifModalConfirm.textContent = "🔄 Cek Sambungan & Aktifkan";
          notifModalConfirm.onclick = async () => {
            notifModalConfirm.disabled = true;
            notifModalConfirm.textContent = "Memeriksa...";
            try {
              const res = await fetch("/v1/analytics/notifications/verify-status");
              const data = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(data.message || "Gagal memeriksa status Telegram");

              if (!data.telegramLinked) {
                alert("⚠️ Akun Telegram belum terdeteksi tersambung. Pastikan Anda telah menekan 'Start' di bot Telegram kami, lalu klik tombol ini kembali.");
                return;
              }

              currentTelegramLinked = true;
              notificationSettings = {
                ...notificationSettings,
                channel: "telegram",
              };

              await fetch("/v1/analytics/notifications", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ channel: "telegram" }),
              });

              applyChannelLockState(true, notificationSettings?.xDmVerified);
              updateOptinUI(notificationSettings);
              const radioTg = document.getElementById("radio-channel-telegram");
              if (radioTg) radioTg.checked = true;
              updateNotifSummary("telegram");
              toggleBotOptinPanel("telegram");
              closeActivationModal();
              alert("✅ Akun Telegram berhasil tersambung dan saluran notifikasi telah aktif!");
            } catch (err) {
              alert("Gagal mengaktifkan: " + err.message);
            } finally {
              notifModalConfirm.disabled = false;
              notifModalConfirm.textContent = "🔄 Cek Sambungan & Aktifkan";
            }
          };
        }
      } else if (targetChannel === "both") {
        const isTgOk = currentTelegramLinked;
        const isXOk = Boolean(notificationSettings?.xDmVerified);

        if (notifModalIcon) notifModalIcon.textContent = "⚡";
        if (notifModalHeading) notifModalHeading.textContent = "Aktivasi Notifikasi Keduanya";
        if (notifModalDesc) {
          notifModalDesc.textContent =
            "Saluran ini memerlukan koneksi Telegram dan izin Bot X (DM). Selesaikan langkah yang belum lengkap:";
        }

        let bodyHtml = `<div style="display: flex; flex-direction: column; gap: 0.65rem; background: var(--surface-2); padding: 0.85rem; border-radius: var(--radius-md); border: 1px solid var(--line);">`;
        if (!isTgOk) {
          bodyHtml += `
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap;">
              <div>
                <strong style="font-size: 0.85rem; display: block; color: var(--ink);">Syarat 1: Sambungkan Telegram</strong>
                <span class="meta" style="font-size: 0.74rem;">Buka bot dan tekan tombol Start</span>
              </div>
              <a class="btn btn-sm btn-connect-tg" href="${tgUrl}" target="_blank" rel="noopener noreferrer" style="font-size: 0.78rem; background: rgba(56, 189, 248, 0.15); color: #38bdf8; border-color: rgba(56, 189, 248, 0.4);">
                ✈️ Buka Telegram ↗
              </a>
            </div>
          `;
        }
        if (!isXOk) {
          bodyHtml += `
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap; ${!isTgOk ? "border-top: 1px dashed var(--line); padding-top: 0.65rem;" : ""}">
              <div>
                <strong style="font-size: 0.85rem; display: block; color: var(--ink);">Syarat 2: Izin Bot X (DM)</strong>
                <span class="meta" style="font-size: 0.74rem;">Follow @${botUser} &amp; kirim pesan DM</span>
              </div>
              <div style="display: flex; gap: 0.35rem; flex-wrap: wrap;">
                <a class="btn btn-sm" href="${followUrl}" target="_blank" rel="noopener noreferrer" style="font-size: 0.74rem;">Follow ↗</a>
                <a class="btn btn-sm" href="${dmUrl}" target="_blank" rel="noopener noreferrer" style="font-size: 0.74rem; color: #38bdf8;">Kirim DM ↗</a>
              </div>
            </div>
          `;
        }
        bodyHtml += `</div>
          <p class="meta" style="margin: 0.75rem 0 0; font-size: 0.78rem; color: #fbbf24; font-weight: 500;">
            ⚡ Sudah menyelesaikan syarat di atas? Klik tombol di bawah untuk memverifikasi &amp; mengaktifkan keduanya.
          </p>
        `;
        if (notifModalBody) notifModalBody.innerHTML = bodyHtml;

        if (notifModalConfirm) {
          notifModalConfirm.textContent = "✅ Verifikasi & Aktifkan Keduanya";
          notifModalConfirm.onclick = async () => {
            notifModalConfirm.disabled = true;
            notifModalConfirm.textContent = "Memverifikasi...";
            try {
              // 1. Verify Telegram if not yet ready
              if (!currentTelegramLinked) {
                const resTg = await fetch("/v1/analytics/notifications/verify-status");
                const dataTg = await resTg.json().catch(() => ({}));
                if (!dataTg.telegramLinked) {
                  alert("⚠️ Akun Telegram belum tersambung. Pastikan Anda telah menekan 'Start' di bot Telegram.");
                  return;
                }
                currentTelegramLinked = true;
              }

              // 2. Verify Bot X if not yet ready
              if (!notificationSettings?.xDmVerified) {
                const resX = await fetch("/v1/analytics/notifications/verify-bot", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                });
                const dataX = await resX.json().catch(() => ({}));
                if (!resX.ok) throw new Error(dataX.message || "Gagal verifikasi Bot X");
                notificationSettings = {
                  ...notificationSettings,
                  xDmVerified: true,
                  xDmOptinAt: dataX.optinAt || new Date().toISOString(),
                };
              }

              // 3. Save "both" channel
              notificationSettings = {
                ...notificationSettings,
                channel: "both",
              };
              await fetch("/v1/analytics/notifications", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ channel: "both" }),
              });

              applyChannelLockState(true, true);
              updateOptinUI(notificationSettings);
              const radioBoth = document.getElementById("radio-channel-both");
              if (radioBoth) radioBoth.checked = true;
              updateNotifSummary("both");
              toggleBotOptinPanel("both");
              closeActivationModal();
              alert("✅ Saluran notifikasi 'Keduanya' berhasil diaktifkan dan disimpan!");
            } catch (err) {
              alert("Gagal: " + err.message);
            } finally {
              notifModalConfirm.disabled = false;
              notifModalConfirm.textContent = "✅ Verifikasi & Aktifkan Keduanya";
            }
          };
        }
      }

      notifModal.hidden = false;
      notifModal.classList.add("is-open");
    }

    // Handle radio channel change & click interception
    channelRadios.forEach((radio) => {
      // Intercept click: if requirements not fulfilled, trigger activation modal
      radio.addEventListener("click", (e) => {
        const val = radio.value;
        if (val === "telegram" && !currentTelegramLinked) {
          e.preventDefault();
          openActivationModal("telegram");
          return;
        }
        if (val === "x_dm" && !notificationSettings?.xDmVerified) {
          e.preventDefault();
          openActivationModal("x_dm");
          return;
        }
        if (val === "both") {
          const isTgOk = currentTelegramLinked;
          const isXOk = Boolean(notificationSettings?.xDmVerified);
          if (!isTgOk || !isXOk) {
            e.preventDefault();
            openActivationModal("both");
            return;
          }
        }
      });

      // If requirements fulfilled, change event fires and saves to server
      radio.addEventListener("change", async (e) => {
        const selected = e.target.value;
        toggleBotOptinPanel(selected);
        updateNotifSummary(selected);

        try {
          const res = await fetch("/v1/analytics/notifications", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ channel: selected }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.message || "Gagal menyimpan pengaturan");
          notificationSettings = data.settings || {};
        } catch (err) {
          alert(err.message);
          // Revert to previously saved channel
          const prev = notificationSettings?.channel || "none";
          channelRadios.forEach((r) => {
            r.checked = r.value === prev;
          });
          updateNotifSummary(prev);
          toggleBotOptinPanel(prev);
        }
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

    // Manual confirm button in Bot X action box (opens activation modal)
    const xdmManualConfirmBtn = document.getElementById("xdm-manual-confirm-btn");
    xdmManualConfirmBtn?.addEventListener("click", () => {
      openActivationModal("x_dm");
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
        const res = await fetch("/v1/analytics/notifications/test-send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channel: selectedChannel }),
        });
        const data = await res.json().catch(() => ({}));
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

      try {
        const res = await fetch("/v1/me/pay-code", { method: "POST" });
        const data = await res.json().catch(() => ({}));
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
        const res = await fetch("/v1/me/pay-claim", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        });
        const data = await res.json().catch(() => ({}));
        if (topupClaimMsg) {
          topupClaimMsg.className = `msg ${res.ok && data.matched ? "ok" : "err"}`;
          topupClaimMsg.textContent = data.message || (res.ok ? "Berhasil klaim!" : "Gagal klaim.");
        }
        if (res.ok && data.matched) {
          const meRes = await fetch("/v1/me");
          if (meRes.ok) {
            const meData = await meRes.json();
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

    // Start initialization
    initAuth();
  }) ();

