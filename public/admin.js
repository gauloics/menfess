const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: "include",
    headers: { "content-type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}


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

function adminStatusLabel(status) {
  const map = {
    queued: "Menunggu posting",
    publishing: "Memposting",
    published: "Terposting",
    failed: "Gagal",
    cancelled: "Dibatalkan",
    deleted: "Dihapus",
  };
  return map[status] || status;
}

function showToast(msg, ok = true) {
  let container = $("admin-toast");
  if (!container) {
    container = document.createElement("div");
    container.id = "admin-toast";
    container.className = "toast-container";
    document.body.appendChild(container);
  }
  const toast = document.createElement("div");
  toast.className = `toast ${ok ? "toast-ok" : "toast-err"}`;
  toast.textContent = msg;
  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add("toast-out");
    toast.addEventListener("animationend", () => toast.remove());
  }, 2500);
}

let lastPaint = "";
let refreshing = false;

function typingInAdmin() {
  const el = document.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

async function refresh() {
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

const preview = new URLSearchParams(location.search);
let adminChatCode = "";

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
    ? `${bot || "Bot"} terhubung. Sambungkan ulang jika pesan masuk tidak sampai.`
    : failed
      ? `Webhook ${bot || "bot"} gagal. Sambungkan ulang, atau ganti token.`
      : "Tempel token bot dari BotFather untuk menautkan Telegram.";
  const tokenRow = `<div style="display:flex;gap:0.4rem;margin-top:0.3rem">
            <input data-bottoken="${esc(base.id)}" placeholder="${linked || failed ? "Token baru, jika diganti" : "123:ABC..."}" autocomplete="off" style="flex:1" />
            <button type="button" class="btn-sm" data-savebot="${esc(base.id)}">${linked || failed ? "Ganti token" : "Tautkan bot"}</button>
          </div>`;
  const reconnect = linked || failed
    ? `<div style="display:flex;gap:0.4rem;margin-top:0.3rem;flex-wrap:wrap">
            <button type="button" class="btn btn-sm" data-rebot="${esc(base.id)}">${failed ? "Coba sambungkan lagi" : "Sambungkan ulang"}</button>
          </div>`
    : "";
  const chat = linked || failed
    ? `<div class="meta" style="margin-top:0.6rem">Chat admin: ${chatLinked ? "tertaut" : "belum"}. Kartu posting masuk ke chat yang didaftarkan dengan kode.</div>
          ${adminChatCode ? `<div class="meta">Kirim pesan ini ke bot: <code>/chat ${esc(adminChatCode)}</code></div>` : ""}
          <div style="display:flex;gap:0.4rem;margin-top:0.3rem;flex-wrap:wrap">
            <button type="button" class="ghost btn-sm" data-tgcode="1">${chatLinked ? "Ganti chat admin" : "Buat kode chat"}</button>
          </div>`
    : "";
  return `<div class="meta">${esc(lead)}</div>${reconnect}${tokenRow}${chat}`;
}

async function paint() {
  const me = await api("/v1/admin/me");
  if (!me.res.ok) {
    if ($("desk")) $("desk").hidden = true;
    if ($("list-card")) $("list-card").hidden = true;
    if ($("admin-settings-pop")) $("admin-settings-pop").hidden = true;
    if ($("admin-events-btn")) $("admin-events-btn").hidden = true;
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
  if ($("admin-settings-btn")) $("admin-settings-btn").hidden = false;
  if ($("admin-logout")) $("admin-logout").hidden = false;
  showProfile(me.data.display_name, me.data.x_username, me.data.x_user_id);
  const list = await api("/v1/admin/bases");
  const allBases = list.data.bases || [];
  updateBaseFilterSelect(allBases);
  const packed = [];
  for (const b of list.data.bases || []) {
    const queue = await api(`/v1/admin/bases/${b.id}/submissions`);
    const rules = await api(`/v1/admin/filter-rules?base_id=${b.id}`);
    const items = queue.data.submissions || [];
    const el = document.createElement("div");
    el.style.borderTop = "1px solid var(--line)";
    el.style.padding = "0.8rem 0";
    const rows = items
      .map(
        (s) =>
          `<div class="confess-item">
            <div class="confess-header">
              <span class="badge badge-${esc(s.status)}">${esc(adminStatusLabel(s.status))}</span>
              <span class="meta" style="font-size:0.8rem">${formatTime(s.created_at) ? `${esc(formatTime(s.created_at))} · ` : ""}ID: ${esc(s.id.slice(0, 8))} · ${esc(s.sender_id)}</span>
            </div>
            <div class="sub-body" data-expanded="0" title="Klik untuk memperluas teks">${esc(s.body)}</div>
            <div class="confess-actions">
              ${s.status === "queued" && s.post_url ? `<a class="btn btn-sm" href="${esc(s.post_url)}" target="_blank" rel="noopener">Posting</a>` : ""}
              ${s.status === "queued" ? `<button type="button" class="ghost btn-sm" data-notify="${esc(s.id)}">Kirim ke TG</button>` : ""}
              ${s.status === "queued" ? `<button type="button" class="ghost btn-sm" data-cancel="${s.id}">Batal</button>` : ""}
              ${s.status === "published" ? `<button type="button" class="ghost btn-sm" data-delpost="${s.id}">Hapus di X</button>` : ""}
              <button type="button" class="ghost btn-sm" data-fillsender="${esc(s.sender_id)}">+ Kredit</button>
              <button type="button" class="ghost btn-sm" data-ban="${esc(b.id)}" data-sender="${esc(s.sender_id)}">Ban</button>
            </div>
          </div>`,
      )
      .join("");
    const ruleLines = (rules.data.rules || [])
      .map((r) => `${r.scope}:${r.kind}:${r.value}`)
      .join(", ");
    el.innerHTML = `
      <details class="base-section" open>
        <summary class="base-summary">
          <strong>${esc(b.name)}</strong>
          <span class="meta" style="margin-left:0.5rem">@${esc(b.x_username || b.handle_x)} · ${esc(b.status)} · listed ${b.is_listed ? "yes" : "no"} · X ${esc(b.x_token_status)} · TG ${esc(tgLabel(b.telegram_status))} @${esc(b.telegram_bot_username || "-")} · antrian ${b.queued_count} · kill ${b.kill_switch ? "on" : "off"}</span>
        </summary>
      ${b.tagline ? `<p class="rules">${esc(b.tagline)}</p>` : ""}
      <div style="margin-top:0.5rem;display:flex;gap:0.4rem;flex-wrap:wrap">
        <a class="btn" href="/v1/admin/bases/${b.id}/x/connect/start">Hubungkan / sinkron X</a>
        <button type="button" class="ghost" data-active="${b.id}">Aktifkan</button>
        <button type="button" class="ghost" data-pause="${b.id}">Pause</button>
        <button type="button" class="ghost" data-kill="${b.id}" data-on="${b.kill_switch ? "1" : "0"}">${b.kill_switch ? "Kill off" : "Kill on"}</button>
        <button type="button" class="ghost" data-managefilter="${b.id}">🛡️ Batasan &amp; Filter</button>
      </div>
      <details class="settings-item" style="margin-top:0.8rem">
        <summary>Integrasi Telegram</summary>
        <div style="padding:0.4rem 0">
          ${telegramForm(b, me.data.telegram_linked)}
        </div>
      </details>
      <div style="margin-top:1rem;border-top:1px dashed var(--line);padding-top:0.8rem">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.5rem">
          <span style="font-weight:650;font-size:0.95rem">Kiriman Confess (${items.length})</span>
          ${items.length > 0 ? `<input data-searchbase="${b.id}" class="sub-search-input" placeholder="Cari kiriman…" autocomplete="off" style="width:auto;max-width:200px;padding:0.35rem 0.65rem;font-size:0.85rem" />` : ""}
        </div>
        <div data-sublist="${b.id}">
          ${rows || `<p class="meta" style="margin-top:0.5rem;padding:1.5rem 0;text-align:center;opacity:0.6">✉️ Belum ada kiriman masuk untuk base ini.</p>`}
        </div>
      </div>
      </details>`;
    packed.push(el.innerHTML);
  }
  const next = packed.join("\n");
  if (next === lastPaint) return;
  lastPaint = next;
  const box = $("list");
  box.innerHTML = packed.map((html) => {
    const wrap = document.createElement("div");
    wrap.style.borderTop = "1px solid var(--line)";
    wrap.style.padding = "0.8rem 0";
    wrap.innerHTML = html;
    return wrap.outerHTML;
  }).join("");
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

$("trakteer-load")?.addEventListener("click", async () => {
  const { res, data } = await api("/v1/admin/trakteer/history");
  $("trakteer-msg").className = `msg ${res.ok ? "ok" : "err"}`;
  if (!res.ok) {
    $("trakteer-msg").textContent = data.message || "Gagal memuat history.";
    return;
  }
  const tips = data.tips || [];
  const trakteerMsg = tips.length ? `${tips.length} transaksi.` : "History kosong.";
  $("trakteer-msg").textContent = trakteerMsg;
  const trakteerSearch = $("trakteer-search");
  if (trakteerSearch) trakteerSearch.style.display = tips.length ? "" : "none";
  function renderTrakteerList(q) {
    const filtered = q
      ? tips.filter((t) => [
          t.supporter_name, t.email, t.message, t.pay_code, t.order_id, t.status
        ].some((v) => String(v || "").toLowerCase().includes(q)))
      : tips;
    $("trakteer-list").innerHTML = filtered.length
      ? filtered
          .map(
            (t) =>
              `<div class="hist">
                <div class="meta">${esc(t.updated_at || t.status)} · ${esc(t.amount || "")} · qty ${esc(t.quantity)} · ${t.credited ? "sudah kredit" : "belum kredit"}</div>
                <div>${esc(t.supporter_name || "—")} · ${esc(t.email || "tanpa email")}</div>
                <div class="meta">${esc(t.message || "(pesan kosong)")}${t.pay_code ? ` · ${esc(t.pay_code)}` : ""}</div>
                <div class="meta">${esc(t.order_id)}</div>
              </div>`,
          )
          .join("")
      : `<p class="meta">Tidak ada hasil untuk pencarian ini.</p>`;
  }
  renderTrakteerList("");
  if (trakteerSearch) {
    trakteerSearch.value = "";
    trakteerSearch.oninput = () => renderTrakteerList(trakteerSearch.value.trim().toLowerCase());
  }
});

$("credit-grant")?.addEventListener("click", async () => {
  const senderVal = $("credit-sender").value.trim();
  const deltaVal = Number($("credit-delta").value);
  if (!senderVal) {
    $("credit-msg").className = "msg err";
    $("credit-msg").textContent = "Isi identitas pengguna terlebih dahulu.";
    return;
  }
  const { res, data } = await api("/v1/admin/accounts/credit", {
    method: "POST",
    body: JSON.stringify({
      sender_id: senderVal,
      delta: Number.isFinite(deltaVal) ? deltaVal : 0,
    }),
  });
  $("credit-msg").className = `msg ${res.ok ? "ok" : "err"}`;
  $("credit-msg").textContent = res.ok ? `Kredit sekarang ${data.credits}.` : data.message || "Gagal.";
});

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

$("admin-settings-btn")?.addEventListener("click", async () => {
  if ($("admin-settings-pop")) $("admin-settings-pop").hidden = false;
  const { res, data } = await api("/v1/admin/settings");
  if (res.ok && $("unlink-hours")) $("unlink-hours").value = String(data.unlink_grace_hours ?? 72);
  if (res.ok && $("follow-days")) $("follow-days").value = String(data.follow_cache_days ?? 30);
});

$("follow-save")?.addEventListener("click", async () => {
  const days = Number($("follow-days").value);
  const { res, data } = await api("/v1/admin/settings", {
    method: "PUT",
    body: JSON.stringify({ follow_cache_days: days }),
  });
  if ($("follow-msg")) {
    $("follow-msg").className = `msg ${res.ok ? "ok" : "err"}`;
    $("follow-msg").textContent = res.ok ? `Hasil follow disimpan ${data.follow_cache_days} hari.` : data.message || "Gagal menyimpan.";
  }
});

$("unlink-save")?.addEventListener("click", async () => {
  const hours = Number($("unlink-hours").value);
  const { res, data } = await api("/v1/admin/settings", {
    method: "PUT",
    body: JSON.stringify({ unlink_grace_hours: hours }),
  });
  if ($("unlink-msg")) {
    $("unlink-msg").className = `msg ${res.ok ? "ok" : "err"}`;
    $("unlink-msg").textContent = res.ok ? `Jeda disimpan: ${data.unlink_grace_hours} jam.` : data.message || "Gagal menyimpan.";
  }
});

$("admin-settings-close")?.addEventListener("click", () => {
  if ($("admin-settings-pop")) $("admin-settings-pop").hidden = true;
});

$("admin-settings-pop")?.addEventListener("click", (e) => {
  if (e.target === $("admin-settings-pop")) $("admin-settings-pop").hidden = true;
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
  const fillsender = t.getAttribute("data-fillsender");
  if (t.classList.contains("sub-body")) {
    t.dataset.expanded = t.dataset.expanded === "1" ? "0" : "1";
    return;
  }
  if (fillsender) {
    if ($("admin-settings-pop")) $("admin-settings-pop").hidden = false;
    if ($("credit-card")) $("credit-card").open = true;
    const input = $("credit-sender");
    if (input) {
      input.value = fillsender;
      input.focus();
    }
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
  const notify = t.getAttribute("data-notify");
  const tgcode = t.getAttribute("data-tgcode");
  const addword = t.getAttribute("data-addword");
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
    const banRes = await api(`/v1/admin/bases/${ban}/bans`, { method: "POST", body: JSON.stringify({ sender_id: sender }) });
    showToast(banRes.res.ok ? "Pengguna di-ban." : "Gagal ban.", banRes.res.ok);
    refresh();
    return;
  }
  if (kill) {
    const killRes = await api(`/v1/admin/bases/${kill}/kill-switch`, {
      method: "POST",
      body: JSON.stringify({ enabled: t.getAttribute("data-on") !== "1" }),
    });
    showToast(killRes.res.ok ? "Kill switch diubah." : "Gagal mengubah kill switch.", killRes.res.ok);
    refresh();
    return;
  }
  if (notify) {
    const notifyRes = await api(`/v1/admin/submissions/${notify}/notify`, { method: "POST" });
    showToast(notifyRes.res.ok ? "Kartu terkirim ke Telegram." : notifyRes.data.message || "Gagal mengirim ke Telegram.", notifyRes.res.ok);
    return;
  }
  if (tgcode) {
    const codeRes = await api("/v1/admin/telegram-chat/code", { method: "POST" });
    if (codeRes.res.ok) {
      adminChatCode = codeRes.data.code;
      showToast(`Kirim /chat ${codeRes.data.code} ke bot.`);
      refresh();
    } else {
      showToast(codeRes.data.message || "Gagal membuat kode.", false);
    }
    return;
  }
  const rebot = t.getAttribute("data-rebot");
  if (rebot) {
    const reconnectRes = await api(`/v1/admin/bases/${rebot}/telegram`, {
      method: "PUT",
      body: JSON.stringify({}),
    });
    showToast(
      reconnectRes.res.ok ? "Webhook disambungkan ulang." : reconnectRes.data.message || "Gagal menyambungkan ulang.",
      reconnectRes.res.ok,
    );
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
  const managefilter = t.getAttribute("data-managefilter");
  if (managefilter) {
    if ($("admin-settings-pop")) $("admin-settings-pop").hidden = false;
    if ($("rules-filter-card")) $("rules-filter-card").open = true;
    const sel = $("filter-base-select");
    if (sel) {
      sel.value = managefilter;
      loadBaseLimitsAndRules(managefilter);
    }
    return;
  }
  if (active) {
    const { res, data } = await api(`/v1/admin/bases/${active}/status`, {
      method: "POST",
      body: JSON.stringify({ status: "active" }),
    });
    showToast(res.ok ? "Base diaktifkan." : (data.message || "Tidak bisa aktif. Connect/tandai X dulu."), res.ok);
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

refresh();
setInterval(() => {
  if (!$("list-card").hidden) refresh();
}, 8000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
});


let cachedBases = [];

async function loadBaseLimitsAndRules(baseId) {
  if (!baseId) return;
  const baseRes = await api(`/v1/admin/bases/${baseId}`);
  if (baseRes.res.ok && baseRes.data.base) {
    const b = baseRes.data.base;
    if ($("limit-max-hashtags")) $("limit-max-hashtags").value = b.max_hashtags ?? 3;
    if ($("limit-max-mentions")) $("limit-max-mentions").value = b.max_mentions ?? 2;
    if ($("limit-min-chars")) $("limit-min-chars").value = b.min_chars ?? 10;
    if ($("limit-max-chars")) $("limit-max-chars").value = b.max_chars ?? 250;
    if ($("limit-quota-hour")) $("limit-quota-hour").value = b.quota_per_sender_hour ?? 3;
    if ($("limit-quota-day")) $("limit-quota-day").value = b.quota_per_sender_day ?? 8;
    if ($("limit-reject-urls")) $("limit-reject-urls").checked = b.reject_urls ?? true;
  }

  await renderFilterWordChips(baseId);
}

async function renderFilterWordChips(baseId) {
  const chipsBox = $("filter-words-chips");
  if (!chipsBox) return;
  chipsBox.innerHTML = '<span class="meta">Memuat kata terlarang...</span>';
  const rulesRes = await api(`/v1/admin/filter-rules?base_id=${baseId}`);
  const rules = rulesRes.data.rules || [];
  if (!rules.length) {
    chipsBox.innerHTML = '<span class="meta">Belum ada kata terlarang untuk base ini.</span>';
    return;
  }
  chipsBox.innerHTML = rules
    .map(
      (r) =>
        `<span class="word-chip">
          <span>${esc(r.value)}</span>
          <button type="button" class="chip-del" data-delrule="${r.id}" title="Hapus kata ini">✕</button>
        </span>`
    )
    .join("");
}

function updateBaseFilterSelect(bases, selectedId) {
  cachedBases = bases || [];
  const sel = $("filter-base-select");
  if (!sel) return;
  const cur = selectedId || sel.value || (bases[0]?.id ?? "");
  sel.innerHTML = bases
    .map((b) => `<option value="${esc(b.id)}" ${b.id === cur ? "selected" : ""}>${esc(b.name)} (@${esc(b.handle_x)})</option>`)
    .join("");
  if (cur) loadBaseLimitsAndRules(cur);
}

$("filter-base-select")?.addEventListener("change", (e) => {
  loadBaseLimitsAndRules(e.target.value);
});

$("save-base-limits")?.addEventListener("click", async () => {
  const baseId = $("filter-base-select")?.value;
  if (!baseId) return;
  const payload = {
    max_hashtags: Number($("limit-max-hashtags").value),
    max_mentions: Number($("limit-max-mentions").value),
    min_chars: Number($("limit-min-chars").value),
    max_chars: Number($("limit-max-chars").value),
    quota_per_sender_hour: Number($("limit-quota-hour").value),
    quota_per_sender_day: Number($("limit-quota-day").value),
    reject_urls: $("limit-reject-urls").checked,
  };
  const { res, data } = await api(`/v1/admin/bases/${baseId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  $("limits-msg").className = `msg ${res.ok ? "ok" : "err"}`;
  $("limits-msg").textContent = res.ok ? "Batasan base berhasil disimpan." : data.message || "Gagal menyimpan.";
  showToast(res.ok ? "Batasan base berhasil disimpan." : "Gagal menyimpan batasan.", res.ok);
  if (res.ok) refresh();
});

$("add-filter-word")?.addEventListener("click", async () => {
  const baseId = $("filter-base-select")?.value;
  const wordInp = $("new-filter-word");
  const word = wordInp?.value.trim();
  if (!baseId || !word) {
    $("filter-word-msg").className = "msg err";
    $("filter-word-msg").textContent = "Tulis kata terlarang terlebih dahulu.";
    return;
  }
  const { res, data } = await api("/v1/admin/filter-rules", {
    method: "POST",
    body: JSON.stringify({
      scope: "base",
      base_id: baseId,
      kind: "word",
      value: word,
    }),
  });
  $("filter-word-msg").className = `msg ${res.ok ? "ok" : "err"}`;
  $("filter-word-msg").textContent = res.ok ? `Kata "${word}" ditambahkan.` : data.message || "Gagal menambah kata.";
  showToast(res.ok ? `Kata "${word}" ditambahkan.` : "Gagal menambah kata.", res.ok);
  if (res.ok) {
    wordInp.value = "";
    renderFilterWordChips(baseId);
    refresh();
  }
});

$("filter-words-chips")?.addEventListener("click", async (e) => {
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;
  const delRule = t.getAttribute("data-delrule");
  if (delRule) {
    const { res } = await api(`/v1/admin/filter-rules/${delRule}`, { method: "DELETE" });
    showToast(res.ok ? "Kata terlarang dihapus." : "Gagal menghapus kata.", res.ok);
    const baseId = $("filter-base-select")?.value;
    if (baseId) renderFilterWordChips(baseId);
    refresh();
  }
});


// ==================== LOG EVENT WEBHOOK ====================
let eventsOffset = 0;
const eventsLimit = 30;
let eventsTotal = 0;
let eventsSearchDebounce = null;

function sourceBadge(source) {
  if (source === "x_activity") return '<span class="badge" style="background:#1d9bf0; color:#fff; font-size:0.75rem; padding: 2px 6px;">X (XAA)</span>';
  if (source === "telegram") return '<span class="badge" style="background:#2481cc; color:#fff; font-size:0.75rem; padding: 2px 6px;">Telegram</span>';
  if (source === "trakteer") return '<span class="badge" style="background:#f97316; color:#fff; font-size:0.75rem; padding: 2px 6px;">Trakteer</span>';
  return `<span class="badge" style="background:#555; color:#eee; font-size:0.75rem; padding: 2px 6px;">${esc(source)}</span>`;
}

function eventStatusBadge(status, error) {
  if (status === "processed") return '<span class="badge badge-published" style="font-size:0.75rem;">processed</span>';
  if (status === "received") return '<span class="badge badge-queued" style="font-size:0.75rem;">received</span>';
  if (status === "failed") return `<span class="badge badge-rejected" style="font-size:0.75rem;" title="${esc(error || 'Failed')}">failed</span>`;
  return `<span class="badge" style="background:#444; color:#bbb; font-size:0.75rem;">${esc(status)}</span>`;
}

async function loadEvents() {
  const tbody = $("events-tbody");
  const table = $("events-table");
  const empty = $("events-empty");
  if (!tbody || !table || !empty) return;

  empty.hidden = false;
  empty.textContent = "Memuat event...";
  table.hidden = true;

  const source = $("events-source-filter")?.value || "all";
  const status = $("events-status-filter")?.value || "all";
  const search = $("events-search")?.value.trim() || "";

  const q = new URLSearchParams({
    source,
    status,
    search,
    limit: String(eventsLimit),
    offset: String(eventsOffset),
  });

  const { res, data } = await api(`/v1/admin/events?${q}`);
  if (!res.ok) {
    empty.textContent = data.message || "Gagal memuat log event.";
    return;
  }

  const list = data.events || [];
  eventsTotal = data.total || 0;

  if (!list.length) {
    empty.textContent = search || source !== "all" || status !== "all" ? "Tidak ada event yang cocok dengan filter." : "Belum ada event webhook yang tercatat.";
    if ($("events-meta")) $("events-meta").textContent = `Menampilkan 0 dari ${eventsTotal} event`;
    if ($("events-prev-btn")) $("events-prev-btn").disabled = eventsOffset === 0;
    if ($("events-next-btn")) $("events-next-btn").disabled = true;
    return;
  }

  empty.hidden = true;
  table.hidden = false;

  tbody.innerHTML = list
    .map(
      (ev) => `
      <tr style="border-bottom: 1px solid rgba(255,255,255,0.05); vertical-align: middle;">
        <td style="padding: 0.5rem 0.75rem; white-space: nowrap; font-size: 0.8rem; color: var(--muted); cursor: default;" title="${new Date(ev.createdAt).toLocaleString('id-ID')}">${formatTime(ev.createdAt)}</td>
        <td style="padding: 0.5rem 0.75rem;">${sourceBadge(ev.source)}</td>
        <td style="padding: 0.5rem 0.75rem; font-family: monospace; font-size: 0.82rem; font-weight: 600;">${esc(ev.eventType || "-")}</td>
        <td style="padding: 0.5rem 0.75rem; font-family: monospace; font-size: 0.8rem; color: var(--muted); max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${esc(ev.externalEventId || '')}">${esc(ev.externalEventId || "-")}</td>
        <td style="padding: 0.5rem 0.75rem;">${eventStatusBadge(ev.status, ev.error)}</td>
        <td style="padding: 0.5rem 0.75rem; text-align: right; white-space: nowrap;">
          <button type="button" class="btn-sm ghost" data-view-event="${esc(ev.id)}" style="font-size: 0.78rem; padding: 0.2rem 0.55rem;">Lihat JSON</button>
        </td>
      </tr>
    `
    )
    .join("");

  const start = eventsOffset + 1;
  const end = Math.min(eventsOffset + list.length, eventsTotal);
  if ($("events-meta")) $("events-meta").textContent = `Menampilkan ${start}–${end} dari ${eventsTotal} event`;

  if ($("events-prev-btn")) $("events-prev-btn").disabled = eventsOffset === 0;
  if ($("events-next-btn")) $("events-next-btn").disabled = eventsOffset + list.length >= eventsTotal;
}

$("admin-events-btn")?.addEventListener("click", () => {
  if ($("admin-events-pop")) $("admin-events-pop").hidden = false;
  eventsOffset = 0;
  loadEvents();
});

$("admin-events-close")?.addEventListener("click", () => {
  if ($("admin-events-pop")) $("admin-events-pop").hidden = true;
});

$("events-refresh-btn")?.addEventListener("click", () => {
  loadEvents();
});

$("events-source-filter")?.addEventListener("change", () => {
  eventsOffset = 0;
  loadEvents();
});

$("events-status-filter")?.addEventListener("change", () => {
  eventsOffset = 0;
  loadEvents();
});

$("events-search")?.addEventListener("input", () => {
  clearTimeout(eventsSearchDebounce);
  eventsSearchDebounce = setTimeout(() => {
    eventsOffset = 0;
    loadEvents();
  }, 300);
});

$("events-prev-btn")?.addEventListener("click", () => {
  eventsOffset = Math.max(0, eventsOffset - eventsLimit);
  loadEvents();
});

$("events-next-btn")?.addEventListener("click", () => {
  if (eventsOffset + eventsLimit < eventsTotal) {
    eventsOffset += eventsLimit;
    loadEvents();
  }
});

$("events-prune-btn")?.addEventListener("click", async () => {
  if (!confirm("Hapus semua log event yang lebih lama dari 14 hari?")) return;
  const { res, data } = await api("/v1/admin/events/prune", {
    method: "POST",
    body: JSON.stringify({ days: 14 }),
  });
  showToast(res.ok ? data.message : "Gagal membersihkan log.", res.ok);
  if (res.ok) {
    eventsOffset = 0;
    loadEvents();
  }
});

$("events-tbody")?.addEventListener("click", async (e) => {
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;
  const eventId = t.getAttribute("data-view-event");
  if (!eventId) return;

  t.textContent = "...";
  const { res, data } = await api(`/v1/admin/events/${eventId}`);
  t.textContent = "Lihat JSON";

  if (!res.ok || !data.event) {
    showToast("Gagal mengambil detail event.", false);
    return;
  }

  const ev = data.event;
  if ($("event-detail-title")) {
    $("event-detail-title").textContent = `Detail Event: ${ev.eventType || ev.source}`;
  }
  if ($("event-detail-summary")) {
    $("event-detail-summary").innerHTML = `
      Sumber: <strong>${esc(ev.source)}</strong> · 
      Status: <strong>${esc(ev.status)}</strong> · 
      Waktu: ${formatTime(ev.createdAt)} (${new Date(ev.createdAt).toLocaleString("id-ID")})
      ${ev.error ? `<div style="color: #ef4444; margin-top: 0.3rem;">Error: ${esc(ev.error)}</div>` : ""}
    `;
  }
  if ($("event-detail-json")) {
    $("event-detail-json").textContent = JSON.stringify(ev.payload, null, 2);
  }
  if ($("event-detail-pop")) $("event-detail-pop").hidden = false;
});

$("event-detail-close")?.addEventListener("click", () => {
  if ($("event-detail-pop")) $("event-detail-pop").hidden = true;
});
