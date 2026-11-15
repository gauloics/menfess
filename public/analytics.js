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

  const channelLabels = {
    none: "Nonaktif",
    telegram: "Telegram Saja",
    x_dm: "Bot X DM",
    both: "Telegram & X DM",
  };

  function updateNotifSummary(channel) {
    const summary = document.getElementById("notif-active-summary");
    if (summary) {
      summary.textContent = channelLabels[channel] || "Nonaktif";
      summary.style.color = channel === "none" ? "var(--muted)" : "var(--accent)";
    }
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
    const recheckOptinBtn = document.getElementById("recheck-optin-btn");
    const testNotifBtn = document.getElementById("test-notif-btn");
    const tgNotConnectedHint = document.getElementById("tg-not-connected-hint");
    const tgConnectBtn = document.getElementById("tg-connect-btn");

    let botConfig = null;
    let notificationSettings = null;
    let autoCheckTimer = null;
    let autoCheckAttempts = 0;

    async function loadNotificationSettings() {
      try {
        const res = await fetch("/v1/analytics/notifications");
        if (!res.ok) return;
        const data = await res.json();
        if (!data.ok) return;

        notificationSettings = data.settings || {};
        botConfig = data.botConfig || {};

        // 1. Update radio button
        const activeChannel = notificationSettings.channel || "none";
        channelRadios.forEach((r) => {
          r.checked = r.value === activeChannel;
        });
        updateNotifSummary(activeChannel);

        // 2. Telegram status
        if (data.telegramLinked) {
          if (tgNotConnectedHint) tgNotConnectedHint.hidden = true;
        } else {
          if (tgNotConnectedHint) tgNotConnectedHint.hidden = false;
          if (tgConnectBtn && currentUser?.telegram_bot_url) {
            tgConnectBtn.href = currentUser.telegram_bot_url;
          }
        }

        // 3. Configure bot links
        const botUser = botConfig.botUsername || "menfess_bot";
        const botId = botConfig.botUserId || "";
        if (botFollowLink) {
          botFollowLink.href = `https://x.com/intent/follow?screen_name=${encodeURIComponent(botUser)}`;
          botFollowLink.textContent = `Follow @${botUser} ↗`;
        }
        if (botDmLink) {
          const text = encodeURIComponent("Halo, saya menyetujui bot mengirimkan notifikasi unfollow ke akun saya.");
          botDmLink.href = botId
            ? `https://x.com/messages/compose?recipient_id=${encodeURIComponent(botId)}&text=${text}`
            : `https://x.com/${encodeURIComponent(botUser)}`;
        }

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
      const activeChannel = document.querySelector('input[name="notif_channel"]:checked')?.value || "none";
      if (activeChannel !== "x_dm" && activeChannel !== "both") return;
      if (notificationSettings?.xDmVerified) return;

      try {
        const res = await fetch("/v1/analytics/notifications/verify-status");
        if (!res.ok) return;
        const data = await res.json();
        if (data.verified) {
          notificationSettings = data.settings || {
            ...notificationSettings,
            xDmVerified: true,
            xDmOptinAt: data.optinAt || new Date().toISOString(),
          };
          updateOptinUI(notificationSettings);
          stopAutoCheck();
          if (data.autoVerified && !silent) {
            alert("✅ Bot X berhasil terverifikasi otomatis! Bot sekarang siap mengirimkan notifikasi.");
          }
        }
      } catch (err) {
        if (!silent) console.error("checkBotVerification error:", err);
      }
    }

    function startAutoCheck() {
      if (botAutoCheckHint) botAutoCheckHint.hidden = false;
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
    }

    // Handle radio channel change
    channelRadios.forEach((radio) => {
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

    // Window focus & visibility detection: automatically verify when user returns from X / Mini App
    window.addEventListener("focus", () => {
      checkBotVerification(true);
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        checkBotVerification(true);
      }
    });

    // Handle test notification send button
    testNotifBtn?.addEventListener("click", async () => {
      const selectedChannel = document.querySelector('input[name="notif_channel"]:checked')?.value || "none";
      if (selectedChannel === "none") {
        alert("Pilih salah satu saluran notifikasi aktif (Telegram, Bot X DM, atau Keduanya) sebelum melakukan tes.");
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

