import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";
import { ADMIN_USER } from "../workers/tangram-experiment/src/admin/auth.ts";
import { ADMIN_HEADERS, handleAdmin } from "../workers/tangram-experiment/src/admin/routes.ts";
import type { AdminDeps } from "../workers/tangram-experiment/src/admin/routes.ts";
import type { AdminSessionRecord } from "../workers/tangram-experiment/src/admin/session.ts";
import { adminToken, harness, origin } from "./support/admin-worker-harness.ts";
import { summarizeLatency } from "../workers/tangram-experiment/src/admin/latency.ts";

const TTL = 30 * 86_400_000;
const CLEAR = "tangram_admin_session=; Max-Age=0; Path=/admin; Secure; HttpOnly; SameSite=Lax";
const nextPage = "/admin/receptions";
const RECEPTION = "11111111-1111-4111-8111-111111111111";
const PROTOCOL = "22222222-2222-4222-8222-222222222222";
const PROTOCOL_HASH = "e".repeat(64);
const html = { Accept: "text/html" };
const sameSite = { Origin: origin, "Sec-Fetch-Site": "same-origin" };
const auth = { Authorization: "Basic " + btoa(ADMIN_USER + ":" + adminToken) };
const bearer = { Authorization: "Bearer " + adminToken };
const request = (path: string, headers: Record<string, string> = {}) => new Request(origin + path, { headers });
const post = (path: string, body: URLSearchParams = new URLSearchParams(), headers: Record<string, string> = {}) =>
  new Request(origin + path, { method: "POST", headers: { ...sameSite, ...headers }, body });
const login = (patch: Record<string, string> = {}, headers?: Record<string, string>) =>
  post("/admin/login", new URLSearchParams({ user: ADMIN_USER, token: adminToken, ...patch }), headers);
const cookieOf = (response: Response) => response.headers.get("Set-Cookie")?.split(";")[0] ?? "";
const cookieId = (cookie: string) => cookie.split(".")[1];

function fixture() {
  const records = new Map<string, AdminSessionRecord>();
  const attempts: string[] = [], lookups: string[] = [];
  let time = Date.now(), success = true, approved = 0;
  const deps: AdminDeps = {
    token: adminToken, limiter: { async limit({ key }) { attempts.push(key); return { success }; } },
    sessions: {
      async create(record) { if (records.has(record.sessionId)) return false; records.set(record.sessionId, { ...record }); return true; },
      async get(id) { lookups.push(id); return records.get(id) ?? null; },
      async delete(id) { return records.delete(id); },
      now: () => time,
    },
    async listPage() { return { items: [], next: null }; }, async getSummary() { return null; },
    async getRecord() { return null; }, async deleteRecord() {}, async audit() { return []; }, summarizeLatency,
    receptions: {
      async protocol() { return { configured: true, mode: "on", protocolId: PROTOCOL, revision: 1, sha256: PROTOCOL_HASH,
        allowedOrders: [["repair-first"]], rotationMode: "relative_pm90", betweenTrials: "none" }; },
      async listPage() { return { items: [], next: null }; },
      async get(id) { return id === RECEPTION ? { receptionId: id, number: "synthetic-001", createdAt: new Date(time).toISOString(),
        status: "pending", revision: 1, plan: null, trials: [] } : null; },
      async approve() { approved++; return { ok: true }; }, async cancel() { return { ok: true }; },
      async version() { return { version: "a".repeat(64), newPending: null }; },
    },
  };
  return {
    deps, records, attempts, lookups, get approved() { return approved; }, get time() { return time; },
    advance: (ms: number) => { time += ms; }, block: () => { success = false; },
    handle: (req: Request) => handleAdmin(req, deps),
  };
}

async function openSession(f: ReturnType<typeof fixture>) {
  const response = await f.handle(login());
  assert.equal(response.status, 303);
  const cookie = cookieOf(response);
  assert.match(cookie, /^tangram_admin_session=v1\.[0-9a-f]{64}\.[0-9]+\.[0-9a-f]{64}$/);
  return cookie;
}

test("login and logout fail closed, login CSS is public and uses the admin security headers", async () => {
  for (const patch of [{ token: undefined }, { token: "a".repeat(31) }, { limiter: undefined }]) {
    for (const req of [request("/admin/login"), login(), request("/admin/login.css"), post("/admin/logout"), request("/admin", html)]) {
      const response = await handleAdmin(req, { ...fixture().deps, ...patch });
      assert.equal(response.status, 404);
      assert.equal(response.headers.get("Set-Cookie"), null);
    }
  }
  const f = fixture();
  for (const path of ["/admin/login", "/admin/login.css"]) {
    const response = await f.handle(request(path));
    assert.equal(response.status, 200);
    for (const [name, value] of Object.entries(ADMIN_HEADERS)) assert.equal(response.headers.get(name), value);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  }
  const page = await (await f.handle(request("/admin/login"))).text();
  assert.match(page, /name="token" type="password" autocomplete="current-password"/);
  assert.match(page, /href="\/admin\/login.css"/);
  assert.equal((await f.handle(request("/admin/style.css"))).status, 401);
  assert.equal((await f.handle(request("/admin/style.css", html))).status, 401);
  assert.equal(f.attempts.length, 0);
});

test("login limits every form attempt and rejects CSRF and invalid or overflowing forms without echo", async () => {
  const f = fixture();
  assert.equal((await f.handle(login({}, { Origin: "https://other.invalid" }))).status, 403);
  assert.equal(f.attempts.length, 1);
  const failedForms = [
    login({ user: "<wrong-user>", token: "private-incorrect-token", next: "/admin/receptions?secret=private-next" }),
    login({ token: "a".repeat(4200) }), login({ extra: "not-allowed" }),
    post("/admin/login", new URLSearchParams([["user", ADMIN_USER], ["token", adminToken], ["token", adminToken]])),
    login({}, { "Content-Type": "application/json" }),
  ];
  for (const req of failedForms) {
    const response = await f.handle(req);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("Set-Cookie"), null);
    assert.equal(response.headers.get("Content-Security-Policy"), ADMIN_HEADERS["Content-Security-Policy"]);
    const body = await response.text();
    for (const text of [adminToken, "wrong-user", "private-incorrect-token", "private-next"]) assert.ok(!body.includes(text));
  }
  assert.equal(f.records.size, 0);
  assert.equal(f.attempts.length, 6);
  f.block();
  const response = await f.handle(login());
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "60");
});

test("login navigation accepts a same-origin admin target and rejects external, escaped and looping next", async () => {
  const f = fixture();
  for (const next of ["//evil.test", "https://evil.test", "/api/state", "/admin/logout", "/admin/login?next=/admin",
    "/admin/%6Cogin", "/admin/../api/state", "/admin/%2e%2e%2fapi/state", "/admin/\\evil.test",
    "/admin/%5Cevil.test", "/admin//evil.test", "/admin/%0Aurl"]) {
    const response = await f.handle(login({ next }));
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("Location"), nextPage, next);
  }
  for (const next of ["/admin", "/admin/receptions?after=0001"]) {
    const response = await f.handle(login({ next }));
    assert.equal(response.headers.get("Location"), next);
    const existing = await f.handle(request("/admin/login?" + new URLSearchParams({ next }), { Cookie: cookieOf(response) }));
    assert.equal(existing.status, 303);
    assert.equal(existing.headers.get("Location"), next);
  }
  const redirect = await f.handle(request("/admin/receptions?after=abc", html));
  assert.equal(redirect.status, 303);
  assert.equal(new URL(redirect.headers.get("Location")!, origin).searchParams.get("next"), "/admin/receptions?after=abc");
  const withQueryToken = await f.handle(request("/admin/receptions?" + new URLSearchParams({ after: "abc", ADMIN_TOKEN: adminToken }), html));
  assert.equal(new URL(withQueryToken.headers.get("Location")!, origin).searchParams.get("next"), "/admin/receptions?after=abc");
  assert.equal(f.attempts.length, f.records.size);
});

test("30-day login cookie authenticates reads, polling and same-origin reception approval", async () => {
  const f = fixture();
  const r = await f.handle(login());
  const cookie = cookieOf(r), [, id, expires, signature] = cookie.split(".");
  assert.equal(r.headers.get("Set-Cookie"), `${cookie}; Max-Age=2592000; Path=/admin; Secure; HttpOnly; SameSite=Lax`);
  assert.equal(Number(expires), f.time + TTL);
  assert.equal(signature, createHmac("sha256", adminToken).update(`admin-session-v1:${id}:${expires}`).digest("hex"));
  assert.deepEqual(f.records.get(id), { sessionId: id, createdAt: f.time, expiresAt: f.time + TTL,
    tokenDigest: createHash("sha256").update("admin-session-token-v1:" + adminToken).digest("hex") });
  const page = await f.handle(request(nextPage, { ...html, Cookie: cookie }));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /method="post" action="\/admin\/logout"/);
  assert.equal((await f.handle(request("/admin/receptions/version", { Cookie: cookie }))).status, 200);
  const approve = () => new URLSearchParams({ order: "0", confirm: "synthetic-001", expectedRevision: "1",
    protocolId: PROTOCOL, protocolRevision: "1", protocolSha256: PROTOCOL_HASH });
  const action = `/admin/reception/${RECEPTION}/approve`;
  assert.equal((await f.handle(post(action, approve(), { Cookie: cookie, Origin: "https://other.invalid" }))).status, 403);
  assert.equal((await f.handle(post(action, approve(), { Cookie: cookie, Accept: "application/json" }))).status, 200);
  assert.equal(f.approved, 1);
  assert.equal(f.attempts.length, 1);
});

test("logout is authenticated, POST-only and same-origin, and revokes one device immediately", async () => {
  const f = fixture(), a = await openSession(f), b = await openSession(f);
  assert.notEqual(cookieId(a), cookieId(b));
  const call = (cookie: string, headers: Record<string, string> = {}) => f.handle(post("/admin/logout", undefined, { Cookie: cookie, ...headers }));
  assert.equal((await f.handle(request("/admin/logout", { Cookie: a }))).status, 404);
  assert.equal((await f.handle(post("/admin/logout"))).status, 401);
  assert.equal((await call(a, { Origin: "https://other.invalid" })).status, 403);
  assert.equal(f.records.size, 2);
  const loggedOut = await call(a, { Accept: "application/json" });
  assert.equal(loggedOut.status, 200);
  assert.deepEqual(await loggedOut.json(), { ok: true });
  assert.equal(loggedOut.headers.get("Set-Cookie"), CLEAR);
  assert.equal(f.records.has(cookieId(a)), false);
  assert.equal(f.records.has(cookieId(b)), true);
  const replay = await f.handle(request("/admin", { Cookie: a }));
  assert.equal(replay.status, 401);
  assert.equal(replay.headers.get("Set-Cookie"), CLEAR);
  assert.match(replay.headers.get("WWW-Authenticate") ?? "", /tangram-admin/);
  assert.equal(f.attempts.length, 3);
  assert.equal((await f.handle(request("/admin", { Cookie: b }))).status, 200);
  const form = await call(b, html);
  assert.equal(form.status, 303);
  assert.equal(form.headers.get("Location"), "/admin/login?logged_out=1");
  assert.equal(form.headers.get("Set-Cookie"), CLEAR);
});

test("rotated token, expiry, wrong digest, unregistered signed cookie and malformed cookies are rejected", async () => {
  const f = fixture(), a = await openSession(f), b = await openSession(f);
  const [, id, expiry] = a.split(".");
  const unknown = "d".repeat(64);
  const mac = createHmac("sha256", adminToken).update(`admin-session-v1:${unknown}:${expiry}`).digest("hex");
  const fail = async (cookie: string, expectLookup = false) => {
    const previous = f.lookups.length;
    const attempts = f.attempts.length;
    const r = await f.handle(request("/admin", { Cookie: cookie }));
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("Set-Cookie"), CLEAR);
    assert.equal(f.attempts.length, attempts + 1);
    assert.equal(f.lookups.length, previous + Number(expectLookup));
  };
  await fail(a.slice(0, -1) + (a.endsWith("f") ? "a" : "f"));
  await fail(a.replace(id, unknown));
  await fail(`tangram_admin_session=v1.${unknown}.${expiry}.${mac}`, true);
  await fail(a + "; " + b);
  await fail("tangram_admin_session=");
  const record = f.records.get(id)!;
  f.records.set(id, { ...record, tokenDigest: "a".repeat(64) });
  await fail(a, true);
  f.records.set(id, record);
  f.deps.token = "different-synthetic-admin-token-0123456789";
  await fail(a);
  await fail(b);
  f.deps.token = adminToken;
  f.advance(TTL);
  await fail(a);
  const htmlReplay = await f.handle(request("/admin", { ...html, Cookie: a }));
  assert.equal(htmlReplay.status, 303);
  assert.equal(htmlReplay.headers.get("Set-Cookie"), CLEAR);
  f.block();
  const throttled = await f.handle(request("/admin", { Cookie: a }));
  assert.equal(throttled.status, 429);
  assert.equal(throttled.headers.get("Retry-After"), "60");
  assert.equal(throttled.headers.get("Set-Cookie"), CLEAR);
});

test("explicit Authorization always takes priority, with Basic cookie bootstrap limited to HTML GET", async () => {
  const f = fixture(), a = await openSession(f);
  for (const Authorization of ["Bearer wrong", "Basic malformed", "", "unsupported xyz"]) {
    const denied = await f.handle(request("/admin", { ...html, Authorization, Cookie: a }));
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get("Set-Cookie"), null);
  }
  assert.equal(f.attempts.length, 2); // The login POST and the parseable Bearer attempt.
  for (const headers of [bearer, { ...bearer, ...html, Cookie: "tangram_admin_session=invalid" },
    auth, { ...auth, Accept: "text/html, application/json" }, { ...auth, ...html, Cookie: a }]) {
    const r = await f.handle(request("/admin", headers));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("Set-Cookie"), null);
  }
  const basic = await f.handle(request("/admin", { ...auth, ...html }));
  assert.equal(basic.status, 200);
  assert.notEqual(cookieId(cookieOf(basic)), cookieId(a));
  assert.equal((await f.handle(request("/admin", { Cookie: cookieOf(basic) }))).status, 200);
});

test("Worker routing keeps participant cookies independent and stores only the allowlisted session record", async () => {
  const h = harness(), f = fixture();
  f.deps.sessions = {
    create: record => h.index.createAdminSession(record),
    get: id => h.index.getAdminSession(id),
    delete: id => h.index.deleteAdminSession(id),
  };
  const cookie = await openSession(f);
  const participant = await h.browser();
  assert.match(participant, /^tangram_session=/);
  assert.equal((await h.get("/admin", participant)).status, 401);
  assert.equal((await h.get("/admin/receptions", cookie)).status, 200);
  const settings = await h.get("/admin/reception-settings", cookie);
  assert.equal(settings.status, 200);
  const htmlBody = await settings.text();
  assert.ok(!htmlBody.includes(adminToken));
  assert.ok(!htmlBody.includes(cookie.split(".").at(-1)!));
  const without = await h.get("/api/state", "");
  const withAdmin = await h.get("/api/state", cookie);
  assert.equal(withAdmin.status, without.status);
  assert.equal(await withAdmin.text(), await without.text());
  const stored = h.index.ctx.storage.snapshot();
  assert.deepEqual(Object.keys(stored["admin-session:" + cookieId(cookie)]).sort(), ["createdAt", "expiresAt", "sessionId", "tokenDigest"]);
  assert.ok(!JSON.stringify(stored).includes(adminToken));
  assert.ok(!JSON.stringify(stored).includes(cookie.split(".").at(-1)!));
});

test("creating an AdminIndex session sweeps at most 32 expired sessions and protects active sessions", async () => {
  const h = harness(), storage = h.index.ctx.storage;
  const expiresAt = Date.now() - 10_000;
  const format = (id: number) => id.toString(16).padStart(64, "0");
  const updates: Record<string, unknown> = {};
  for (let i = 0; i < 33; i++) {
    const sessionId = format(i);
    updates["admin-session:" + sessionId] = { sessionId, createdAt: expiresAt - TTL, expiresAt, tokenDigest: "a".repeat(64) };
    updates[`admin-session-expiry:${String(expiresAt).padStart(16, "0")}:${sessionId}`] = true;
  }
  await storage.put(updates);
  const now = Date.now(), id = format(40), next = format(41);
  const input = { sessionId: id, createdAt: now, expiresAt: now + TTL, tokenDigest: "b".repeat(64) };
  assert.equal(await h.index.getAdminSession(format(32)), null);
  assert.equal(await h.index.createAdminSession(input), true);
  assert.deepEqual(Object.keys(storage.snapshot()).filter(key => key.startsWith("admin-session:")), ["admin-session:" + format(32), "admin-session:" + id]);
  assert.equal(await h.index.createAdminSession(input), false);
  assert.equal(await h.index.createAdminSession({ ...input, sessionId: next }), true);
  assert.ok(await h.index.getAdminSession(id));
  assert.equal(await h.index.deleteAdminSession(id), true);
  assert.equal(await h.index.getAdminSession(id), null);
  assert.ok(await h.index.getAdminSession(next));
});
