import type {
  ConversationKeyChangeParams,
  EncryptMessageParams,
  PreparedConversationChange,
  SendPayload,
} from "@xdevplatform/chat-xdk-server";
import { env } from "../env.js";
import { getActiveBotToken, getActiveChatKeys } from "./bot-token.js";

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
    if (botKeys.length === 0 || recipientKeys.length === 0) {
      return { ok: false, error: "Kunci publik X Chat tidak ditemukan." };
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
    const payload = session.encryptMessage({
      conversationId,
      text,
      conversationKey: prepared.conversationKey,
      conversationKeyVersion: prepared.conversationKeyVersion,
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
