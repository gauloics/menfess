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
    await loadUnfollows();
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

  // Start initialization
  initAuth();
})();

