// public/analytics.js - Creator Studio & Unfollow Tracker
(function () {
  "use strict";

  let currentUser = null;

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

  const unfollowList = document.getElementById("unfollow-list");
  const unfollowSubBtn = document.getElementById("unfollow-sub-btn");
  const postList = document.getElementById("post-list");
  const ledgerMeta = document.getElementById("ledger-meta");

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

    });
  });

  // Helper format number
  function formatNumber(num) {
    if (num === null || num === undefined) return "-";
    return Number(num).toLocaleString("id-ID");
  }

  // Format Delta UI
  const kindLabel = {
    original: "Original",
    reply: "Balasan",
    quote: "Kutipan",
    repost: "Repost",
    link: "Berisi tautan",
  };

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
      loadStudio();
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

  async function loadStudio() {
    await Promise.all([loadLedger(), loadUnfollows()]);
  }

  async function loadLedger() {
    postList.innerHTML = `<div class="meta" style="text-align: center; padding: 2rem 0;">Mengambil posting dari X...</div>`;
    try {
      const res = await fetch("/v1/analytics/originality");
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err.code === "AUTH_X_DENIED" || err.code === "LINK_X_REQUIRED") {
          showGuestState();
          return;
        }
        throw new Error(err.message || "Gagal membaca posting");
      }
      const data = await res.json();
      const counts = data.counts || {};
      for (const kind of ["original", "quote", "repost", "link"]) {
        const node = document.getElementById(`kpi-${kind}`);
        if (node) node.textContent = formatNumber(counts[kind] ?? 0);
      }
      const postsForSum = data.posts || [];
      const premiumTotal = postsForSum.reduce((sum, post) => sum + (post.premium || 0), 0);
      const regularTotal = postsForSum.reduce((sum, post) => sum + (post.regular || 0), 0);
      const premiumNode = document.getElementById("kpi-premium");
      const regularNode = document.getElementById("kpi-regular");
      if (premiumNode) premiumNode.textContent = formatNumber(premiumTotal);
      if (regularNode) regularNode.textContent = formatNumber(regularTotal);
      const cap = data.capped ? " Pembacaan berhenti di 300 posting terbaru." : "";
      ledgerMeta.textContent = `${formatNumber((data.posts || []).length)} posting non-balasan dari ${data.days ?? 90} hari.${cap}`;
      const posts = (data.posts || []).filter((post) => post.kind !== "reply");
      if (posts.length === 0) {
        postList.innerHTML = `<div class="meta" style="text-align: center; padding: 2rem 0;">Tidak ada posting dalam 90 hari terakhir.</div>`;
        return;
      }
      postList.innerHTML = posts
        .map((post) => {
          const when = post.createdAt
            ? new Date(post.createdAt).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })
            : "";
          return `<article class="tweet-perf-card">
            <div class="meta" style="font-size: 0.75rem;">${escapeHtml(kindLabel[post.kind] || post.kind)} · ${escapeHtml(when)}</div>
            <div class="tweet-perf-text">${escapeHtml(post.text)}</div>
            <div class="tweet-metrics-row">
              <span class="tweet-metric-pill">Premium ${formatNumber(post.premium)}</span>
              <span class="tweet-metric-pill">Biasa ${formatNumber(post.regular)}</span>
            </div>
          </article>`;
        })
        .join("");
    } catch (err) {
      postList.innerHTML = `<div class="meta" style="text-align: center; padding: 2rem 0;">${escapeHtml(err.message)}</div>`;
    }
  }

  async function loadUnfollows() {
    try {
      const res = await fetch("/v1/analytics/overview");
      if (!res.ok) return;
      const data = await res.json();
      if (unfollowSubBtn) {
        unfollowSubBtn.textContent = data.unfollowSubscribed ? "Jejak unfollow terdaftar" : "Daftarkan jejak unfollow";
        unfollowSubBtn.disabled = Boolean(data.unfollowSubscribed);
      }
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

  unfollowSubBtn?.addEventListener("click", async () => {
    unfollowSubBtn.disabled = true;
    unfollowSubBtn.textContent = "Mendaftarkan...";
    try {
      const res = await fetch("/v1/analytics/unfollow-subscription", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Gagal mendaftar");
      unfollowSubBtn.textContent = data.already ? "Jejak unfollow terdaftar" : "Jejak unfollow terdaftar";
    } catch (err) {
      unfollowSubBtn.disabled = false;
      unfollowSubBtn.textContent = "Daftarkan jejak unfollow";
      alert(err.message);
    }
  });

  syncBtn?.addEventListener("click", async () => {
    syncBtn.disabled = true;
    syncText.textContent = "Memperbarui...";
    try {
      await loadStudio();
      syncText.textContent = "Catatan diperbarui";
      setTimeout(() => {
        syncText.textContent = "Perbarui catatan";
      }, 2000);
    } catch (err) {
      syncText.textContent = "Perbarui catatan";
    } finally {
      syncBtn.disabled = false;
    }
  });

  // Start initialization
  initAuth();
})();

