export const $ = (id) => document.getElementById(id);

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: "include",
    headers: { "content-type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

export function formatTime(iso) {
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

export function adminStatusLabel(status) {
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

export function showToast(msg, ok = true) {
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

export function showModal(id) {
  const el = $(id);
  if (!el) return;
  el.hidden = false;
  el.classList.add("is-open");
}

export function hideModal(id) {
  const el = $(id);
  if (!el) return;
  el.classList.remove("is-open");
  el.hidden = true;
}

