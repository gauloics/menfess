import { $, esc, api, formatTime, adminStatusLabel, showToast, showModal, hideModal } from "./admin-common.js";
import { initEventsModule } from "./admin-events.js";
import { initUsageModule } from "./admin-usage.js";
import { initSettingsModule, updateBaseFilterSelect, openSettingsWithBaseFilter, openSettingsWithCredit } from "./admin-settings.js";

let lastPaint = "";
let refreshing = false;
let adminChatCode = "";
const preview = new URLSearchParams(location.search);

function typingInAdmin() {
  const el = document.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

export async function refresh() {
  if (refreshing || typingInAdmin() || document.hidden) return;
  refreshing = true;
  try {
    await paint();
  } finally {
    refreshing = false;
  }
}

function showProfile(name, handle, xId) {
  $("admin-profile").hidden = false;
  $("admin-profile-name").textContent = name || "X";
  const bits = [];
  if (handle) bits.push(`@${String(handle).replace(/^@/, "")}`);
  if (xId) bits.push(xId);
  $("admin-profile-meta").textContent = bits.join(" · ");
}

function tgLabel(status) {
  if (status === "ok") return "terhubung";
  if (status === "webhook_fail") return "gagal";
  return "belum";
}

function telegramForm(base, chatLinked) {
  const status = base.telegram_status || "missing";
  const linked = status === "ok";
  const failed = status === "webhook_fail";
  const bot = base.telegram_bot_username ? `@${String(base.telegram_bot_username).replace(/^@/, "")}` : "";
  const lead = linked
    ? `Bot ${bot || ""} terhubung aktif. Sambungkan ulang jika webhook macet atau token diperbarui.`
    : failed
      ? `Webhook ${bot || "bot"} gagal menerima update. Sambungkan ulang, atau ganti token.`
      : "Tempel token bot dari BotFather (@BotFather) untuk mengaktifkan bot Telegram base ini.";
  const tokenRow = `<div style="display:flex;gap:0.5rem;margin-top:0.5rem">
            <input data-bottoken="${esc(base.id)}" placeholder="${linked || failed ? "Token baru (jika ingin mengganti)" : "Contoh: 123456:ABC-DEF..."}" autocomplete="off" style="flex:1" />
            <button type="button" class="btn-sm btn" data-savebot="${esc(base.id)}">${linked || failed ? "Ganti Token" : "Tautkan Bot"}</button>
          </div>`;
  const reconnect = linked || failed
    ? `<div style="display:flex;gap:0.4rem;margin-top:0.4rem;flex-wrap:wrap">
            <button type="button" class="btn-ghost btn-sm" data-rebot="${esc(base.id)}">${failed ? "🔄 Coba Sambungkan Lagi" : "🔄 Sambungkan Ulang"}</button>
          </div>`
    : "";
  const chat = linked || failed
    ? `<div class="meta" style="margin-top:0.8rem;border-top:1px dashed var(--line);padding-top:0.6rem">
            <div>Chat admin: <strong>${chatLinked ? "✅ Tertaut" : "⚠️ Belum tertaut"}</strong>. Kartu moderasi posting masuk ke chat admin yang didaftarkan.</div>
            ${adminChatCode ? `<div style="margin-top:0.3rem">Kirim pesan ini ke bot di Telegram: <code class="mono" style="background:rgba(255,255,255,0.08);padding:0.15rem 0.4rem;border-radius:4px">/chat ${esc(adminChatCode)}</code></div>` : ""}
            <div style="display:flex;gap:0.4rem;margin-top:0.45rem;flex-wrap:wrap">
              <button type="button" class="btn-ghost btn-sm" data-tgcode="1">${chatLinked ? "Ganti Chat Admin" : "Buat Kode Chat"}</button>
            </div>
          </div>`
    : "";
  return `<p class="meta" style="margin:0 0 0.4rem">${esc(lead)}</p>${tokenRow}${reconnect}${chat}`;
}

async function paint() {
  const me = await api("/v1/admin/me");
  if (!me.res.ok) {
    if ($("desk")) $("desk").hidden = true;
    if ($("list-card")) $("list-card").hidden = true;
    if ($("admin-events-btn")) $("admin-events-btn").hidden = true;
    if ($("admin-usage-btn")) $("admin-usage-btn").hidden = true;
    if ($("admin-usage-pop")) $("admin-usage-pop").hidden = true;
    if ($("admin-events-pop")) $("admin-events-pop").hidden = true;
    if ($("admin-settings-btn")) $("admin-settings-btn").hidden = true;
    if ($("admin-logout")) $("admin-logout").hidden = true;
    $("login-card").hidden = false;
    if (preview.get("xid")) {
      showProfile(preview.get("name"), preview.get("handle"), preview.get("xid"));
    } else {
      $("admin-profile").hidden = true;
    }
    return;
  }
  $("login-card").hidden = true;
  if ($("list-card")) $("list-card").hidden = false;
  if ($("admin-events-btn")) $("admin-events-btn").hidden = false;
  if ($("admin-usage-btn")) $("admin-usage-btn").hidden = false;
  if ($("admin-settings-btn")) $("admin-settings-btn").hidden = false;
  if ($("admin-logout")) $("admin-logout").hidden = false;
  showProfile(me.data.display_name, me.data.x_username, me.data.x_user_id);

  const list = await api("/v1/admin/bases");
  const allBases = list.data.bases || [];
  updateBaseFilterSelect(allBases);

  const packed = [];
  for (const b of allBases) {
    const queue = await api(`/v1/admin/bases/${b.id}/submissions`);
    const rules = await api(`/v1/admin/filter-rules?base_id=${b.id}`);
    const items = queue.data.submissions || [];
    
    const rows = items
      .map(
        (s) =>
          `<div class="confess-item">
            <div class="confess-header">
              <div style="display:flex;align-items:center;gap:0.45rem;flex-wrap:wrap">
                <span class="badge badge-${esc(s.status)}">${esc(adminStatusLabel(s.status))}</span>
                <span class="meta" style="font-size:0.8rem;font-family:var(--mono)">#${esc(s.id.slice(0, 8))}</span>
              </div>
              <span class="meta" style="font-size:0.8rem">${esc(formatTime(s.created_at))}</span>
            </div>
            <div class="sub-body" data-expanded="0" title="Klik untuk memperluas teks">${esc(s.body)}</div>
            <div class="meta" style="font-size:0.78rem;opacity:0.75">Pengirim: <code class="mono" style="color:var(--ink-secondary)">${esc(s.sender_id)}</code></div>
            <div class="confess-actions">
              ${s.status === "queued" && s.post_url ? `<a class="btn btn-sm btn-primary" href="${esc(s.post_url)}" target="_blank" rel="noopener">Posting</a>` : ""}
              ${s.status === "queued" ? `<button type="button" class="btn-ghost btn-sm" data-notify="${esc(s.id)}">Kirim ke TG</button>` : ""}
              ${s.status === "queued" ? `<button type="button" class="btn-ghost btn-sm" data-cancel="${s.id}">Batal</button>` : ""}
              ${s.status === "published" ? `<button type="button" class="btn-ghost btn-sm" data-delpost="${s.id}">Hapus di X</button>` : ""}
              <button type="button" class="btn-ghost btn-sm" data-fillsender="${esc(s.sender_id)}">+ Kredit</button>
              <button type="button" class="btn-ghost btn-sm" data-ban="${esc(b.id)}" data-sender="${esc(s.sender_id)}">Ban</button>
            </div>
          </div>`,
      )
      .join("");

    const statusBadge = b.status === "active"
      ? '<span class="badge badge-published">● Aktif</span>'
      : b.status === "paused"
        ? '<span class="badge badge-queued">⏸ Pause</span>'
        : '<span class="badge badge-cancelled">Draft</span>';

    const queueBadge = b.queued_count > 0
      ? `<span class="badge badge-queued">${b.queued_count} antrian</span>`
      : `<span class="badge badge-cancelled">0 antrian</span>`;

    const xChip = b.x_token_status === "valid"
      ? '<span class="chip chip-ok" title="Token X aktif & siap posting">𝕏 Token Aktif</span>'
      : '<span class="chip chip-err" title="Token X putus / perlu login">𝕏 Perlu Sambung</span>';

    const tgChip = b.telegram_status === "ok"
      ? `<span class="chip chip-info" title="Bot Telegram terhubung">✈️ @${esc(b.telegram_bot_username || "bot")}</span>`
      : b.telegram_status === "webhook_fail"
        ? '<span class="chip chip-err" title="Webhook Telegram gagal">✈️ Webhook Gagal</span>'
        : '<span class="chip chip-muted" title="Telegram belum ditautkan">✈️ Belum Tertaut</span>';

    const killChip = b.kill_switch
      ? '<span class="chip chip-err" title="Kill switch aktif - pengiriman dihentikan">🛑 Kill Switch ON</span>'
      : '<span class="chip chip-muted" title="Kill switch mati - normal">Kill Off</span>';

    const listedChip = b.is_listed
      ? '<span class="chip chip-neutral" title="Tampil di direktori publik">👁️ Publik</span>'
      : '<span class="chip chip-muted" title="Disembunyikan dari direktori">🔒 Tersembunyi</span>';

    const baseHtml = `
      <details class="base-section" open>
        <summary class="base-summary">
          <div class="base-summary-top">
            <div class="base-summary-title">
              <strong class="base-name">${esc(b.name)}</strong>
              <span class="meta">@${esc(b.x_username || b.handle_x)}</span>
              ${statusBadge}
              ${queueBadge}
            </div>
            <div class="base-meta-chips">
              ${xChip}
              ${tgChip}
              ${killChip}
              ${listedChip}
            </div>
          </div>
        </summary>
        ${b.tagline ? `<p class="meta" style="margin: 0.45rem 0 0; color: var(--ink-secondary); font-size: 0.88rem;">${esc(b.tagline)}</p>` : ""}
        <div class="base-toolbar">
          <a class="btn btn-sm btn-primary" href="/v1/admin/bases/${b.id}/x/connect/start">🔗 Hubungkan / Sinkron X</a>
          <button type="button" class="btn-ghost btn-sm" data-active="${b.id}">▶️ Aktifkan</button>
          <button type="button" class="btn-ghost btn-sm" data-pause="${b.id}">⏸️ Pause</button>
          <button type="button" class="btn-ghost btn-sm ${b.kill_switch ? "btn-kill-active" : ""}" data-kill="${b.id}" data-on="${b.kill_switch ? "1" : "0"}">${b.kill_switch ? "🛑 Matikan Kill" : "⚠️ Aktifkan Kill"}</button>
          <button type="button" class="btn-ghost btn-sm" data-managefilter="${b.id}">🛡️ Batasan &amp; Filter</button>
        </div>
        <details class="settings-item" style="margin-top:0.85rem">
          <summary>Integrasi Telegram</summary>
          <div style="padding:0.4rem 0">
            ${telegramForm(b, me.data.telegram_linked)}
          </div>
        </details>
        <div style="margin-top:1.15rem;border-top:1px dashed var(--line);padding-top:0.85rem">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.6rem">
            <span style="font-weight:700;font-size:0.95rem">Kiriman Confess (${items.length})</span>
            ${items.length > 0 ? `<input data-searchbase="${b.id}" class="sub-search-input" placeholder="Cari kiriman…" autocomplete="off" style="width:auto;max-width:200px;padding:0.35rem 0.65rem;font-size:0.85rem" />` : ""}
          </div>
          <div data-sublist="${b.id}">
            ${rows || `<p class="meta" style="margin-top:0.5rem;padding:1.5rem 0;text-align:center;opacity:0.6">✉️ Belum ada kiriman masuk untuk base ini.</p>`}
          </div>
        </div>
      </details>`;
    packed.push(baseHtml);
  }

  const next = packed.join("\n");
  if (next === lastPaint) return;
  lastPaint = next;

  const box = $("list");
  box.innerHTML = packed.join("");

  box.querySelectorAll(".sub-search-input").forEach((inp) => {
    inp.oninput = () => {
      const q = inp.value.trim().toLowerCase();
      const baseId = inp.dataset.searchbase;
      const sublist = box.querySelector(`[data-sublist="${baseId}"]`);
      if (sublist) {
        sublist.querySelectorAll(".confess-item").forEach((item) => {
          item.style.display = q && !item.textContent.toLowerCase().includes(q) ? "none" : "";
        });
      }
    };
  });
}

$("create-base")?.addEventListener("click", async () => {
  const { res, data } = await api("/v1/admin/bases", {
    method: "POST",
    body: JSON.stringify({ handle_x: $("new-handle").value.trim() }),
  });
  $("create-msg").className = `msg ${res.ok ? "ok" : "err"}`;
  $("create-msg").textContent = res.ok
    ? `Draft @${data.base?.handle_x} siap. Hubungkan X akun base sebelum mengaktifkan.`
    : data.message || "Gagal membuat base.";
  if (res.ok) {
    $("new-handle").value = "";
    if ($("desk")) $("desk").hidden = true;
    lastPaint = "";
    refresh();
  }
});

$("toggle-new-base")?.addEventListener("click", () => {
  const desk = $("desk");
  if (!desk) return;
  desk.hidden = !desk.hidden;
  if (!desk.hidden) {
    $("new-handle")?.focus();
    desk.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
});

$("close-new-base")?.addEventListener("click", () => {
  if ($("desk")) $("desk").hidden = true;
});

$("admin-logout")?.addEventListener("click", async () => {
  await api("/v1/admin/auth/logout", { method: "POST" });
  location.href = "/admin";
});

$("login").addEventListener("click", async () => {
  const { res, data } = await api("/v1/admin/auth/login", {
    method: "POST",
    body: JSON.stringify({ bootstrap_token: $("token").value }),
  });
  $("login-msg").className = `msg ${res.ok ? "ok" : "err"}`;
  $("login-msg").textContent = res.ok ? "Masuk." : data.message || "Gagal.";
  if (res.ok) refresh();
});

$("list").addEventListener("click", async (e) => {
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;

  if (t.classList.contains("sub-body")) {
    t.dataset.expanded = t.dataset.expanded === "1" ? "0" : "1";
    return;
  }

  const fillsender = t.getAttribute("data-fillsender");
  if (fillsender) {
    openSettingsWithCredit(fillsender);
    return;
  }

  const managefilter = t.getAttribute("data-managefilter");
  if (managefilter) {
    openSettingsWithBaseFilter(managefilter);
    return;
  }

  const active = t.getAttribute("data-active");
  const pause = t.getAttribute("data-pause");
  const cancel = t.getAttribute("data-cancel");
  const delpost = t.getAttribute("data-delpost");
  const ban = t.getAttribute("data-ban");
  const sender = t.getAttribute("data-sender");
  const kill = t.getAttribute("data-kill");
  const savebot = t.getAttribute("data-savebot");
  const rebot = t.getAttribute("data-rebot");
  const notify = t.getAttribute("data-notify");
  const tgcode = t.getAttribute("data-tgcode");

  if (cancel) {
    const cancelRes = await api(`/v1/admin/submissions/${cancel}/cancel`, { method: "POST" });
    showToast(cancelRes.res.ok ? "Kiriman dibatalkan." : "Gagal membatalkan.", cancelRes.res.ok);
    refresh();
    return;
  }

  if (delpost) {
    const delRes = await api(`/v1/admin/submissions/${delpost}/delete-post`, { method: "POST" });
    showToast(delRes.res.ok ? "Postingan dihapus di X." : "Gagal menghapus.", delRes.res.ok);
    refresh();
    return;
  }

  if (ban && sender) {
    const banRes = await api(`/v1/admin/bases/${ban}/bans`, {
      method: "POST",
      body: JSON.stringify({ sender_id: sender }),
    });
    showToast(banRes.res.ok ? "Pengirim diban." : "Gagal ban.", banRes.res.ok);
    refresh();
    return;
  }

  if (kill) {
    const nextOn = t.getAttribute("data-on") !== "1";
    const killRes = await api(`/v1/admin/bases/${kill}/kill-switch`, {
      method: "POST",
      body: JSON.stringify({ kill_switch: nextOn }),
    });
    showToast(killRes.res.ok ? (nextOn ? "Kill switch aktif." : "Kill switch nonaktif.") : "Gagal.", killRes.res.ok);
    refresh();
    return;
  }

  if (notify) {
    t.textContent = "...";
    const { res, data } = await api(`/v1/admin/submissions/${notify}/notify`, { method: "POST" });
    t.textContent = "Kirim ke TG";
    const ok = res.ok && data.notified === "sent";
    showToast(
      ok ? "Kartu dikirim ke Telegram admin." : data.message || "Gagal mengirim ke Telegram.",
      ok,
    );
    return;
  }

  if (tgcode) {
    const { res, data } = await api("/v1/admin/telegram-chat/code", { method: "POST" });
    if (res.ok && data.code) {
      adminChatCode = data.code;
      showToast(`Kode dibuat: ${data.code}`);
      refresh();
    } else {
      showToast(data.message || "Gagal membuat kode.", false);
    }
    return;
  }

  if (rebot) {
    const { res, data } = await api(`/v1/admin/bases/${rebot}/telegram/reconnect`, { method: "POST" });
    showToast(res.ok ? "Webhook disambungkan ulang." : data.message || "Gagal menyambungkan.", res.ok);
    refresh();
    return;
  }

  if (savebot) {
    const token = document.querySelector(`[data-bottoken="${savebot}"]`)?.value?.trim();
    if (!token) {
      showToast("Tempel token bot dulu.", false);
      return;
    }
    const { res, data } = await api(`/v1/admin/bases/${savebot}/telegram`, {
      method: "PUT",
      body: JSON.stringify({ bot_token: token }),
    });
    showToast(res.ok ? "Bot Telegram tertaut." : data.message || "Token bot gagal", res.ok);
    refresh();
    return;
  }

  if (active) {
    const { res, data } = await api(`/v1/admin/bases/${active}/status`, {
      method: "POST",
      body: JSON.stringify({ status: "active" }),
    });
    showToast(res.ok ? "Base diaktifkan." : data.message || "Tidak bisa aktif. Connect/tandai X dulu.", res.ok);
  }

  if (pause) {
    const pauseRes = await api(`/v1/admin/bases/${pause}/status`, {
      method: "POST",
      body: JSON.stringify({ status: "paused" }),
    });
    showToast(pauseRes.res.ok ? "Base di-pause." : "Gagal pause.", pauseRes.res.ok);
  }

  if (active || pause) refresh();
});

// Initialize sub-modules
initEventsModule();
initUsageModule();
initSettingsModule(refresh);

// Initial paint and periodic refresh
refresh();
setInterval(() => {
  if (!$("list-card").hidden) refresh();
}, 8000);

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
});
