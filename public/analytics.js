// public/analytics.js - Creator Studio & Unfollow Tracker
(function () {
  "use strict";

  let currentUser = null;
  let cachedOverview = null;
  let tweetsLoaded = false;

  // DOM Elements
  const authSlot = document.getElementById("auth-slot");
  const studioAuthWarn = document.getElementById("studio-auth-warn");
  const warnTitle = document.getElementById("warn-title");
  const warnDesc = document.getElementById("warn-desc");
  const warnActionBtn = document.getElementById("warn-action-btn");
  const studioContent = document.getElementById("studio-content");

  const syncBtn = document.getElementById("sync-btn");
  const syncIcon = document.getElementById("sync-icon");
  const syncText = document.getElementById("sync-text");

  const kpiFollowers = document.getElementById("kpi-followers");
  const kpiDeltaFollowers = document.getElementById("kpi-delta-followers");
  const kpiFollowing = document.getElementById("kpi-following");
  const kpiDeltaFollowing = document.getElementById("kpi-delta-following");
  const kpiTweets = document.getElementById("kpi-tweets");
  const kpiDeltaTweets = document.getElementById("kpi-delta-tweets");
  const kpiUnfollows = document.getElementById("kpi-unfollows");

  const unfollowList = document.getElementById("unfollow-list");
  const badgeUnfollowCount = document.getElementById("badge-unfollow-count");
  const testUnfollowBtn = document.getElementById("test-unfollow-btn");

  const tweetList = document.getElementById("tweet-list");
  const bestTimeSlots = document.getElementById("best-time-slots");
  const historyTbody = document.getElementById("history-tbody");

  // Tab switching
  const tabButtons = document.querySelectorAll(".studio-tab-btn");
  const tabPanes = document.querySelectorAll(".tab-pane");

  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.getAttribute("data-tab");
      tabButtons.forEach((b) => b.classList.remove("active"));
      tabPanes.forEach((p) => (p.hidden = true));

      btn.classList.add("active");
      const targetPane = document.getElementById(targetId);
      if (targetPane) targetPane.hidden = false;

      if (targetId === "tab-tweets" && !tweetsLoaded) {
        loadTopTweets();
      }
    });
  });

  // Helper format number
  function formatNumber(num) {
    if (num === null || num === undefined) return "-";
    return Number(num).toLocaleString("id-ID");
  }

  // Format Delta UI
  function renderDelta(val, noun) {
    if (val > 0) {
      return `<span class="delta-up">▲ +${formatNumber(val)} ${noun}</span>`;
    }
    if (val < 0) {
      return `<span class="delta-down">▼ ${formatNumber(val)} ${noun}</span>`;
    }
    return `<span class="delta-neutral">● 0 ${noun}</span>`;
  }

  // Render Auth Header Bar
  function renderAuthProfile(user) {
    if (!user) {
      authSlot.innerHTML = `
        <div class="user-box" style="margin-bottom: 1.25rem; display: flex; justify-content: space-between; align-items: center;">
          <span class="meta">Mode Tamu — belum login</span>
          <a class="btn btn-sm" href="/v1/auth/sender/login?return_to=/analytics" style="text-decoration: none;">Masuk dengan X</a>
        </div>
      `;
      return;
    }

    const avatar = user.profile.avatar_url || "https://abs.twimg.com/sticky/default_profile_images/default_profile_bigger.png";
    const name = escapeHtml(user.profile.name || "Kreator");
    const handle = user.profile.handle ? `@${escapeHtml(user.profile.handle)}` : "";
    const credits = formatNumber(user.credits ?? 0);

    authSlot.innerHTML = `
      <div class="user-box" style="margin-bottom: 1.25rem;">
        <div class="user-profile">
          <img src="${avatar}" class="avatar" alt="${name}" onerror="this.src='https://abs.twimg.com/sticky/default_profile_images/default_profile_bigger.png';" />
          <div class="user-meta">
            <strong>${name}</strong>
            <span class="handle">${handle}</span>
          </div>
        </div>
        <div style="display: flex; align-items: center; gap: 0.65rem;">
          <div class="chip" style="background: rgba(245, 158, 11, 0.12); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.3); font-weight: 600;">
            ⚡ ${credits} Kredit
          </div>
          <button type="button" class="btn-ghost btn-sm" id="logout-btn" title="Keluar">Keluar</button>
        </div>
      </div>
    `;

    document.getElementById("logout-btn")?.addEventListener("click", async () => {
      await fetch("/v1/auth/logout", { method: "POST" });
      window.location.reload();
    });
  }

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
      renderAuthProfile(data);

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
      loadOverview();
    } catch (err) {
      console.error("Failed to load user:", err);
      showGuestState();
    }
  }

  function showGuestState() {
    renderAuthProfile(null);
    warnTitle.textContent = "Login X Diperlukan";
    warnDesc.textContent = "Masuk dengan akun X Anda untuk membaca metrik analitik akun secara langsung dan aman.";
    warnActionBtn.textContent = "Masuk dengan X";
    warnActionBtn.href = "/v1/auth/sender/login?return_to=/analytics";
    studioAuthWarn.hidden = false;
    studioContent.hidden = true;
  }

  function showNeedXLink() {
    warnTitle.textContent = "Tautkan Akun X Anda";
    warnDesc.textContent = "Anda sedang login lewat Telegram. Tautkan akun X Anda terlebih dahulu untuk membuka studio analitik.";
    warnActionBtn.textContent = "Tautkan Akun X Sekarang";
    warnActionBtn.href = "/";
    studioAuthWarn.hidden = false;
    studioContent.hidden = true;
  }

  // Fetch Studio Overview
  async function loadOverview() {
    try {
      const res = await fetch("/v1/analytics/overview");
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err.code === "AUTH_X_DENIED" || err.code === "AUTH_REQUIRED" || err.code === "LINK_X_REQUIRED") {
          showGuestState();
          return;
        }
        throw new Error(err.message || "Gagal memuat analitik");
      }

      const data = await res.json();
      if (!data.ok) return;

      cachedOverview = data;
      renderKPIs(data);
      renderUnfollowList(data.unfollows || []);
      renderHistoryTable(data.history || []);
    } catch (err) {
      console.error("Overview error:", err);
    }
  }

  function renderKPIs(data) {
    const cur = data.current || {};
    const deltas = data.deltas || {};
    const stats = data.unfollowStats || {};

    kpiFollowers.textContent = formatNumber(cur.followersCount ?? 0);
    kpiDeltaFollowers.innerHTML = renderDelta(deltas.followers ?? 0, "hari ini");

    kpiFollowing.textContent = formatNumber(cur.followingCount ?? 0);
    kpiDeltaFollowing.innerHTML = renderDelta(deltas.following ?? 0, "hari ini");

    kpiTweets.textContent = formatNumber(cur.tweetCount ?? 0);
    kpiDeltaTweets.innerHTML = renderDelta(deltas.tweets ?? 0, "hari ini");

    const unfollowCount = stats.recentUnfollows ?? 0;
    kpiUnfollows.textContent = formatNumber(unfollowCount);

    if (unfollowCount > 0) {
      badgeUnfollowCount.textContent = String(unfollowCount);
      badgeUnfollowCount.style.display = "inline-block";
    } else {
      badgeUnfollowCount.style.display = "none";
    }
  }

  function renderUnfollowList(events) {
    if (!events || events.length === 0) {
      unfollowList.innerHTML = `
        <div class="meta" style="text-align: center; padding: 2.5rem 1rem;">
          <div style="font-size: 2rem; margin-bottom: 0.5rem;">🎉</div>
          <strong style="color: var(--ink);">Tidak ada unfollower yang terdeteksi!</strong>
          <p style="margin: 0.35rem 0 0;">Semua follower masih setia mengikuti akun Anda. Riwayat akan otomatis tercatat saat ada akun yang berhenti follow.</p>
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
          ${
            ev.targetUsername
              ? `<a class="btn-ghost btn-sm" href="https://x.com/${encodeURIComponent(ev.targetUsername)}" target="_blank" rel="noopener noreferrer">Profil X ↗</a>`
              : ""
          }
        </div>
      `;
    });

    unfollowList.innerHTML = html;
  }

  function renderHistoryTable(history) {
    if (!history || history.length === 0) {
      historyTbody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align: center; padding: 1.5rem; color: var(--muted);">
            Belum ada riwayat metrik tersimpan. Klik Sinkronkan untuk mencatat snapshot pertama hari ini.
          </td>
        </tr>
      `;
      return;
    }

    let rows = "";
    // Show newest first in table
    const reversed = [...history].reverse();
    reversed.forEach((h) => {
      const growthCol =
        h.deltaFollowers > 0
          ? `<span class="delta-up">+${formatNumber(h.deltaFollowers)}</span>`
          : h.deltaFollowers < 0
            ? `<span class="delta-down">${formatNumber(h.deltaFollowers)}</span>`
            : `<span class="delta-neutral">0</span>`;

      rows += `
        <tr style="border-bottom: 1px solid rgba(255, 255, 255, 0.05);">
          <td style="padding: 0.65rem 0.5rem; font-family: var(--mono); font-size: 0.8rem; color: var(--ink);">${h.date}</td>
          <td style="padding: 0.65rem 0.5rem; font-weight: 600;">${formatNumber(h.followers)}</td>
          <td style="padding: 0.65rem 0.5rem;">${growthCol}</td>
          <td style="padding: 0.65rem 0.5rem; color: var(--muted);">${formatNumber(h.following)}</td>
          <td style="padding: 0.65rem 0.5rem; color: var(--muted);">${formatNumber(h.tweets)}</td>
        </tr>
      `;
    });

    historyTbody.innerHTML = rows;
  }

  // Load Top Performing Tweets
  async function loadTopTweets() {
    tweetList.innerHTML = `<div class="meta" style="text-align: center; padding: 2rem 0;">Mengambil tweet teratas dari X...</div>`;
    bestTimeSlots.innerHTML = `<span class="time-slot-pill">Menganalisis jam posting...</span>`;

    try {
      const res = await fetch("/v1/analytics/top-tweets");
      if (!res.ok) throw new Error("Gagal mengambil data tweet");
      const data = await res.json();
      if (!data.ok) throw new Error("Data tidak valid");

      tweetsLoaded = true;

      // Render Best Times
      const times = data.bestTimes || [];
      if (times.length > 0) {
        bestTimeSlots.innerHTML = times
          .map(
            (t) => `
          <span class="time-slot-pill">
            <span>⭐ ${escapeHtml(t.dayName)}</span>
            <span style="opacity: 0.85;">(${escapeHtml(t.hourRange)})</span>
          </span>
        `,
          )
          .join("");
      } else {
        bestTimeSlots.innerHTML = `<span class="time-slot-pill">Selasa (19:00 - 21:00 WIB)</span><span class="time-slot-pill">Kamis (12:00 - 13:30 WIB)</span>`;
      }

      // Render Tweet Cards
      const tweets = data.tweets || [];
      if (tweets.length === 0) {
        tweetList.innerHTML = `
          <div class="meta" style="text-align: center; padding: 2rem 0;">
            Belum ada postingan publik yang dapat dianalisis.
          </div>
        `;
        return;
      }

      let html = "";
      tweets.forEach((tw, index) => {
        const m = tw.metrics || {};
        const dateStr = new Date(tw.createdAt).toLocaleDateString("id-ID", {
          day: "numeric",
          month: "short",
          year: "numeric",
        });

        html += `
          <div class="tweet-perf-card">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem;">
              <span class="meta" style="font-size: 0.75rem;">Rank #${index + 1} &bull; ${dateStr}</span>
              <span class="score-badge">Skor: ${formatNumber(tw.engagementScore)}</span>
            </div>
            <div class="tweet-perf-text">${escapeHtml(tw.text)}</div>
            <div class="tweet-metrics-row">
              <span class="tweet-metric-pill" title="Suka">❤️ ${formatNumber(m.like_count)}</span>
              <span class="tweet-metric-pill" title="Repost / Retweet">🔁 ${formatNumber(m.retweet_count)}</span>
              <span class="tweet-metric-pill" title="Balasan">💬 ${formatNumber(m.reply_count)}</span>
              <span class="tweet-metric-pill" title="Kutipan">✍️ ${formatNumber(m.quote_count)}</span>
              ${m.bookmark_count ? `<span class="tweet-metric-pill" title="Bookmark">🔖 ${formatNumber(m.bookmark_count)}</span>` : ""}
              ${m.impression_count ? `<span class="tweet-metric-pill" title="Impresi / Views">👁️ ${formatNumber(m.impression_count)}</span>` : ""}
              ${tw.engagementRate !== null ? `<span class="chip" style="background: rgba(74, 222, 128, 0.12); color: #4ade80; font-size: 0.72rem; margin-left: auto;">${tw.engagementRate}% Rate</span>` : ""}
            </div>
          </div>
        `;
      });

      tweetList.innerHTML = html;
    } catch (err) {
      console.error("Top tweets error:", err);
      tweetList.innerHTML = `
        <div class="meta" style="text-align: center; padding: 2rem 0; color: var(--danger);">
          Gagal memuat data tweet dari X. Pastikan izin tweet.read aktif pada akun Anda.
        </div>
      `;
    }
  }

  // Handle Sync Button
  syncBtn?.addEventListener("click", async () => {
    syncBtn.disabled = true;
    syncText.textContent = "Menyinkronkan...";
    syncIcon.style.display = "inline-block";
    syncIcon.style.animation = "spin 1s linear infinite";

    try {
      const res = await fetch("/v1/analytics/sync", { method: "POST" });
      if (!res.ok) throw new Error("Gagal menyinkronkan");
      await loadOverview();
      if (tweetsLoaded) {
        await loadTopTweets();
      }
      syncText.textContent = "Tersinkron!";
      setTimeout(() => {
        syncText.textContent = "Sinkronkan";
      }, 2000);
    } catch (err) {
      alert("Gagal memperbarui metrik: " + err.message);
      syncText.textContent = "Sinkronkan";
    } finally {
      syncBtn.disabled = false;
      syncIcon.style.animation = "";
    }
  });

  // Handle Simulation Test Event Button
  testUnfollowBtn?.addEventListener("click", async () => {
    testUnfollowBtn.disabled = true;
    testUnfollowBtn.textContent = "Mencatat...";
    try {
      const sampleNames = ["Andi Pratama", "Bunga Melati", "Dimas Tech", "Citra Kirana", "Reza Developer"];
      const randomName = sampleNames[Math.floor(Math.random() * sampleNames.length)];
      const randomUser = randomName.toLowerCase().replace(/\s+/g, "_") + Math.floor(Math.random() * 90 + 10);

      const res = await fetch("/v1/analytics/test-event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: "unfollow",
          targetUsername: randomUser,
          targetDisplayName: randomName,
          isMutual: Math.random() > 0.5,
        }),
      });

      if (!res.ok) throw new Error("Gagal membuat simulasi");
      await loadOverview();
    } catch (err) {
      alert("Gagal melakukan simulasi: " + err.message);
    } finally {
      testUnfollowBtn.disabled = false;
      testUnfollowBtn.textContent = "⚡ Tes Simulasi";
    }
  });

  // Start initialization
  initAuth();
})();

