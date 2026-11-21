---
trigger: always_on
description: Standar arsitektur X Chat E2EE (@xdevplatform/chat-xdk-server), penggantian DM versi lama, penanganan token xcbot_, webhook URL, dan tri-state follow verification.
---

# Standar Arsitektur X Chat E2EE & Bot X

Peraturan ini WAJIB diikuti dalam setiap pengembangan, perbaikan, dan pembaruan kode di proyek `menfess`. Endpoint Direct Message (DM) versi lama (`/2/dm_conversations`) telah ditinggalkan dan digantikan sepenuhnya oleh protokol **X Chat (End-to-End Encryption)**.

---

## 1. Penghentian DM Lama & Penggunaan Wajib X Chat E2EE
* **DM Versi Lama Deprecated**: DILARANG memanggil endpoint plaintext legacy seperti `POST /2/dm_conversations/with/:id/messages` atau `GET /2/dm_conversations/...` untuk akun bot.
* **X Chat E2EE Wajib**: Semua pengiriman pesan, notifikasi unfollow, dan percakapan bot WAJIB menggunakan modul `src/lib/x-chat.ts` yang ditenagai oleh `@xdevplatform/chat-xdk-server` (protokol E2EE resmi X Chat).
* **Fungsi Pengiriman**:
  * Pengiriman balasan bot melalui `deliverBotReply()` di `src/lib/bot-notification.ts` harus selalu memprioritaskan channel `"chat"` (`sendXChatMessage`) jika token bot berawalan `xcbot_` atau kunci chat terkonfigurasi.

---

## 2. Penanganan Kredensial & Token `xcbot_...`
* **Karakteristik Token `xcbot_`**:
  * Token bot yang berawalan `xcbot_...` adalah token khusus untuk X Chat SDK (`@xdevplatform/chat-xdk-server`).
  * Token ini **TIDAK BISA** dan **DILARANG** dikirim ke endpoint v2 plaintext `/2/dm_conversations` karena pasti menghasilkan error `401 Unauthorized` atau `403 Forbidden`.
* **Kunci Enkripsi (`X_CHAT_KEYS_B64` & `X_CHAT_KEY_VERSION`)**:
  * Bot beroperasi menggunakan kunci privat yang diekspor dari Juicebox melalui script `scripts/export-x-chat-keys.ts`.
  * Saat boot server, bot mengimpor kunci secara instan via `chat.importKeys()` tanpa melakukan panggilan unlock ke Juicebox di hot-path.
  * Kunci dimuat secara dinamis via `getActiveChatKeys()` dari tabel `platform_settings` (database terenkripsi AES-256) dengan fallback ke `env`.
* **Bukan Akun Interaktif**:
  * Bot `@AE_menfess_bot` adalah *machine/bot application identity*, bukan akun manusia yang memiliki formulir login password di browser.
  * Jangan pernah mencoba mengalihkan bot ke alur OAuth 2.0 PKCE 1-klik interaktif. Kredensial bot dikelola melalui form Admin (tersimpan terenkripsi di database) atau environment variable.

---

## 3. Konfigurasi `PUBLIC_BASE_URL` vs Webhook URL
* **`PUBLIC_BASE_URL` Selalu Root Origin**:
  * `PUBLIC_BASE_URL` di cloud/production harus selalu berupa root domain tanpa path (contoh: `https://app.railway.app`).
  * JANGAN PERNAH menambahkan path webhook (seperti `.../x/activity`) ke `PUBLIC_BASE_URL` karena variabel ini digunakan untuk redirect OAuth (`/v1/auth/x/callback`), link profil, dan navigasi aplikasi.
* **`X_ACTIVITY_WEBHOOK_URL`**:
  * URL webhook penuh dikelola melalui `env.xActivityWebhookUrl` (default: `${publicBaseUrl}/x/activity`).
  * Variabel `X_ACTIVITY_WEBHOOK_URL` dapat di-override di environment lokal (misal: saat menggunakan ngrok tunnel) tanpa mempengaruhi alur lainnya.
  * Endpoint webhook di Hono dipasang pada `/x/activity` dan `/v1/x/activity`, mendukung challenge CRC (`GET`) dan penanganan event (`POST`).

---

## 4. Tri-State Follow Check & Smart Inbound Fallback
* **Bukan Binary Boolean**:
  * Status pengecekan follow adalah tri-state: `"following" | "not_following" | "unknown"`.
  * Field `connection_status` pada `GET /2/users/:id?user.fields=connection_status` sering kali tidak dikembalikan (`undefined`) atau dibatasi oleh X API pada tier Free/Basic.
* **Smart Inbound Fallback**:
  * Jika status follow bernilai `"unknown"`, sistem DILARANG langsung melakukan hard-reject pada pengguna.
  * Periksa apakah pengguna memiliki catatan pesan masuk (`hasRecordedInboundBotMessage(xUserId)`). Jika pengguna sudah berhasil mengirim DM/Chat ke bot, anggap interaksi valid (soft-pass).
  * Sistem hanya boleh menolak dengan instruksi follow jika statusnya secara pasti adalah `"not_following"`.
