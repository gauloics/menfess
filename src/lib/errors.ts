export const errorCatalog = {
  AUTH_REQUIRED: { http: 401, retryable: false, message: "Masuk dengan akun X untuk mengirim." },
  AUTH_INVALID: { http: 401, retryable: false, message: "Sesi berakhir. Masuk lagi." },
  AUTH_TELEGRAM_INVALID: {
    http: 401,
    retryable: false,
    message: "Sesi Telegram tidak valid. Tutup dan buka ulang Mini App.",
  },
  AUTH_X_DENIED: { http: 403, retryable: false, message: "Login X dibatalkan atau ditolak." },
  AUTH_ADMIN: { http: 401, retryable: false, message: "Masuk sebagai admin." },
  AUTH_NOT_ADMIN: { http: 403, retryable: false, message: "Akun X ini bukan admin." },
  ADMIN_X_EXPIRED: {
    http: 401,
    retryable: false,
    message: "Sesi X admin kedaluwarsa. Masuk ulang dengan X.",
  },
  BASE_NOT_FOUND: { http: 404, retryable: false, message: "Base tidak ditemukan." },
  BASE_NOT_LISTED: { http: 404, retryable: false, message: "Base tidak ditemukan." },
  BASE_DRAFT: { http: 403, retryable: false, message: "Base ini belum aktif." },
  BASE_PAUSED: { http: 503, retryable: true, message: "Base ini sedang istirahat. Coba lagi nanti." },
  BASE_DISABLED: { http: 403, retryable: false, message: "Base ini sudah ditutup." },
  BASE_NOT_READY: { http: 503, retryable: true, message: "Base belum siap menerima menfess." },
  BASE_X_TAKEN: { http: 409, retryable: false, message: "Akun X ini sudah terhubung ke base lain." },
  BASE_X_UNKNOWN: { http: 404, retryable: false, message: "Username X tidak ditemukan." },
  BASE_X_MISMATCH: {
    http: 409,
    retryable: false,
    message: "Akun X yang dihubungkan tidak sama dengan username base ini.",
  },
  BODY_REQUIRED: { http: 400, retryable: false, message: "Tulis menfess dulu." },
  BODY_TOO_SHORT: { http: 400, retryable: false, message: "Menfess terlalu pendek." },
  BODY_TOO_LONG: { http: 400, retryable: false, message: "Menfess terlalu panjang." },
  MEDIA_NOT_ALLOWED: { http: 400, retryable: false, message: "Unggahan media belum tersedia." },
  BASE_REQUIRED: { http: 400, retryable: false, message: "Pilih base." },
  FILTER_BLOCKED: { http: 400, retryable: false, message: "Menfess tidak lolos aturan base ini." },
  FILTER_URL: { http: 400, retryable: false, message: "Tautan belum diperbolehkan." },
  FILTER_MENTIONS: { http: 400, retryable: false, message: "Terlalu banyak mention." },
  FILTER_HASHTAGS: { http: 400, retryable: false, message: "Terlalu banyak hashtag." },
  FILTER_DUPLICATE: {
    http: 409,
    retryable: false,
    message: "Menfess serupa baru saja dikirim. Tunggu beberapa waktu.",
  },
  QUOTA_HOUR: { http: 429, retryable: true, message: "Batas kirim per jam tercapai. Coba lagi nanti." },
  QUOTA_DAY: { http: 429, retryable: true, message: "Batas kirim harian tercapai." },
  INSUFFICIENT_CREDITS: {
    http: 402,
    retryable: false,
    message: "Kredit menfess tidak cukup.",
  },
  LINK_INVALID: { http: 400, retryable: false, message: "Kode taut tidak valid atau kedaluwarsa." },
  LINK_SAME: { http: 400, retryable: false, message: "Akun ini sudah tertaut." },
  LINK_X_REQUIRED: {
    http: 403,
    retryable: false,
    message: "Pengguna Telegram wajib menautkan akun X. Buka login X di browser, atau masukkan kode taut.",
  },
  LINK_NOT_X: {
    http: 400,
    retryable: false,
    message: "Kode itu harus dari akun X. Masuk di web dengan X, lalu buat kode taut.",
  },
  DETACH_NONE: { http: 400, retryable: false, message: "Belum ada tautan yang bisa diganti." },
  DETACH_PENDING: { http: 409, retryable: false, message: "Penggantian akun sudah dijadwalkan." },
  DETACH_HOLD: {
    http: 409,
    retryable: false,
    message: "Penggantian akun sedang berjalan. Tautan baru ditutup sampai jeda selesai atau dibatalkan.",
  },
  MUST_FOLLOW: {
    http: 403,
    retryable: false,
    message: "Ikuti akun X base ini dulu sebelum mengirim.",
  },
  SENDER_BANNED: { http: 403, retryable: false, message: "Kamu tidak bisa mengirim ke base ini." },
  SENDER_BANNED_PLATFORM: { http: 403, retryable: false, message: "Akun tidak dapat mengirim menfess." },
  SLUG_LOCKED: { http: 400, retryable: false, message: "Slug tidak bisa diubah setelah base aktif." },
  INVALID_STATUS: { http: 400, retryable: false, message: "Perpindahan status tidak diizinkan." },
  RATE_LIMITED: { http: 429, retryable: true, message: "Terlalu banyak percobaan. Tunggu sebentar." },
  DEV_AUTH_DISABLED: { http: 403, retryable: false, message: "Auth pengembang tidak aktif." },
  X_OAUTH_NOT_CONFIGURED: {
    http: 503,
    retryable: true,
    message: "Login X belum dikonfigurasi.",
  },
  UNAVAILABLE: { http: 503, retryable: true, message: "Layanan sedang sibuk. Coba lagi." },
  PAY_UNAVAILABLE: {
    http: 503,
    retryable: true,
    message: "Isi kredit belum dikonfigurasi.",
  },
  VALIDATION_ERROR: { http: 400, retryable: false, message: "Data tidak valid." },
  FORBIDDEN: { http: 403, retryable: false, message: "Tidak diizinkan." },
  INTERNAL_ERROR: {
    http: 503,
    retryable: true,
    message: "Layanan sedang sibuk. Coba lagi.",
  },
  BODY_BLOCKED: { http: 400, retryable: false, message: "Konten tidak dapat diproses." },
} as const;

export type ErrorCode = keyof typeof errorCatalog;

export class ApiError extends Error {
  constructor(
    public code: ErrorCode,
    public extras?: { retryAfterSec?: number; field?: string; message?: string },
  ) {
    super(extras?.message ?? errorCatalog[code].message);
  }
}

export function errorBody(err: ApiError) {
  const meta = errorCatalog[err.code];
  return {
    ok: false as const,
    code: err.code,
    message: err.message,
    retryable: meta.retryable,
    retry_after_sec: err.extras?.retryAfterSec ?? null,
    field: err.extras?.field ?? null,
  };
}
