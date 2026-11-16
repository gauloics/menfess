import { createChat } from "@xdevplatform/chat-xdk-server";
import { env } from "../src/env.js";

if (!env.xBotToken || !env.xBotUserId) {
  console.error("X_BOT_BEARER_TOKEN dan X_BOT_USER_ID wajib diisi.");
  process.exit(1);
}

const chat = await createChat();
const registration = chat.generateKeypairs();
const publicKey = registration.publicKey;
const res = await fetch(`https://api.x.com/2/users/${encodeURIComponent(env.xBotUserId)}/public_keys`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${env.xBotToken}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    public_key: {
      identity_public_key_signature: publicKey.identityPublicKeySignature,
      public_key: publicKey.publicKey,
      public_key_fingerprint: publicKey.publicKeyFingerprint,
      registration_method: publicKey.registrationMethod,
      signing_public_key: publicKey.signingPublicKey,
      signing_public_key_signature: publicKey.signingPublicKeySignature,
    },
  }),
});
const json = (await res.json().catch(() => ({}))) as {
  data?: { public_key_version?: string; version?: string };
  detail?: string;
  title?: string;
};
if (!res.ok) {
  console.error(json.detail || json.title || `Pendaftaran kunci ditolak (${res.status}).`);
  process.exit(1);
}

const listed = await fetch(
  `https://api.x.com/2/users/${encodeURIComponent(env.xBotUserId)}/public_keys?public_key.fields=public_key_version,public_key_fingerprint`,
  { headers: { Authorization: `Bearer ${env.xBotToken}` } },
);
const listedJson = (await listed.json().catch(() => ({}))) as {
  data?: Array<{ public_key_version?: string; public_key_fingerprint?: string }>;
};
const match = listedJson.data?.find((row) => row.public_key_fingerprint === publicKey.publicKeyFingerprint);
const version = match?.public_key_version || json.data?.public_key_version || json.data?.version || "";
if (!version) {
  console.error("Kunci terdaftar, tetapi public_key_version tidak terbaca. Cek respons X lalu isi X_CHAT_KEY_VERSION.");
  console.error(JSON.stringify(json));
  process.exit(1);
}

const blob = Buffer.from(chat.exportKeys()).toString("base64");
console.log(`X_CHAT_KEY_VERSION=${version}`);
console.log(`X_CHAT_KEYS_B64=${blob}`);
console.log("Simpan kedua nilai itu di env server. Jangan commit blob kunci.");
