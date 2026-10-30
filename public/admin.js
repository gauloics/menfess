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
          `<div class="meta" style="margin-top:0.35rem">
            <strong>${esc(s.status)}</strong> · ${esc(s.body)}
            ${s.status === "queued" ? `<button type="button" class="ghost" data-cancel="${s.id}">Batal</button>` : ""}
            ${s.status === "published" ? `<button type="button" class="ghost" data-delpost="${s.id}">Hapus di X</button>` : ""}
            <button type="button" class="ghost" data-fillsender="${esc(s.sender_id)}">+ Kredit</button>
            <button type="button" class="ghost" data-ban="${esc(b.id)}" data-sender="${esc(s.sender_id)}">Ban</button>
          </div>`,
      )
      .join("");
    const ruleLines = (rules.data.rules || [])
      .map((r) => `${r.scope}:${r.kind}:${r.value}`)
      .join(", ");
    el.innerHTML = `
      <strong>${esc(b.name)}</strong>
      <span class="meta">@${esc(b.x_username || b.handle_x)} · ${esc(b.status)} · listed ${b.is_listed ? "yes" : "no"} · X ${esc(b.x_token_status)} · TG ${esc(b.telegram_status)} @${esc(b.telegram_bot_username || "-")} · antrian ${b.queued_count} · kill ${b.kill_switch ? "on" : "off"}</span>
      ${b.tagline ? `<p class="rules">${esc(b.tagline)}</p>` : ""}
      <div style="margin-top:0.5rem;display:flex;gap:0.4rem;flex-wrap:wrap">
        <a class="btn" href="/v1/admin/bases/${b.id}/x/connect/start">Hubungkan / sinkron X</a>
        <button type="button" class="ghost" data-active="${b.id}">Aktifkan</button>
        <button type="button" class="ghost" data-pause="${b.id}">Pause</button>
        <button type="button" class="ghost" data-kill="${b.id}" data-on="${b.kill_switch ? "1" : "0"}">${b.kill_switch ? "Kill off" : "Kill on"}</button>
      </div>
      <div class="meta" style="margin-top:0.6rem">Bot token Telegram (BotFather)</div>
      <input data-bottoken="${b.id}" placeholder="123:ABC..." autocomplete="off" />
      <button type="button" data-savebot="${b.id}" style="margin-top:0.4rem">Simpan bot</button>
      <div class="meta" style="margin-top:0.6rem">Filter kata: ${esc(ruleLines) || "(kosong)"}</div>
      <input data-word="${b.id}" placeholder="kata terlarang" />
      <button type="button" data-addword="${b.id}">Tambah filter</button>
      ${rows || `<p class="meta">Belum ada kiriman.</p>`}`;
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
}

$("trakteer-load")?.addEventListener("click", async () => {
  const { res, data } = await api("/v1/admin/trakteer/history");
  $("trakteer-msg").className = `msg ${res.ok ? "ok" : "err"}`;
  if (!res.ok) {
    $("trakteer-msg").textContent = data.message || "Gagal memuat history.";
    return;
  }
  const tips = data.tips || [];
  $("trakteer-msg").textContent = tips.length ? `${tips.length} transaksi.` : "History kosong.";
  $("trakteer-list").innerHTML = tips.length
    ? tips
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
    : "";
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
    await api(`/v1/admin/submissions/${cancel}/cancel`, { method: "POST" });
    refresh();
    return;
  }
  if (delpost) {
    await api(`/v1/admin/submissions/${delpost}/delete-post`, { method: "POST" });
    refresh();
    return;
  }
  if (ban && sender) {
    await api(`/v1/admin/bases/${ban}/bans`, { method: "POST", body: JSON.stringify({ sender_id: sender }) });
    refresh();
    return;
  }
  if (kill) {
    await api(`/v1/admin/bases/${kill}/kill-switch`, {
      method: "POST",
      body: JSON.stringify({ enabled: t.getAttribute("data-on") !== "1" }),
    });
    refresh();
    return;
  }
  if (savebot) {
    const token = document.querySelector(`[data-bottoken="${savebot}"]`)?.value;
    const { res, data } = await api(`/v1/admin/bases/${savebot}/telegram`, {
      method: "PUT",
      body: JSON.stringify({ bot_token: token }),
    });
    if (!res.ok) alert(data.message || "Token bot gagal");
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
    refresh();
    return;
  }
  if (active) {
    const { res, data } = await api(`/v1/admin/bases/${active}/status`, {
      method: "POST",
      body: JSON.stringify({ status: "active" }),
    });
    if (!res.ok) alert(data.message || "Tidak bisa aktif. Connect/tandai X dulu.");
  }
  if (pause) {
    await api(`/v1/admin/bases/${pause}/status`, {
      method: "POST",
      body: JSON.stringify({ status: "paused" }),
    });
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
