const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const tg = window.Telegram?.WebApp;
if (tg?.initData) {
  tg.ready();
  tg.expand();
}

const isTg = Boolean(tg?.initData);
const TG_LOGIN_HINT =
  "Gunakan username, email, atau nomor ponsel dan kata sandi akun X. Tombol 'Login Google' tidak didukung di Telegram Mini App karena tidak akan kembali ke aplikasi.";
const X_LOGIN_HINT = isTg ? TG_LOGIN_HINT : "";

const pathBase = location.pathname.startsWith("/b/")
  ? decodeURIComponent(location.pathname.slice(3).split("/")[0])
  : new URLSearchParams(location.search).get("base");

async function api(path, opts = {}) {
  const headers = { "content-type": "application/json", ...(opts.headers || {}) };
  if (tg?.initData) {
    headers["X-Telegram-Init-Data"] = tg.initData;
    if (pathBase) headers["X-Menfess-Base"] = pathBase;
  }
  const res = await fetch(path, {
    credentials: "include",
    ...opts,
    headers,
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

function setMsg(text, ok) {
  const el = $("status");
  if (!el) return;
  el.className = `msg ${ok ? "ok" : "err"}`;
  el.textContent = text;
}

function loginHref() {
  return `/v1/auth/x/start?return_to=${encodeURIComponent(location.pathname + location.search)}`;
}

const me = await api("/v1/me");
const authed = me.res.ok;
const profile = me.data.profile || {};
const handle = profile.handle ? `@${profile.handle}` : "";
const name = profile.name || (tg?.initData ? "Telegram" : "");
const cost = Number(me.data.credit_cost || 0);
let credits = Number(me.data.credits ?? 0);
let points = Number(me.data.points ?? 0);

function creditLabel() {
  return cost > 0 ? `Sisa kredit ${credits}` : `Kredit ${credits} · gratis`;
}

function paintCredits() {
  const line = $("credit-line");
  const lowCredit = cost > 0 && credits < 3;
  if (line) {
    line.textContent = creditLabel();
    line.classList.toggle("credit-low", lowCredit);
  }
  if ($("stat-credits")) {
    $("stat-credits").textContent = String(credits);
    $("stat-credits").classList.toggle("credit-low", lowCredit);
  }
  if ($("stat-points")) {
    $("stat-points").textContent = String(points);
  }
  const pay = me.data.pay || {};
  if ($("settings-pay-help") && pay.enabled && pay.page_url) {
    $("settings-pay-help").textContent = `Sisa ${credits} kredit · ${points} poin. 1 unit Trakteer = ${pay.credits_per_unit} kredit.`;
  }
}

async function refreshCredits() {
  const next = await api("/v1/me");
  if (!next.res.ok) return;
  const n = Number(next.data.credits ?? 0);
  const p = Number(next.data.points ?? 0);
  if (n === credits && p === points) return;
  credits = n;
  points = p;
  paintCredits();
}

function paintAuth() {
  if (authed) {
    const photo = profile.avatar_url
      ? `<img class="who-avatar" src="${esc(profile.avatar_url)}" alt="" width="44" height="44" />`
      : `<div class="who-avatar-fallback">${esc((name || handle || "U")[0].toUpperCase())}</div>`;
    const channelBadge = me.data.channel === "x"
      ? '<span class="chip chip-x">𝕏</span>'
      : '<span class="chip chip-tg">Telegram</span>';
    $("auth-slot").innerHTML = `
      <div class="who">
        ${photo}
        <div class="who-copy">
          <div class="who-name-row">
            <span class="name">${esc(name || "Pengirim")}</span>
            ${channelBadge}
          </div>
          <div class="handle">${esc(handle)}${profile.id ? ` · <span class="mono">${esc(profile.id)}</span>` : ""}</div>
          <button type="button" class="credit-pill" id="credit-line" title="Tukar kredit ke poin">${creditLabel()}</button>
        </div>
        <div class="who-actions">
          <a class="btn-ghost btn-sm profile-link" href="/profil">Tools X</a>
          <button type="button" class="btn-ghost btn-sm settings-btn" id="settings-btn">⚙️ Pengaturan</button>
        </div>
      </div>`;
    $("credit-line")?.addEventListener("click", openConvertModal);
    $("settings-btn")?.addEventListener("click", () => {
      showModal("settings-pop");
    });
    if ($("settings-session")) $("settings-session").hidden = Boolean(tg?.initData);
  } else {
    const descText = isTg ? esc(TG_LOGIN_HINT) : "Silakan masuk dengan akun X untuk mengirim menfess dan mengelola kredit.";
    $("auth-slot").innerHTML = `
      <section class="banner banner-warn" id="guest-auth-card">
        <div class="banner-icon" aria-hidden="true">🔒</div>
        <div class="banner-content">
          <strong>Login X Diperlukan</strong>
          <p class="banner-desc">${descText}</p>
        </div>
        <div class="banner-actions">
          <label class="terms-agreement" style="margin:0; font-size:0.78rem;">
            <input type="checkbox" id="guest-terms-chk" />
            <span>Saya menyetujui <a href="/terms" target="_blank" rel="noopener">Syarat &amp; Ketentuan</a> serta <a href="/privacy" target="_blank" rel="noopener">Kebijakan Privasi</a></span>
          </label>
          <div style="display:flex; gap:0.5rem; align-items:center; width:100%; justify-content:flex-end; flex-wrap:wrap;">
            <a class="btn btn-sm btn-warn disabled" id="guest-login-btn" href="${loginHref()}" style="text-decoration:none; white-space:nowrap;" aria-disabled="true">Masuk dengan X</a>
            <a class="btn-ghost btn-sm profile-link" href="/profil" style="white-space:nowrap;">Tools X</a>
          </div>
        </div>
      </section>`;
    const termsChk = $("guest-terms-chk");
    const loginBtn = $("guest-login-btn");
    termsChk?.addEventListener("change", () => {
      const agreed = Boolean(termsChk.checked);
      if (agreed) {
        loginBtn.classList.remove("disabled");
        loginBtn.removeAttribute("aria-disabled");
      } else {
        loginBtn.classList.add("disabled");
        loginBtn.setAttribute("aria-disabled", "true");
      }
    });
  }
}

function paintPaySettings() {
  const pay = me.data.pay || {};
  const on = Boolean(authed && pay.enabled && pay.page_url);
  if ($("settings-pay")) $("settings-pay").hidden = !on;
  if ($("settings-pay-help")) {
    $("settings-pay-help").textContent = on
      ? `Sisa ${credits} kredit. 1 unit Trakteer = ${pay.credits_per_unit} kredit.`
      : "";
  }
  if (on && $("pay-page")) $("pay-page").href = pay.page_url;
}

paintAuth();
paintLinkCard();
paintPaySettings();
paintCredits();
let xLinkWatcherTimer = null;
let pendingXAuthUrl = "";
let xLinkSentToChat = false;
if (authed && me.data.needs_x_link && $("home-x-warn")) $("home-x-warn").hidden = false;
if (authed && !me.data.telegram_linked && $("home-tg-warn")) {
  const box = $("home-tg-warn");
  const link = $("home-tg-link");
  const desc = $("home-tg-desc");
  box.hidden = false;
  if (me.data.telegram_bot_url && link) {
    link.href = me.data.telegram_bot_url;
    link.hidden = false;
  } else if (desc) {
    desc.textContent = "Bot Telegram belum dipasang. Notifikasi menyusul setelah bot global aktif.";
  }

  link?.addEventListener("click", (e) => {
    const url = me.data.telegram_bot_url;
    if (!url) return;
    if ($("home-tg-input-box")) $("home-tg-input-box").hidden = false;
    if (desc) desc.textContent = "Bot dibuka. Salin kode 6-digit dari bot lalu masukkan di bawah ini:";
    if (tg?.openTelegramLink) {
      e.preventDefault();
      tg.openTelegramLink(url);
    }
  });

  $("home-tg-toggle-input")?.addEventListener("click", () => {
    const ibox = $("home-tg-input-box");
    if (ibox) {
      ibox.hidden = !ibox.hidden;
      if (!ibox.hidden) $("home-tg-code")?.focus();
    }
  });

  $("home-tg-claim-btn")?.addEventListener("click", async () => {
    const input = $("home-tg-code");
    const code = (input?.value || "").trim();
    const msg = $("home-tg-msg");
    const btn = $("home-tg-claim-btn");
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
          msg.textContent = "✅ Berhasil tertaut! Memuat ulang…";
        }
        setTimeout(() => location.reload(), 1000);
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
  });

  watchTelegramLink();
}

function watchTelegramLink() {
  if (!authed || me.data.telegram_linked) return;
  const tick = async () => {
    const next = await api("/v1/me");
    if (next.res.ok && next.data.telegram_linked) location.reload();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") tick();
  });
  window.addEventListener("focus", () => tick());
}
if (authed) setInterval(refreshCredits, 4000);
if (authed && me.data.needs_x_link) watchXLink();
if (authed && (me.data.instant_detach || me.data.detach)) {
  const tickDetach = async () => {
    const next = await api("/v1/me");
    if (next.res.ok) {
      const wasInstant = Boolean(me.data.instant_detach);
      const isInstant = Boolean(next.data.instant_detach);
      const wasTg = Boolean(me.data.telegram_linked);
      const isTg = Boolean(next.data.telegram_linked);
      if (wasInstant !== isInstant || wasTg !== isTg) location.reload();
    }
  };
  setInterval(tickDetach, 3000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") tickDetach();
  });
}

function setLinkActions(mode) {
  const showLogin = mode === "need" && Boolean(tg?.initData);
  const showClaim = mode === "need" || mode === "optional";
  const showMake = mode === "optional";
  if ($("open-x-link")) $("open-x-link").hidden = !showLogin;
  if ($("make-code")) $("make-code").hidden = !showMake;
  for (const id of ["claim-label", "claim-code", "claim-btn", "link-code"]) {
    if ($(id)) $(id).hidden = !showClaim;
  }
}

function paintLinkCard() {
  if (!authed) return;
  const ids = me.data.identities || [];
  const channels = ids.map((i) => (i.channel === "x" ? "X" : "Telegram") + (i.handle ? ` @${i.handle}` : "")).join(" · ");
  const needsX = Boolean(me.data.needs_x_link);
  const hasTelegram = ids.some((i) => i.channel === "telegram");
  $("link-title").textContent = needsX ? "Wajib tautkan akun X" : "Tautan Telegram";
  if ($("link-card")) $("link-card").open = needsX;
  if (needsX) {
    setLinkActions("need");
    $("link-status").textContent = isTg ? TG_LOGIN_HINT : "Tautkan akun X Anda untuk mengaktifkan seluruh fitur.";
    $("claim-label").textContent = "Atau kode dari web (setelah masuk X)";
  } else if (me.data.channel === "x" && !hasTelegram) {
    setLinkActions("optional");
    $("link-status").textContent = "Opsional. Buat kode di sini, lalu masukkan di Mini App Telegram.";
    $("claim-label").textContent = "Kode dari Telegram (opsional)";
  } else {
    setLinkActions("done");
    $("link-status").textContent = channels ? `Tertaut: ${channels}` : "Akun sudah tertaut.";
    if ($("link-msg")) $("link-msg").textContent = "";
  }
  paintDetach();
}

function paintDetach() {
  const box = $("detach-box");
  if (!box) return;
  const ids = me.data.identities || [];
  const linked = ids.some((i) => i.channel === "x") && ids.some((i) => i.channel === "telegram");
  const pending = me.data.detach;
  const instant = me.data.instant_detach;
  if (!linked && !pending && !instant) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const instantBtn = $("detach-instant-start");
  const start = $("detach-start");
  const cancel = $("detach-cancel");

  if (instant) {
    if (instantBtn) instantBtn.hidden = true;
    if (start) start.hidden = true;
    if (cancel) cancel.hidden = false;
    const when = new Date(instant.expires_at).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
    $("detach-status").textContent =
      instant.target_channel === "telegram"
        ? `Menunggu persetujuan di obrolan Bot Telegram Anda... (hingga pukul ${when}). Seluruh kredit tetap tersimpan di akun X.`
        : `Menunggu konfirmasi login ulang akun X Anda... (hingga pukul ${when}). Seluruh kredit tetap tersimpan di akun Telegram.`;
    return;
  }

  if (pending) {
    if (instantBtn) instantBtn.hidden = true;
    if (start) start.hidden = true;
    if (cancel) cancel.hidden = false;
    const who = pending.channel === "x" ? "X" : "Telegram";
    const when = new Date(pending.execute_at).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
    $("detach-status").textContent = `Akun ${who} akan dilepas ${when}. Kredit dan riwayat tetap di akun yang bertahan. Pihak yang dilepas bisa membatalkan sebelum waktu itu.`;
    return;
  }

  if (cancel) cancel.hidden = true;
  if (instantBtn) {
    instantBtn.hidden = false;
    instantBtn.textContent = me.data.channel === "x" ? "⚡ Lepas Telegram Seketika" : "⚡ Lepas X Seketika";
  }
  if (start) {
    start.hidden = false;
    start.textContent = "Jadwalkan Jeda 72 Jam";
  }
  $("detach-status").textContent =
    me.data.channel === "x"
      ? "Pilih 'Lepas Seketika' untuk konfirmasi langsung di bot Telegram Anda tanpa jeda. Sisa kredit dan riwayat posting 100% tetap aman di akun X."
      : "Pilih 'Lepas Seketika' untuk verifikasi login akun X tanpa jeda. Sisa kredit dan riwayat posting 100% tetap aman di Telegram.";
}

$("settings-close")?.addEventListener("click", () => {
  hideModal("settings-pop");
});

$("logout")?.addEventListener("click", async () => {
  await api("/v1/auth/logout", { method: "POST" });
  location.reload();
});

$("make-code")?.addEventListener("click", async () => {
  const { res, data } = await api("/v1/me/link-code", { method: "POST" });
  $("link-msg").className = `msg ${res.ok ? "ok" : "err"}`;
  if (!res.ok) {
    $("link-msg").textContent = data.message || "Gagal membuat kode.";
    return;
  }
  $("link-code").textContent = `Kode: ${data.code} (10 menit). Buka saluran lain lalu masukkan kode ini.`;
  $("link-msg").textContent = "Kode siap.";
});

function openPendingXAuth() {
  const url = pendingXAuthUrl;
  if (!url) return;
  const tryBrowser = tg?.isVersionAtLeast?.("7.6") ? "chrome" : "";
  const options = { try_instant_view: false };
  if (tryBrowser) options.try_browser = tryBrowser;
  if (tg?.openLink) tg.openLink(url, options);
  else window.open(url, "_blank", "noopener");
}

function showXLinkReady() {
  hideModal("settings-pop");
  $("gate-title").textContent = "Buka login X";
  $("gate-body").textContent = isTg ? TG_LOGIN_HINT : "Tautkan akun X Anda untuk melanjutkan.";
  $("gate-claim-wrap").hidden = false;
  $("gate-login").hidden = true;
  const openX = $("gate-open-x");
  openX.hidden = false;
  openX.textContent = "Buka di browser ↗";
  syncGateTerms();
  const dismiss = $("gate-dismiss");
  dismiss.textContent = "Nanti";
  showModal("gate");
}

function watchXLink() {
  if (!tg?.initData || !me.data.needs_x_link) return;
  if (xLinkWatcherTimer) return;
  const tick = async () => {
    const next = await api("/v1/me");
    if (next.res.ok && !next.data.needs_x_link) location.reload();
  };
  xLinkWatcherTimer = setInterval(tick, 2000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") tick();
  });
  window.addEventListener("focus", () => tick());
}

async function startTelegramXLink() {
  if (pendingXAuthUrl) {
    openPendingXAuth();
    return;
  }
  const btns = [$("gate-open-x"), $("open-x-link"), $("home-x-link-btn")].filter(Boolean);
  btns.forEach((b) => {
    b.disabled = true;
    b.dataset.origText = b.textContent;
    b.textContent = "Menyiapkan…";
  });

  const showFeedback = (msg, isOk) => {
    if ($("gate-claim-msg")) {
      $("gate-claim-msg").className = `msg ${isOk ? "ok" : "err"}`;
      $("gate-claim-msg").textContent = msg;
    }
    if ($("link-msg")) {
      $("link-msg").className = `msg ${isOk ? "ok" : "err"}`;
      $("link-msg").textContent = msg;
    }
    setMsg(msg, isOk);
  };

  try {
    watchXLink();
    const body = {};
    if (pathBase) body.base = pathBase;
    const { res, data } = await api("/v1/me/x-link/start", {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (res.ok && data.already) {
      showFeedback("Akun X sudah tertaut.", true);
      location.reload();
      return;
    }
    if (!res.ok || !data.authorize_url) {
      showFeedback(data.message || "Gagal membuka login X.", false);
      return;
    }
    pendingXAuthUrl = data.authorize_url;
    xLinkSentToChat = Boolean(data.sent_to_chat);
    if (isTg) showFeedback(TG_LOGIN_HINT, true);
    showXLinkReady();
  } catch {
    showFeedback("Terjadi kesalahan koneksi.", false);
  } finally {
    btns.forEach((b) => {
      b.disabled = false;
      if (!pendingXAuthUrl) b.textContent = b.dataset.origText || "Buka login X";
    });
  }
}

function showModal(id) {
  const el = $(id);
  if (!el) return;
  el.hidden = false;
  el.classList.add("is-open");
}

function hideModal(id) {
  const el = $(id);
  if (!el) return;
  el.hidden = true;
  el.classList.remove("is-open");
}

function syncGateTerms() {
  const agreed = Boolean($("gate-terms-chk")?.checked);
  const login = $("gate-login");
  const openX = $("gate-open-x");
  if (login) {
    if (agreed) {
      login.classList.remove("disabled");
      login.removeAttribute("aria-disabled");
    } else {
      login.classList.add("disabled");
      login.setAttribute("aria-disabled", "true");
    }
  }
  if (openX) {
    openX.disabled = !agreed;
  }
}
$("gate-terms-chk")?.addEventListener("change", syncGateTerms);

function openGate() {
  if (pendingXAuthUrl) {
    showXLinkReady();
    return;
  }
  const gate = $("gate");
  const login = $("gate-login");
  const openX = $("gate-open-x");
  const claimWrap = $("gate-claim-wrap");
  login.href = loginHref();
  if (!authed) {
    $("gate-title").textContent = "Perlu Akun X";
    $("gate-body").textContent = isTg ? TG_LOGIN_HINT : "Masuk dengan akun X Anda untuk melanjutkan.";
    claimWrap.hidden = true;
    login.hidden = false;
    openX.hidden = true;
  } else {
    $("gate-title").textContent = "Wajib Tautkan Akun X";
    $("gate-body").textContent = isTg ? TG_LOGIN_HINT : "Tautkan akun X Anda untuk melanjutkan.";
    claimWrap.hidden = false;
    login.hidden = Boolean(tg?.initData);
    openX.hidden = !tg?.initData;
  }
  syncGateTerms();
  showModal("gate");
}

$("gate-open-x")?.addEventListener("click", startTelegramXLink);
$("open-x-link")?.addEventListener("click", startTelegramXLink);
$("home-x-link-btn")?.addEventListener("click", startTelegramXLink);

$("gate-dismiss")?.addEventListener("click", () => {
  hideModal("gate");
  setMsg("Kirim dikunci sampai akun X tertaut.", false);
});

$("gate-claim-btn")?.addEventListener("click", async () => {
  const { res, data } = await api("/v1/me/link-claim", {
    method: "POST",
    body: JSON.stringify({ code: $("gate-claim").value.trim() }),
  });
  $("gate-claim-msg").className = `msg ${res.ok ? "ok" : "err"}`;
  $("gate-claim-msg").textContent = res.ok ? "Tertaut. Memuat ulang…" : data.message || "Kode tidak valid.";
  if (res.ok) location.reload();
});

async function startPayCode() {
  const { res, data } = await api("/v1/me/pay-code", { method: "POST" });
  if ($("pay-msg")) {
    $("pay-msg").className = `msg ${res.ok ? "" : "err"}`;
    $("pay-msg").textContent = res.ok ? "" : data.message || "Gagal membuat kode.";
  }
  if (!res.ok) return;
  $("pay-code").textContent = data.code;
  if (data.page_url) $("pay-page").href = data.page_url;
  $("pay-pop-msg").textContent = "";
  hideModal("settings-pop");
  showModal("pay-pop");
}

$("pay-code-btn")?.addEventListener("click", startPayCode);
$("settings-pay-btn")?.addEventListener("click", startPayCode);
$("settings-help-btn")?.addEventListener("click", () => {
  hideModal("settings-pop");
  showModal("help-pop");
});

$("pay-pop-close")?.addEventListener("click", () => {
  hideModal("pay-pop");
});

$("pay-help-btn")?.addEventListener("click", () => {
  showModal("help-pop");
});

$("help-pop-close")?.addEventListener("click", () => {
  hideModal("help-pop");
});

$("pay-copy")?.addEventListener("click", async () => {
  const code = $("pay-code").textContent.trim();
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    $("pay-pop-msg").className = "msg ok";
    $("pay-pop-msg").textContent = "Kode tersalin. Tempel di pesan dukungan sebelum bayar.";
  } catch {
    $("pay-pop-msg").className = "msg err";
    $("pay-pop-msg").textContent = "Salin manual: " + code;
  }
});

function initCreditCalculator() {
  const slider = $("calc-slider");
  const unitsLabel = $("calc-units-label");
  const creditsGain = $("calc-credits-gain");
  const menfessVal = $("calc-menfess-val");
  const unfollowVal = $("calc-unfollow-val");
  const presets = document.querySelectorAll(".calc-btn-preset");

  if (!slider) return;

  function updateCalc(units) {
    const u = Math.max(1, Math.min(50, Number(units) || 1));
    const rupiah = (u * 5000).toLocaleString("id-ID");
    const earnedCredits = u * 2;
    const bonusPoints = earnedCredits * 11;
    const directPoints = earnedCredits * 10;

    if (unitsLabel) unitsLabel.textContent = `${u} Unit (Rp ${rupiah})`;
    if (creditsGain) creditsGain.textContent = `+${earnedCredits} Kredit Menfess`;
    if (menfessVal) menfessVal.textContent = `${earnedCredits}x Menfess (+${bonusPoints} Poin Tools)`;
    if (unfollowVal) unfollowVal.textContent = `${directPoints} Poin (${directPoints}x Notif Unfollow)`;

    presets.forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.units) === u);
    });
  }

  slider.addEventListener("input", (e) => {
    updateCalc(e.target.value);
  });

  presets.forEach((btn) => {
    btn.addEventListener("click", () => {
      const u = Number(btn.dataset.units);
      slider.value = u;
      updateCalc(u);
    });
  });

  $("calc-topup-btn")?.addEventListener("click", () => {
    if (!authed) {
      showModal("gate");
      return;
    }
    startPayCode();
  });
}
initCreditCalculator();

function openConvertModal() {
  if (!authed) {
    showModal("gate");
    return;
  }
  const pop = $("convert-pop");
  if (pop) {
    pop.hidden = false;
    const msg = $("convert-pop-msg");
    if (msg) {
      msg.className = "msg";
      msg.textContent = "";
    }
  }
}

$("btn-open-convert")?.addEventListener("click", openConvertModal);

$("convert-pop-close")?.addEventListener("click", () => {
  const pop = $("convert-pop");
  if (pop) pop.hidden = true;
});

document.querySelectorAll(".btn-convert-action").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const cr = Number(btn.dataset.credits);
    const msg = $("convert-pop-msg");
    if (msg) {
      msg.className = "msg";
      msg.textContent = "Memproses penukaran...";
    }
    const res = await api("/v1/analytics/convert-credits", {
      method: "POST",
      body: JSON.stringify({ credits: cr }),
    });
    if (!res.res.ok) {
      if (msg) {
        msg.className = "msg msg-err";
        msg.textContent = res.data.message || "Gagal melakukan penukaran.";
      }
      return;
    }
    credits = res.data.credits;
    points = res.data.points;
    paintCredits();
    if (msg) {
      msg.className = "msg msg-ok";
      msg.textContent = `Berhasil menukar ${cr} Kredit menjadi ${res.data.pointsAdded} Poin Tools!`;
    }
  });
});

$("pay-claim")?.addEventListener("click", async () => {
  const { res, data } = await api("/v1/me/pay-claim", {
    method: "POST",
    body: JSON.stringify({ email: $("pay-email").value.trim() }),
  });
  $("pay-claim-msg").className = `msg ${res.ok && data.matched ? "ok" : "err"}`;
  $("pay-claim-msg").textContent = data.message || "Gagal klaim.";
  if (res.ok && data.matched) refreshCredits();
});

$("detach-instant-start")?.addEventListener("click", async () => {
  const drop = me.data.channel === "x" ? "Telegram" : "X";
  const confirmText =
    me.data.channel === "x"
      ? "Kirim permintaan pelepasan ke bot Telegram Anda? Pelepasan akan langsung dieksekusi seketika setelah disetujui di bot Telegram. Seluruh sisa kredit tetap berada di akun X."
      : "Lanjutkan pelepasan seketika dengan login ulang akun X? Seluruh sisa kredit tetap berada di akun Telegram.";
  if (!confirm(confirmText)) return;

  const btn = $("detach-instant-start");
  if (btn) btn.disabled = true;
  const { res, data } = await api("/v1/me/detach/instant", { method: "POST" });
  if (btn) btn.disabled = false;

  if (!res.ok) {
    if ($("detach-msg")) {
      $("detach-msg").className = "msg err";
      $("detach-msg").textContent = data.message || "Gagal memulai pelepasan instan.";
    }
    return;
  }

  if (data.authorize_url) {
    location.href = data.authorize_url;
    return;
  }

  if ($("detach-msg")) {
    $("detach-msg").className = "msg ok";
    $("detach-msg").textContent = "Permintaan terkirim ke bot Telegram! Silakan periksa obrolan bot Anda.";
  }
  const nextMe = await api("/v1/me");
  if (nextMe.res.ok) {
    me.data = nextMe.data;
    paintDetach();
  }
});

$("detach-start")?.addEventListener("click", async () => {
  const drop = me.data.channel === "x" ? "Telegram" : "X";
  const hours = Number(me.data.unlink_grace_hours || 0);
  const wait = hours > 0 ? `${hours} jam` : "jeda yang diatur admin";
  if (!confirm(`Lepas akun ${drop} setelah ${wait}? Kredit tidak ikut pindah. Pihak yang dilepas masih bisa membatalkan.`)) return;
  const { res, data } = await api("/v1/me/detach", { method: "POST" });
  if ($("detach-msg")) {
    $("detach-msg").className = `msg ${res.ok ? "ok" : "err"}`;
    $("detach-msg").textContent = res.ok ? "Penggantian dijadwalkan." : data.message || "Gagal.";
  }
  if (res.ok) location.reload();
});

$("detach-cancel")?.addEventListener("click", async () => {
  const endpoint = me.data.instant_detach ? "/v1/me/detach/instant/cancel" : "/v1/me/detach/cancel";
  const { res, data } = await api(endpoint, { method: "POST" });
  if ($("detach-msg")) {
    $("detach-msg").className = `msg ${res.ok ? "ok" : "err"}`;
    $("detach-msg").textContent = res.ok ? "Permintaan dibatalkan." : data.message || "Gagal.";
  }
  if (res.ok) location.reload();
});

$("claim-btn")?.addEventListener("click", async () => {
  const { res, data } = await api("/v1/me/link-claim", {
    method: "POST",
    body: JSON.stringify({ code: $("claim-code").value.trim() }),
  });
  $("link-msg").className = `msg ${res.ok ? "ok" : "err"}`;
  $("link-msg").textContent = res.ok ? "Akun tertaut. Kuota dan kredit sekarang bersama." : data.message || "Gagal.";
  if (res.ok) location.reload();
});


function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 60) return "baru saja";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} menit yang lalu`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} jam yang lalu`;
  const isSameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
    ...(isSameYear ? {} : { year: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
  });
}

function statusLabel(s) {
  if (s.status === "queued") return s.auto_publish ? "Antrian (~45 detik)" : "Menunggu admin";
  if (s.status === "publishing") return "Sedang diposting";
  if (s.status === "published") return "Sudah di X";
  if (s.status === "failed") return "Gagal diposting";
  if (s.status === "cancelled") return "Dibatalkan";
  if (s.status === "deleted") return "Dihapus";
  return s.status;
}

async function loadMine(slug) {
  if (!authed) {
    $("mine").innerHTML = `<p class="meta" style="padding:1rem 0;text-align:center">Masuk untuk melihat antrian Anda.</p>`;
    return;
  }
  const { res, data } = await api(`/v1/me/submissions?base=${encodeURIComponent(slug)}`);
  if (!res.ok) return;
  const rows = data.submissions || [];
  $("mine").innerHTML = rows.length
    ? rows
        .map((s) => {
          const time = formatTime(s.created_at);
          const linkX =
            s.status === "published" && s.x_post_id
              ? `<div class="confess-actions"><a class="ghost btn btn-sm" href="https://x.com/i/status/${esc(s.x_post_id)}" target="_blank" rel="noopener">Buka di X ↗</a></div>`
              : "";
          const errDetail =
            s.status === "failed" && s.code
              ? `<div class="meta" style="color:var(--danger);font-size:0.8rem">Gagal: ${esc(s.code)}</div>`
              : "";
          return `<div class="confess-item">
            <div class="confess-header">
              <span class="badge badge-${esc(s.status)}">${esc(statusLabel(s))}</span>
              ${time ? `<span class="meta" style="font-size:0.8rem">${esc(time)}</span>` : ""}
            </div>
            <div class="sub-body" data-expanded="0" title="Klik untuk memperluas teks">${esc(s.body)}</div>
            ${linkX}
            ${errDetail}
          </div>`;
        })
        .join("")
    : `<p class="meta" style="margin-top:0.5rem;padding:1.5rem 0;text-align:center;opacity:0.6">✉️ Belum ada kiriman di base ini.</p>`;
}

$("mine")?.addEventListener("click", (e) => {
  const t = e.target;
  if (t instanceof HTMLElement && t.classList.contains("sub-body")) {
    t.dataset.expanded = t.dataset.expanded === "1" ? "0" : "1";
  }
});


if (authed && me.data.needs_x_link && tg?.initData) openGate();

if (!pathBase) {
  $("home-view").hidden = false;
  $("base-view").hidden = true;
  if (authed) {
    $("stats-card").hidden = false;
    $("stat-credits").textContent = String(credits);
    $("stat-cost").textContent = cost > 0 ? `Biaya ${cost} kredit per kiriman.` : "Kiriman tidak memotong kredit (gratis).";
    const ids = me.data.identities || [];
    $("stat-identities").innerHTML = ids.length
      ? ids.map((i) => `<span class="chip ${i.channel === "x" ? "chip-x" : "chip-tg"}">${i.channel === "x" ? "𝕏" : "Telegram"}${i.handle ? ` @${esc(i.handle)}` : ""}</span>`).join(" ")
      : '<span class="meta">-</span>';
    const pay = me.data.pay || {};
    if (pay.enabled && pay.page_url) {
      $("pay-box").hidden = false;
      $("pay-help").textContent = `Isi kredit lewat Trakteer. 1 unit = ${pay.credits_per_unit} kredit.`;
      $("pay-page").href = pay.page_url;
    }
  }
  const listed = await api("/v1/bases");
  const bases = listed.data.bases || [];
  if (!bases.length) {
    $("empty").hidden = false;
  } else {
    $("base-grid").innerHTML = bases
      .map(
        (b) => {
          const initial = esc((b.name || b.handle_x || "B")[0].toUpperCase());
          return `<a class="base-card" href="/b/${encodeURIComponent(b.slug)}">
            <div class="base-avatar" aria-hidden="true">${initial}</div>
            <div class="base-info">
              <div class="base-name-row">
                <strong class="base-title">${esc(b.name)}</strong>
                <span class="base-handle">@${esc(b.handle_x)}</span>
              </div>
              ${b.tagline ? `<p class="base-tagline">${esc(b.tagline)}</p>` : ""}
            </div>
            <div class="base-arrow" aria-hidden="true">→</div>
          </a>`;
        },
      )
      .join("");
  }
} else {
  $("home-view").hidden = true;
  $("base-view").hidden = false;
  $("back-slot").hidden = Boolean(tg?.initData);
  document.title = "Menfess";
  const { res, data } = await api(`/v1/bases/${encodeURIComponent(pathBase)}`);
  if (!res.ok) {
    $("page-title").textContent = "Base tidak ditemukan";
    $("page-sub").textContent = data.message || "Pilih base lain dari dasbor.";
    $("form").hidden = true;
  } else {
    const b = data.base;
    $("page-title").textContent = b.name;
    $("page-sub").textContent = `@${b.handle_x}${b.tagline ? ` · ${b.tagline}` : ""}`;
    document.title = `${b.name} · Menfess`;
    const followNote = `Hanya pengikut @${b.handle_x} yang bisa mengirim.`;
    $("rules").textContent = b.rules_text ? `${b.rules_text}\n\n${followNote}` : followNote;
    const maxChars = b.max_chars || 250;
    $("body").maxLength = maxChars;
    if ($("max-chars")) $("max-chars").textContent = String(maxChars);
    if (!authed || me.data.needs_x_link) {
      $("send").disabled = true;
      openGate();
    }
  }

  $("body")?.addEventListener("input", () => {
    const len = $("body").value.length;
    const max = Number($("body").maxLength) || 250;
    $("count").textContent = String(len);
    const counter = $("count")?.parentElement;
    if (counter) {
      counter.classList.toggle("limit-near", len > max * 0.85 && len < max);
      counter.classList.toggle("limit-reached", len >= max);
    }
  });

  $("form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!authed) {
      location.href = loginHref();
      return;
    }
    if (me.data.needs_x_link) {
      setMsg("Tautkan akun X dulu sebelum mengirim dari Telegram.", false);
      return;
    }
    const sendBtn = $("send");
    sendBtn.disabled = true;
    sendBtn.innerHTML = '<span class="btn-spinner"></span>Mengirim…';
    const { res: postRes, data: postData } = await api(`/v1/bases/${encodeURIComponent(pathBase)}/submissions`, {
      method: "POST",
      body: JSON.stringify({ body: $("body").value }),
    });
    sendBtn.disabled = false;
  sendBtn.textContent = 'Kirim';
    if (!postRes.ok) {
      setMsg(postData.message || "Gagal mengirim.", false);
      return;
    }
    setMsg(postData.message || "Diterima.", true);
    $("body").value = "";
    $("count").textContent = "0";
    refreshCredits();
    loadMine(pathBase);
  });

  loadMine(pathBase);
  if (authed) setInterval(() => loadMine(pathBase), 4000);
}
