// The signed cookie is transport only. Its server-side record is required for every use.
import { tokensMatch } from "./auth.ts";

export const ADMIN_SESSION_AGE = 30 * 86400;
const TTL_MS = ADMIN_SESSION_AGE * 1000;
const COOKIE_NAME = "tangram_admin_session";
const ATTRIBUTES = "Path=/admin; Secure; HttpOnly; SameSite=Lax";
export const CLEAR_ADMIN_SESSION = `${COOKIE_NAME}=; Max-Age=0; ${ATTRIBUTES}`;
export const ADMIN_SESSION_ID = /^[0-9a-f]{64}$/u;
const COOKIE_VALUE = /^v1\.([a-f0-9]{64})\.([0-9]{1,16})\.([a-f0-9]{64})$/u;
const encoder = new TextEncoder();

export type AdminSessionRecord = {
  sessionId: string;
  createdAt: number;
  expiresAt: number;
  tokenDigest: string;
};
export type AdminSessionPort = {
  create(record: AdminSessionRecord): Promise<boolean>;
  get(sessionId: string): Promise<AdminSessionRecord | null>;
  delete(sessionId: string): Promise<boolean>;
  now?(): number;
};

export function validAdminSessionRecord(record: AdminSessionRecord): boolean {
  return !!record && typeof record.sessionId === "string" && ADMIN_SESSION_ID.test(record.sessionId) &&
    typeof record.tokenDigest === "string" && ADMIN_SESSION_ID.test(record.tokenDigest) &&
    Number.isSafeInteger(record.createdAt) && record.createdAt >= 0 &&
    Number.isSafeInteger(record.expiresAt) && record.expiresAt - record.createdAt === TTL_MS;
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function tokenDigest(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode("admin-session-token-v1:" + token));
  return hex(new Uint8Array(digest));
}

const keyFor = (token: string, usage: KeyUsage) =>
  crypto.subtle.importKey("raw", encoder.encode(token), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
const signedMessage = (sessionId: string, expiresAt: string | number) =>
  encoder.encode(`admin-session-v1:${sessionId}:${expiresAt}`);

/** Null means absent, while an empty, bare or repeated cookie name is a malformed attempt. */
export function readAdminCookie(header: string | null): string | null {
  let result: string | null = null;
  for (const entry of header?.split(";") ?? []) {
    const [name, ...value] = entry.trim().split("=");
    if (name.trim() !== COOKIE_NAME) continue;
    if (result !== null) return "";
    result = value.join("=");
  }
  return result;
}

export async function issueAdminSession(port: AdminSessionPort, token: string): Promise<string | null> {
  const createdAt = port.now?.() ?? Date.now();
  const expiresAt = createdAt + TTL_MS;
  const sessionId = hex(crypto.getRandomValues(new Uint8Array(32)));
  const [key, digest] = await Promise.all([keyFor(token, "sign"), tokenDigest(token)]);
  const record = { sessionId, createdAt, expiresAt, tokenDigest: digest };
  const signature = hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, signedMessage(sessionId, expiresAt))));
  if (!await port.create(record)) return null;
  return `${COOKIE_NAME}=v1.${sessionId}.${expiresAt}.${signature}; Max-Age=${ADMIN_SESSION_AGE}; ${ATTRIBUTES}`;
}

export async function verifyAdminSession(cookie: string | null, port: AdminSessionPort | undefined, token: string): Promise<string | null> {
  const match = cookie === null ? null : COOKIE_VALUE.exec(cookie);
  if (!match || !port) return null;
  const [, sessionId, expiry, signature] = match;
  const now = port.now?.() ?? Date.now(), expiresAt = Number(expiry);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + TTL_MS + 60_000) return null;
  const mac = Uint8Array.from(signature.match(/../gu)!, byte => Number.parseInt(byte, 16));
  // Web Crypto verifies HMACs in constant time. Invalid signatures never trigger a storage lookup.
  const key = await keyFor(token, "verify");
  if (!await crypto.subtle.verify("HMAC", key, mac, signedMessage(sessionId, expiry))) return null;
  const record = await port.get(sessionId);
  if (!record || !validAdminSessionRecord(record) || record.sessionId !== sessionId || record.expiresAt !== expiresAt ||
      expiresAt <= (port.now?.() ?? Date.now())) return null;
  return await tokensMatch(record.tokenDigest, await tokenDigest(token)) ? sessionId : null;
}
