import { $, esc, api, formatTime, showToast, showModal, hideModal } from "./admin-common.js";

let eventsOffset = 0;
const eventsLimit = 30;
let eventsTotal = 0;
let eventsSearchDebounce = null;

export function sourceBadge(source) {
  if (source === "x_activity") {
    return '<span class="chip chip-x">𝕏 XAA</span>';
  }
  if (source === "telegram") {
    return '<span class="chip chip-tg">Telegram</span>';
  }
  if (source === "trakteer") {
    return '<span class="chip chip-warn">Trakteer</span>';
  }
  return `<span class="chip chip-muted">${esc(source)}</span>`;
}

export function eventStatusBadge(status, error) {
  if (status === "processed") {
    return '<span class="badge badge-published">processed</span>';
  }
  if (status === "received") {
    return '<span class="badge badge-queued">received</span>';
  }
  if (status === "failed") {
    return `<span class="badge badge-failed" title="${esc(error || 'Failed')}">failed</span>`;
  }
  return `<span class="badge" style="background:rgba(255,255,255,0.08); color:var(--muted);">${esc(status)}</span>`;
}

export async function loadEvents() {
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
    empty.textContent =
      search || source !== "all" || status !== "all"
        ? "Tidak ada event yang cocok dengan filter."
        : "Belum ada event webhook yang tercatat.";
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
      <tr style="border-bottom: 1px solid rgba(255,255,255,0.06); vertical-align: middle;">
        <td style="padding: 0.55rem 0.75rem; white-space: nowrap; font-size: 0.82rem; color: var(--muted);" title="${new Date(ev.createdAt).toLocaleString('id-ID')}">${formatTime(ev.createdAt)}</td>
        <td style="padding: 0.55rem 0.75rem;">${sourceBadge(ev.source)}</td>
        <td style="padding: 0.55rem 0.75rem; font-family: var(--mono); font-size: 0.82rem; font-weight: 600;">${esc(ev.eventType || "-")}</td>
        <td style="padding: 0.55rem 0.75rem; font-family: var(--mono); font-size: 0.8rem; color: var(--muted); max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${esc(ev.externalEventId || '')}">${esc(ev.externalEventId || "-")}</td>
        <td style="padding: 0.55rem 0.75rem;">${eventStatusBadge(ev.status, ev.error)}</td>
        <td style="padding: 0.55rem 0.75rem; text-align: right; white-space: nowrap;">
          <button type="button" class="btn-sm ghost" data-view-event="${esc(ev.id)}" style="font-size: 0.78rem; padding: 0.2rem 0.6rem;">Lihat JSON</button>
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

export function initEventsModule() {
  $("admin-events-btn")?.addEventListener("click", () => {
    showModal("admin-events-pop");
    eventsOffset = 0;
    loadEvents();
  });

  $("admin-events-close")?.addEventListener("click", () => {
    hideModal("admin-events-pop");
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
        ${ev.error ? `<div style="color: var(--danger); margin-top: 0.35rem; font-weight: 500;">Error: ${esc(ev.error)}</div>` : ""}
      `;
    }
    if ($("event-detail-json")) {
      $("event-detail-json").textContent = JSON.stringify(ev.payload, null, 2);
    }
    showModal("event-detail-pop");
  });

  $("event-detail-close")?.addEventListener("click", () => {
    hideModal("event-detail-pop");
  });
}

