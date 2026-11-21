/**
 * Script untuk mengekstrak dan mengekspor kunci X Chat (@xdevplatform/chat-xdk-server)
 * menggunakan token bot X dan PIN Juicebox yang ada di .env.
 *
 * Jalankan:
 * npx tsx scripts/export-x-chat-keys.ts
 */
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config({
  path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".env"),
});

async function main() {
  const botToken = process.env.X_BOT_BEARER_TOKEN;
  const botUserId = process.env.X_BOT_USER_ID;
  const pin = process.env.X_BOT_JUICEBOX_PIN;

  if (!botToken || !botUserId) {
    console.error("❌ X_BOT_BEARER_TOKEN dan X_BOT_USER_ID harus ada di .env.");
    process.exit(1);
  }

  if (!pin) {
    console.error("❌ X_BOT_JUICEBOX_PIN harus ada di .env untuk membuka kunci Juicebox.");
    process.exit(1);
  }

  console.log(`Mengambil public keys & konfigurasi Juicebox untuk Bot User ID: ${botUserId}...`);

  const url = `https://api.x.com/2/users/${encodeURIComponent(botUserId)}/public_keys?public_key.fields=juicebox_config,public_key_version,public_key,signing_public_key,identity_public_key_signature`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${botToken}`,
      "Content-Type": "application/json",
    },
  });

  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) {
    console.error("❌ Gagal mengambil public_keys dari X API:", res.status, json);
    process.exit(1);
  }

  const dataRows = Array.isArray(json.data) ? json.data : [];
  if (dataRows.length === 0) {
    console.error("❌ Tidak ada data public_key yang ditemukan untuk bot ini.");
    process.exit(1);
  }

  const primaryRow = dataRows[0] || {};
  const version = String(primaryRow.public_key_version || "1");
  const juiceboxConfig = primaryRow.juicebox_config
    ? typeof primaryRow.juicebox_config === "string"
      ? primaryRow.juicebox_config
      : JSON.stringify(primaryRow.juicebox_config)
    : undefined;

  console.log(`✅ Data ditemukan. Public Key Version: ${version}`);

  try {
    const { createChat } = await import("@xdevplatform/chat-xdk-server");
    const chat = await createChat({
      juiceboxConfig,
      getAuthToken: async (realmId) => {
        const tokenRes = await fetch(`https://api.x.com/2/chat/juicebox/token?realm=${encodeURIComponent(realmId)}`, {
          headers: { Authorization: `Bearer ${botToken}` },
        });
        if (!tokenRes.ok) throw new Error(`Juicebox auth token failed: status ${tokenRes.status}`);
        return tokenRes.text();
      },
    });

    console.log("Membuka kunci Juicebox dengan PIN...");
    await chat.unlock(pin);

    const keys = chat.exportKeys();
    const keysB64 = Buffer.from(keys).toString("base64");
    keys.fill(0);
    chat.free();

    console.log("\n========================================================");
    console.log("🎉 BERHASIL MENGEKSPOR KUNCI X CHAT!");
    console.log("========================================================");
    console.log(`X_CHAT_KEYS_B64="${keysB64}"`);
    console.log(`X_CHAT_KEY_VERSION="${version}"`);
    console.log("========================================================");
    console.log("Simpan kedua baris di atas ke dalam variabel environment Railway / .env Anda.");
    console.log("Setelah kunci tersimpan, PIN Juicebox tidak lagi dibutuhkan saat proses boot server.\n");
  } catch (err) {
    console.error("❌ Gagal mengekstrak kunci dari Juicebox:", err);
    process.exit(1);
  }
}

main();
