import { $, esc, api, formatTime, showModal, hideModal } from "./admin-common.js";

const IDR_PER_USD = 18_000;

function money(micros) {
  const dollars = Number(micros || 0) / 1_000_000;
  const usd = dollars.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  const idr = Math.round(dollars * IDR_PER_USD).toLocaleString("id-ID", {
    style: "currency",
    currency: "IDR",
    maximumFractionDigits: 0,
  });
  return `${usd}<div class="meta">${idr}</div>`;
}

function card(label, window) {
  return `<div style="flex: 1; min-width: 150px; border: 1px solid var(--line); border-radius: 8px; padding: 0.7rem;"><span class="meta">${label}</span><div style="font-size: 1.15rem; font-weight: 700;">${money(window?.cost_micros)}</div><div class="meta">${window?.calls ?? 0} panggilan · ${window?.units ?? 0} unit</div></div>`;
}

export async function loadApiUsage() {
  const body = $("api-usage-body");
  if (!body) return;
  body.innerHTML = `<p class="meta">Mengambil catatan biaya...</p>`;
  const { res, data } = await api("/v1/admin/api-usage");
  if (!res.ok) {
    body.innerHTML = `<p class="msg err">${esc(data.message || "Gagal memuat biaya API.")}</p>`;
    return;
  }
  const rows = (data.operations || [])
    .map(
      (row) => `<tr>
        <td style="padding: 0.45rem 0.7rem;">${esc(row.source || "Lama")}</td>
        <td style="padding: 0.45rem 0.7rem;">${esc(row.label)}</td>
        <td style="padding: 0.45rem 0.7rem;">${row.calls}</td>
        <td style="padding: 0.45rem 0.7rem;">${row.units}</td>
        <td style="padding: 0.45rem 0.7rem; text-align: right;">${money(row.cost_micros)}</td>
      </tr>`,
    )
    .join("");
  const recent = (data.recent || [])
    .map(
      (row) => `<tr>
        <td style="padding: 0.4rem 0.7rem;">${esc(formatTime(row.created_at))}</td>
        <td style="padding: 0.4rem 0.7rem;">${esc(row.source || "Lama")}</td>
        <td style="padding: 0.4rem 0.7rem;">${esc(row.label)}${row.detail ? `<div class="meta">${esc(row.detail)}</div>` : ""}</td>
        <td style="padding: 0.4rem 0.7rem;">${row.http_status ?? "-"}</td>
        <td style="padding: 0.4rem 0.7rem;">${row.units}</td>
        <td style="padding: 0.4rem 0.7rem; text-align: right;">${money(row.cost_micros)}</td>
      </tr>`,
    )
    .join("");
  body.innerHTML = `
    <p class="meta">${esc(data.note || "")} Rupiah dihitung dengan kurs tetap Rp${IDR_PER_USD.toLocaleString("id-ID")} per USD.</p>
    <section style="display: flex; gap: 0.6rem; flex-wrap: wrap;">
      ${card("24 jam", data.windows?.day)}
      ${card("7 hari", data.windows?.week)}
      ${card("30 hari", data.windows?.month)}
    </section>
    <h3 style="margin: 1rem 0 0.4rem; font-size: 1rem;">Per asal, 30 hari</h3>
    <div style="max-height: 220px; overflow: auto; border: 1px solid var(--line); border-radius: 8px;">
      <table style="width: 100%; border-collapse: collapse; font-size: 0.85rem;">
        <thead><tr style="text-align: left;"><th style="padding: 0.45rem 0.7rem;">Asal</th><th>Jenis</th><th>Panggilan</th><th>Unit</th><th style="text-align: right; padding-right: 0.7rem;">Perkiraan</th></tr></thead>
        <tbody>${rows || `<tr><td class="meta" colspan="5" style="padding: 1rem;">Belum ada panggilan tercatat.</td></tr>`}</tbody>
      </table>
    </div>
    <h3 style="margin: 1rem 0 0.4rem; font-size: 1rem;">Terbaru</h3>
    <div style="max-height: 220px; overflow: auto; border: 1px solid var(--line); border-radius: 8px;">
      <table style="width: 100%; border-collapse: collapse; font-size: 0.85rem;">
        <thead><tr style="text-align: left;"><th style="padding: 0.4rem 0.7rem;">Waktu</th><th>Asal</th><th>Jenis</th><th>HTTP</th><th>Unit</th><th style="text-align: right; padding-right: 0.7rem;">Perkiraan</th></tr></thead>
        <tbody>${recent || `<tr><td class="meta" colspan="6" style="padding: 1rem;">Belum ada panggilan tercatat.</td></tr>`}</tbody>
      </table>
    </div>
  `;
}

export function initUsageModule() {
  $("admin-usage-btn")?.addEventListener("click", () => {
    showModal("admin-usage-pop");
    loadApiUsage();
  });
  $("admin-usage-close")?.addEventListener("click", () => hideModal("admin-usage-pop"));
  $("api-usage-refresh")?.addEventListener("click", () => loadApiUsage());
}
