import { $, esc, api, showToast, showModal, hideModal } from "./admin-common.js";

let cachedBases = [];

export async function loadBaseLimitsAndRules(baseId) {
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

export async function renderFilterWordChips(baseId) {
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
        </span>`,
    )
    .join("");
}

export function updateBaseFilterSelect(bases, selectedId) {
  cachedBases = bases || [];
  const sel = $("filter-base-select");
  if (!sel) return;
  const cur = selectedId || sel.value || (bases[0]?.id ?? "");
  sel.innerHTML = bases
    .map(
      (b) =>
        `<option value="${esc(b.id)}" ${b.id === cur ? "selected" : ""}>${esc(b.name)} (@${esc(b.handle_x)})</option>`,
    )
    .join("");
  if (cur) loadBaseLimitsAndRules(cur);
}

export function openSettingsWithBaseFilter(baseId) {
  showModal("admin-settings-pop");
  if ($("rules-filter-card")) $("rules-filter-card").open = true;
  const sel = $("filter-base-select");
  if (sel) {
    sel.value = baseId;
    loadBaseLimitsAndRules(baseId);
  }
}

export function openSettingsWithCredit(senderId) {
  showModal("admin-settings-pop");
  if ($("credit-card")) $("credit-card").open = true;
  const input = $("credit-sender");
  if (input) {
    input.value = senderId;
    input.focus();
  }
}

export function initSettingsModule(onDataChanged) {
  $("admin-settings-btn")?.addEventListener("click", async () => {
    showModal("admin-settings-pop");
    const { res, data } = await api("/v1/admin/settings");
    if (res.ok && $("unlink-hours")) $("unlink-hours").value = String(data.unlink_grace_hours ?? 72);
    if (res.ok && $("follow-days")) $("follow-days").value = String(data.follow_cache_days ?? 30);
    if (res.ok && $("unfollow-signup-cost")) $("unfollow-signup-cost").value = String(data.signupCost ?? 1);
    if (res.ok && $("unfollow-event-cost")) $("unfollow-event-cost").value = String(data.eventCost ?? 1);
    if ($("bot-token-card")) $("bot-token-card").open = true;
    if (res.ok && $("bot-token-status")) {
      $("bot-token-status").innerHTML = data.has_x_bot_token
        ? '<span style="color: #22c55e;">🟢 Token bot X aktif dan tersimpan terenkripsi.</span>'
        : '<span style="color: #ef4444;">⚠️ Token bot X belum aktif / kosong di database maupun .env.</span>';
    }
  });

  $("admin-settings-close")?.addEventListener("click", () => {
    hideModal("admin-settings-pop");
  });

  $("admin-settings-pop")?.addEventListener("click", (e) => {
    if (e.target === $("admin-settings-pop")) hideModal("admin-settings-pop");
  });

  $("bot-token-save")?.addEventListener("click", async () => {
    const token = $("bot-token-input")?.value?.trim();
    if (!token) {
      if ($("bot-token-msg")) {
        $("bot-token-msg").className = "msg err";
        $("bot-token-msg").textContent = "Masukkan token bot X.";
      }
      return;
    }
    const { res, data } = await api("/v1/admin/bot-token", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    if ($("bot-token-msg")) {
      $("bot-token-msg").className = `msg ${res.ok ? "ok" : "err"}`;
      $("bot-token-msg").textContent = res.ok
        ? "Token bot X berhasil diperbarui!"
        : data.message || "Gagal menyimpan token.";
    }
    if (res.ok) {
      if ($("bot-token-input")) $("bot-token-input").value = "";
      if ($("bot-token-status")) $("bot-token-status").textContent = "✅ Token bot X terkonfigurasi dan aktif";
    }
  });

  $("follow-save")?.addEventListener("click", async () => {
    const days = Number($("follow-days").value);
    const { res, data } = await api("/v1/admin/settings", {
      method: "PUT",
      body: JSON.stringify({ follow_cache_days: days }),
    });
    if ($("follow-msg")) {
      $("follow-msg").className = `msg ${res.ok ? "ok" : "err"}`;
      $("follow-msg").textContent = res.ok
        ? `Hasil follow disimpan ${data.follow_cache_days} hari.`
        : data.message || "Gagal menyimpan.";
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
      $("unlink-msg").textContent = res.ok
        ? `Jeda disimpan: ${data.unlink_grace_hours} jam.`
        : data.message || "Gagal menyimpan.";
    }
  });

  $("unfollow-pricing-save")?.addEventListener("click", async () => {
    const signup = Number($("unfollow-signup-cost")?.value);
    const eventCost = Number($("unfollow-event-cost")?.value);
    const { res, data } = await api("/v1/admin/settings", {
      method: "PUT",
      body: JSON.stringify({ unfollow_signup_cost: signup, unfollow_event_cost: eventCost }),
    });
    if ($("unfollow-pricing-msg")) {
      $("unfollow-pricing-msg").className = `msg ${res.ok ? "ok" : "err"}`;
      $("unfollow-pricing-msg").textContent = res.ok
        ? `Tarif disimpan: daftar ${data.signupCost} kredit, tiap unfollow ${data.eventCost} kredit.`
        : data.message || "Gagal menyimpan.";
    }
  });

  $("trakteer-load")?.addEventListener("click", async () => {
    $("trakteer-list").innerHTML = '<p class="meta">Memuat histori...</p>';
    const { res, data } = await api("/v1/admin/trakteer/history");
    if (!res.ok) {
      $("trakteer-list").innerHTML = `<p class="msg err">${esc(data.message || "Gagal memuat histori.")}</p>`;
      return;
    }
    const tips = data.tips || [];
    const trakteerSearch = $("trakteer-search");
    if (!tips.length) {
      $("trakteer-list").innerHTML = '<p class="meta">Belum ada donasi.</p>';
      if (trakteerSearch) trakteerSearch.hidden = true;
      return;
    }
    if (trakteerSearch) trakteerSearch.hidden = false;

    function renderTrakteerList(q = "") {
      const filtered = q
        ? tips.filter((t) =>
            [t.supporter_name, t.email, t.message, t.pay_code, t.order_id, t.status].some((v) =>
              String(v || "").toLowerCase().includes(q),
            ),
          )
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
    if (res.ok && typeof onDataChanged === "function") onDataChanged();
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
      if (typeof onDataChanged === "function") onDataChanged();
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
      if (typeof onDataChanged === "function") onDataChanged();
    }
  });
}

