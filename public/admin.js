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
    queued: "Antrian",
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

async function paint() {
  const me = await api("/v1/admin/me");
  if (!me.res.ok) {
    if ($("desk")) $("desk").hidden = true;
    if ($("list-card")) $("list-card").hidden = true;
    if ($("admin-settings-pop")) $("admin-settings-pop").hidden = true;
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
  if ($("admin-settings-btn")) $("admin-settings-btn").hidden = false;
  if ($("admin-logout")) $("admin-logout").hidden = false;
  showProfile(me.data.display_name, me.data.x_username, me.data.x_user_id);
  const list = await api("/v1/admin/bases");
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
          <span class="meta" style="margin-left:0.5rem">@${esc(b.x_username || b.handle_x)} · ${esc(b.status)} · listed ${b.is_listed ? "yes" : "no"} · X ${esc(b.x_token_status)} · TG ${esc(b.telegram_status)} @${esc(b.telegram_bot_username || "-")} · antrian ${b.queued_count} · kill ${b.kill_switch ? "on" : "off"}</span>
        </summary>
      ${b.tagline ? `<p class="rules">${esc(b.tagline)}</p>` : ""}
      <div style="margin-top:0.5rem;display:flex;gap:0.4rem;flex-wrap:wrap">
        <a class="btn" href="/v1/admin/bases/${b.id}/x/connect/start">Hubungkan / sinkron X</a>
        <button type="button" class="ghost" data-active="${b.id}">Aktifkan</button>
        <button type="button" class="ghost" data-pause="${b.id}">Pause</button>
        <button type="button" class="ghost" data-kill="${b.id}" data-on="${b.kill_switch ? "1" : "0"}">${b.kill_switch ? "Kill off" : "Kill on"}</button>
      </div>
      <details class="settings-item" style="margin-top:0.8rem">
        <summary>Integrasi &amp; Filter Kata</summary>
        <div style="padding:0.4rem 0">
          <div class="meta">Bot token Telegram (BotFather)</div>
          <div style="display:flex;gap:0.4rem;margin-top:0.3rem">
            <input data-bottoken="${b.id}" placeholder="123:ABC..." autocomplete="off" style="flex:1" />
            <button type="button" class="btn-sm" data-savebot="${b.id}">Simpan bot</button>
          </div>
          <div class="meta" style="margin-top:0.7rem">Filter kata: ${esc(ruleLines) || "(kosong)"}</div>
          <div style="display:flex;gap:0.4rem;margin-top:0.3rem">
            <input data-word="${b.id}" placeholder="kata terlarang" style="flex:1" />
            <button type="button" class="btn-sm" data-addword="${b.id}">Tambah filter</button>
          </div>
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

$("admin-settings-btn")?.addEventListener("click", () => {
  if ($("admin-settings-pop")) $("admin-settings-pop").hidden = false;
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
  if (savebot) {
    const token = document.querySelector(`[data-bottoken="${savebot}"]`)?.value;
    const { res, data } = await api(`/v1/admin/bases/${savebot}/telegram`, {
      method: "PUT",
      body: JSON.stringify({ bot_token: token }),
    });
    showToast(res.ok ? "Bot token tersimpan." : (data.message || "Token bot gagal"), res.ok);
    refresh();
    return;
  }
  if (addword) {
    const value = document.querySelector(`[data-word="${addword}"]`)?.value;
    if (value) {
      await api("/v1/admin/filter-rules", {
        method: "POST",
        body: JSON.stringify({ scope: "base", base_id: addword, kind: "word", value }),
      });
    }
    showToast("Filter kata ditambahkan.");
    refresh();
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
