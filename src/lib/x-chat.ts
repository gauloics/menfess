import type {
  ConversationKeyChangeParams,
  EncryptMessageParams,
  PreparedConversationChange,
  SendPayload,
} from "@xdevplatform/chat-xdk-server";
import { sql } from "../db/index.js";
import { env } from "../env.js";
import { getActiveBotToken, getActiveChatKeys, setActiveChatKeys } from "./bot-token.js";
import { recordApiUsage } from "./api-usage.js";

/** X Chat conversation ids use ":" in events and "-" in URL paths. */
export function chatConversationPathId(conversationId: string): string {
  return conversationId.replace(/:/g, "-");
}

export type XChatSession = {
  verifyKeyBinding(identityPublicKeyB64: string, signingPublicKeyB64: string, identityPublicKeySignatureB64: string): boolean;
  prepareConversationKeyChange(params: ConversationKeyChangeParams): PreparedConversationChange;
  encryptMessage(params: EncryptMessageParams): SendPayload;
};

type PublicKeyRecord = {
  userId: string;
  identityPublicKey: string;
  publicKeyVersion: string;
  signingPublicKey: string;
  identityPublicKeySignature: string;
};

let sessionPromise: Promise<XChatSession> | null = null;

function authHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
}

function errorDetail(json: unknown, status: number) {
  const body = json && typeof json === "object" ? (json as { detail?: string; title?: string }) : {};
  return body.detail || body.title || `X Chat API responded with status ${status}`;
}

function publicKeyRecords(userId: string, json: unknown): PublicKeyRecord[] {
  const data = json && typeof json === "object" ? (json as { data?: unknown }).data : undefined;
  const rows = Array.isArray(data) ? data : [];
  const records: PublicKeyRecord[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    const identityPublicKey = typeof item.public_key === "string" ? item.public_key : "";
    const publicKeyVersion = item.public_key_version != null ? String(item.public_key_version) : "";
    const signingPublicKey = typeof item.signing_public_key === "string" ? item.signing_public_key : "";
    const identityPublicKeySignature =
      typeof item.identity_public_key_signature === "string" ? item.identity_public_key_signature : "";
    if (!identityPublicKey || !publicKeyVersion || !signingPublicKey || !identityPublicKeySignature) continue;
    records.push({ userId, identityPublicKey, publicKeyVersion, signingPublicKey, identityPublicKeySignature });
  }
  return records;
}

async function loadSession(): Promise<XChatSession> {
  const { keysB64, version } = await getActiveChatKeys();
  if (!keysB64 || !version || !env.xBotUserId) {
    throw new Error("Kunci X Chat belum dikonfigurasi. Isi X_CHAT_KEYS_B64 dan X_CHAT_KEY_VERSION.");
  }
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const { createChat } = await import("@xdevplatform/chat-xdk-server");
      const chat = await createChat();
      const keys = Buffer.from(keysB64, "base64");
      chat.importKeys({ keys, signingKeyVersion: version });
      keys.fill(0);
      chat.setIdentity({ userId: env.xBotUserId, signingKeyVersion: version });
      return chat;
    })().catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

async function fetchPublicKeys(userId: string, token: string, fetcher: typeof fetch): Promise<PublicKeyRecord[] | { error: string }> {
  const url = `https://api.x.com/2/users/${encodeURIComponent(userId)}/public_keys?public_key.fields=public_key_version,public_key,signing_public_key,identity_public_key_signature`;
  const res = await fetcher(url, { headers: authHeaders(token) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return { error: errorDetail(json, res.status) };
  return publicKeyRecords(userId, json);
}

export type SendXChatMessageOptions = {
  conversationId?: string | null;
  customFetch?: typeof fetch;
  session?: XChatSession;
  botToken?: string;
};

/**
 * Sends a canned reply on an encrypted X Chat conversation.
 * Refuses to fall back to the plaintext DM endpoint.
 */
/**
 * Automatically extracts rich-text entities (URLs and mentions) with exact UTF-8 byte offsets
 * required by the X Chat XDK protocol (@xdevplatform/chat-xdk-server) so that clients render them clickable.
 */
export function extractXChatEntities(text: string): [number, number, string][] {
  if (!text) return [];
  const encoder = new TextEncoder();
  const entities: [number, number, string][] = [];

  // 1. Detect URLs (strip trailing punctuation like . , ! ? ; :)
  const urlRegex = /https?:\/\/[^\s]+/g;
  let match: RegExpExecArray | null;
  while ((match = urlRegex.exec(text)) !== null) {
    const rawUrl = match[0].replace(/[.,!?;:]+$/, "");
    if (!rawUrl) continue;
    const startChar = match.index;
    const endChar = startChar + rawUrl.length;
    const startByte = encoder.encode(text.slice(0, startChar)).length;
    const endByte = encoder.encode(text.slice(0, endChar)).length;
    entities.push([startByte, endByte, "url"]);
  }

  // 2. Detect Mentions (@username)
  const mentionRegex = /(^|\s)(@[a-zA-Z0-9_]{1,15})/g;
  while ((match = mentionRegex.exec(text)) !== null) {
    const prefixLen = match[1].length;
    const mentionStr = match[2];
    const startChar = match.index + prefixLen;
    const endChar = startChar + mentionStr.length;
    const startByte = encoder.encode(text.slice(0, startChar)).length;
    const endByte = encoder.encode(text.slice(0, endChar)).length;
    entities.push([startByte, endByte, "mention"]);
  }

  return entities.sort((a, b) => a[0] - b[0]);
}

export async function sendXChatMessage(
  recipientUserId: string,
  text: string,
  options?: SendXChatMessageOptions,
): Promise<{ ok: boolean; conversationId?: string; error?: string }> {
  const botToken = options?.botToken ?? (await getActiveBotToken());
  if (!botToken) {
    return { ok: false, error: "X_BOT_BEARER_TOKEN belum dikonfigurasi di server." };
  }
  const chatKeys = await getActiveChatKeys();
  if (!options?.session && (!chatKeys.keysB64 || !chatKeys.version || !env.xBotUserId)) {
    return { ok: false, error: "Kunci X Chat belum dikonfigurasi. Isi X_CHAT_KEYS_B64 dan X_CHAT_KEY_VERSION." };
  }

  const fetcher = options?.customFetch ?? fetch;
  let session: XChatSession;
  try {
    session = options?.session ?? (await loadSession());
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  try {
    const [botKeys, recipientKeys] = await Promise.all([
      fetchPublicKeys(env.xBotUserId, botToken, fetcher),
      fetchPublicKeys(recipientUserId, botToken, fetcher),
    ]);
    if ("error" in botKeys) return { ok: false, error: botKeys.error };
    if ("error" in recipientKeys) return { ok: false, error: recipientKeys.error };
    if (botKeys.length === 0) {
      return { ok: false, error: "Kunci publik bot X Chat tidak ditemukan di X." };
    }
    if (recipientKeys.length === 0) {
      return {
        ok: false,
        error: "Kunci publik X Chat penerima belum terdaftar (pengguna belum mengaktifkan atau membuka X Chat E2EE di aplikasi X).",
      };
    }

    const verified = [...botKeys, ...recipientKeys].filter((row) =>
      session.verifyKeyBinding(row.identityPublicKey, row.signingPublicKey, row.identityPublicKeySignature),
    );
    if (!verified.some((row) => row.userId === env.xBotUserId) || !verified.some((row) => row.userId === recipientUserId)) {
      return { ok: false, error: "Kunci publik X Chat tidak valid." };
    }

    const prepared = session.prepareConversationKeyChange({
      publicKeys: verified.map((row) => ({
        userId: row.userId,
        identityPublicKey: row.identityPublicKey,
        publicKeyVersion: row.publicKeyVersion,
      })),
      conversationId: options?.conversationId ?? undefined,
    });

    const pathId = chatConversationPathId(prepared.conversationId || options?.conversationId || recipientUserId);
    const keysUrl = `https://api.x.com/2/chat/conversations/${encodeURIComponent(pathId)}/keys`;
    const keysRes = await fetcher(keysUrl, {
      method: "POST",
      headers: authHeaders(botToken),
      body: JSON.stringify({
        conversation_key_version: prepared.conversationKeyVersion,
        conversation_participant_keys: prepared.conversationParticipantKeys.map((row) => ({
          user_id: row.userId,
          encrypted_conversation_key: row.encryptedConversationKey,
          public_key_version: row.publicKeyVersion,
        })),
        action_signatures: prepared.actionSignatures.map((sig) => ({
          message_id: sig.messageId,
          encoded_message_event_detail: sig.encodedMessageEventDetail,
          message_event_signature: {
            signature: sig.messageEventSignature.signature,
            public_key_version: sig.messageEventSignature.publicKeyVersion,
            signature_version: sig.messageEventSignature.signatureVersion,
            signing_public_key: sig.messageEventSignature.signingPublicKey,
          },
        })),
      }),
    });
    const keysJson = (await keysRes.json().catch(() => ({}))) as { data?: { conversation_id?: string } };
    if (!keysRes.ok) {
      const errMsg = errorDetail(keysJson, keysRes.status);
      console.error(`Failed to rotate X Chat key for ${recipientUserId}:`, errMsg);
      return { ok: false, error: errMsg };
    }

    const conversationId = keysJson.data?.conversation_id || prepared.conversationId || pathId;
    const entities = extractXChatEntities(text);
    const payload = session.encryptMessage({
      conversationId,
      text,
      conversationKey: prepared.conversationKey,
      conversationKeyVersion: prepared.conversationKeyVersion,
      entities: entities.length > 0 ? entities : undefined,
    });
    const messageUrl = `https://api.x.com/2/chat/conversations/${encodeURIComponent(chatConversationPathId(conversationId))}/messages`;
    const messageRes = await fetcher(messageUrl, {
      method: "POST",
      headers: authHeaders(botToken),
      body: JSON.stringify({
        message_id: payload.messageId,
        encoded_message_create_event: payload.encodedMessageCreateEvent,
        encoded_message_event_signature: payload.encodedMessageEventSignature,
      }),
    });
    const messageJson = await messageRes.json().catch(() => ({}));
    if (!messageRes.ok) {
      const errMsg = errorDetail(messageJson, messageRes.status);
      console.error(`Failed to send X Chat message to ${recipientUserId}:`, errMsg);
      return { ok: false, error: errMsg };
    }
    return { ok: true, conversationId: chatConversationPathId(conversationId) };
  } catch (err) {
    console.error(`Network error sending X Chat message to ${recipientUserId}:`, err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ---------------------------------------------------------------------------
// Auto-register / import X Chat E2EE keys at startup
// ---------------------------------------------------------------------------

const PROVISIONING_LOCK_ID = 8822319; // Unique advisory lock ID for bot key provisioning

export type EnsureBotChatKeysResult = {
  ok: boolean;
  source?: "db" | "env" | "registered";
  version?: string;
  error?: string;
};

/**
 * Ensures the bot has X Chat E2EE keys ready using a zero-touch cloud flow.
 *
 * Implements architectural recommendations from Grok 4.7 & X docs:
 *  1. Uses Postgres advisory lock to avoid race conditions across multi-instance boots.
 *  2. Step 1: Check DB (getActiveChatKeys) → if keys exist & valid, session ready.
 *  3. Step 2: Check env (X_CHAT_KEYS_B64 + X_CHAT_KEY_VERSION) → save to DB & session ready.
 *  4. Step 3: Check X API (GET /2/users/:id/public_keys):
 *     - If keys already exist on X but DB/env is empty: FAIL-CLOSED. Do not generate
 *       new keys to avoid stranding old conversations or corrupting identity.
 *     - If no keys on X:
 *       a. Generate keypairs via chat.generateKeypairs()
 *       b. IMMEDIATELY export private key blob and persist to DB (private key first!)
 *       c. POST public key to X API
 *       d. Verify public key fingerprint & record final version
 *       e. Release lock
 */
export async function ensureBotChatKeys(): Promise<EnsureBotChatKeysResult> {
  const botUserId = env.xBotUserId;
  if (!botUserId) {
    return { ok: false, error: "X_BOT_USER_ID belum disetel." };
  }

  const botToken = await getActiveBotToken();
  if (!botToken) {
    return { ok: false, error: "X_BOT_BEARER_TOKEN belum disetel." };
  }

  // --- Step 1: Check DB (hot path, no lock needed) ---
  const dbKeys = await getActiveChatKeys();
  if (dbKeys.keysB64 && dbKeys.version && dbKeys.version !== "pending") {
    console.log(`[x-chat-keys] Kunci X Chat ditemukan di DB (version: ${dbKeys.version}), siap digunakan.`);
    sessionPromise = null;
    return { ok: true, source: "db", version: dbKeys.version };
  }

  // --- Step 2: Check env seed (fallback) ---
  if (env.xChatKeysB64 && env.xChatKeyVersion) {
    console.log("[x-chat-keys] Kunci X Chat ditemukan di env, menyimpan ke DB...");
    try {
      await setActiveChatKeys(env.xChatKeysB64, env.xChatKeyVersion);
      sessionPromise = null;
      console.log(`[x-chat-keys] Kunci dari env berhasil disimpan ke DB (version: ${env.xChatKeyVersion}).`);
      return { ok: true, source: "env", version: env.xChatKeyVersion };
    } catch (err) {
      console.error("[x-chat-keys] Gagal menyimpan kunci env ke DB:", err);
      return { ok: true, source: "env", version: env.xChatKeyVersion };
    }
  }

  // --- Step 3: Provisioning path with Distributed Advisory Lock ---
  let hasLock = false;
  try {
    try {
      const lockRes = await sql<{ pg_try_advisory_lock: boolean }[]>`SELECT pg_try_advisory_lock(${PROVISIONING_LOCK_ID});`;
      hasLock = Boolean(lockRes[0]?.pg_try_advisory_lock);
    } catch {
      // If DB doesn't support advisory locks or test mock, proceed with local lock
      hasLock = true;
    }

    if (!hasLock) {
      console.log("[x-chat-keys] Instance lain sedang melakukan provisioning kunci. Menunggu 3 detik...");
      await new Promise((res) => setTimeout(res, 3000));
      const retryKeys = await getActiveChatKeys();
      if (retryKeys.keysB64 && retryKeys.version && retryKeys.version !== "pending") {
        sessionPromise = null;
        return { ok: true, source: "db", version: retryKeys.version };
      }
      return { ok: false, error: "Menunggu provisioning kunci dari instance lain selesai." };
    }

    // Re-check DB under lock
    const currentKeys = await getActiveChatKeys();
    if (currentKeys.keysB64 && currentKeys.version && currentKeys.version !== "pending") {
      sessionPromise = null;
      return { ok: true, source: "db", version: currentKeys.version };
    }

    // Check X API for existing public keys
    console.log("[x-chat-keys] Tidak ada kunci di DB/env. Memeriksa X API...");
    const checkUrl = `https://api.x.com/2/users/${encodeURIComponent(botUserId)}/public_keys?public_key.fields=public_key_version,public_key_fingerprint,public_key`;
    const checkRes = await fetch(checkUrl, {
      headers: { Authorization: `Bearer ${botToken}`, "Content-Type": "application/json" },
    });
    await recordApiUsage({
      provider: "x",
      operation: "x.chat.keys.check",
      source: "Auto-register kunci chat",
      units: 1,
      httpStatus: checkRes.status,
      detail: `GET /2/users/${botUserId}/public_keys`,
    });

    if (checkRes.ok) {
      const checkJson = (await checkRes.json().catch(() => ({}))) as { data?: unknown[] };
      const existingKeys = Array.isArray(checkJson.data) ? checkJson.data : [];

      if (existingKeys.length > 0) {
        // FAIL-CLOSED: Kunci publik ada di X, tetapi private key blob tidak ada di DB/env.
        // Jangan generate baru agar tidak menimpa identitas bot yang sudah terdaftar.
        console.error(
          `[x-chat-keys] ❌ GAGAL: Bot memiliki ${existingKeys.length} kunci publik aktif di X, ` +
          `namun private key blob tidak ditemukan di DB atau environment variable.\n` +
          `Solusi:\n` +
          `1. Jalankan 'npx tsx scripts/export-x-chat-keys.ts' dengan X_BOT_JUICEBOX_PIN untuk mengekstrak kunci privat bot dari Juicebox.\n` +
          `2. Atau masukkan X_CHAT_KEYS_B64 dan X_CHAT_KEY_VERSION ke env Railway.`
        );
        return {
          ok: false,
          error: "Kunci publik sudah terdaftar di X namun private key blob tidak ada di server. Ekspor kunci via Juicebox PIN.",
        };
      }
    } else if (checkRes.status !== 404) {
      const errJson = await checkRes.json().catch(() => ({}));
      console.warn("[x-chat-keys] Respons tidak terduga saat memeriksa kunci publik di X:", checkRes.status, errJson);
    }

    // --- Fresh Registration: Urutan Aman (Private Key Dulu, Publish Kemudian) ---
    console.log("[x-chat-keys] Belum ada kunci di X. Melakukan inisialisasi keypair baru...");

    const { createChat } = await import("@xdevplatform/chat-xdk-server");
    const chat = await createChat();
    const registration = chat.generateKeypairs();
    const pk = registration.publicKey;

    // 1. Ekspor & amankan private key blob ke DB sebelum melakukan HTTP POST ke X
    const blob = Buffer.from(chat.exportKeys()).toString("base64");
    await setActiveChatKeys(blob, "pending");
    console.log("[x-chat-keys] Private key blob berhasil dienkripsi dan diamankan ke database (status: pending).");

    // 2. Publikasikan public key ke X API
    const registerRes = await fetch(
      `https://api.x.com/2/users/${encodeURIComponent(botUserId)}/public_keys`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${botToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          public_key: {
            identity_public_key_signature: pk.identityPublicKeySignature,
            public_key: pk.publicKey,
            public_key_fingerprint: pk.publicKeyFingerprint,
            registration_method: pk.registrationMethod,
            signing_public_key: pk.signingPublicKey,
            signing_public_key_signature: pk.signingPublicKeySignature,
          },
        }),
      },
    );
    await recordApiUsage({
      provider: "x",
      operation: "x.chat.keys.register",
      source: "Auto-register kunci chat",
      units: 1,
      httpStatus: registerRes.status,
      detail: `POST /2/users/${botUserId}/public_keys`,
    });

    const registerJson = (await registerRes.json().catch(() => ({}))) as {
      data?: { public_key_version?: string; version?: string };
      detail?: string;
      title?: string;
    };

    if (!registerRes.ok) {
      const errMsg = registerJson.detail || registerJson.title || `Registrasi kunci publik ditolak (${registerRes.status}).`;
      console.error("[x-chat-keys] ❌ Gagal mendaftarkan kunci ke X:", errMsg);
      return { ok: false, error: errMsg };
    }

    // 3. Tentukan version yang sah dari respons atau list X API
    let version = registerJson.data?.public_key_version || registerJson.data?.version || "";
    if (!version) {
      const listedRes = await fetch(
        `https://api.x.com/2/users/${encodeURIComponent(botUserId)}/public_keys?public_key.fields=public_key_version,public_key_fingerprint`,
        { headers: { Authorization: `Bearer ${botToken}` } },
      );
      const listedJson = (await listedRes.json().catch(() => ({}))) as {
        data?: Array<{ public_key_version?: string; public_key_fingerprint?: string }>;
      };
      const match = listedJson.data?.find(
        (row) => row.public_key_fingerprint === pk.publicKeyFingerprint,
      );
      version = match?.public_key_version || "1";
    }

    // 4. Update status ke version final yang sudah terpublikasi
    await setActiveChatKeys(blob, version);
    sessionPromise = null;

    console.log(`[x-chat-keys] 🎉 Kunci X Chat E2EE berhasil didaftarkan dan diaktifkan (version: ${version}).`);
    return { ok: true, source: "registered", version };
  } catch (err) {
    console.error("[x-chat-keys] ❌ Error saat auto-provisioning kunci:", err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (hasLock) {
      try {
        await sql`SELECT pg_advisory_unlock(${PROVISIONING_LOCK_ID});`;
      } catch {
        // non-fatal
      }
    }
  }
}
