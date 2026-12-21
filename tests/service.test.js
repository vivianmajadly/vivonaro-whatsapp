// The central service end to end, with Meta, the apps and OpenAI replaced by fakes:
// app keys, a business connecting its own number (Embedded Signup), sending,
// the webhook, events to the app, and the automatic answers with their limits.
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

const APP_SECRET = "meta-app-secret";
const EVENTS = "https://swimivo.test/api/whatsapp-events";
const CONTEXT = "https://swimivo.test/api/whatsapp-context";
const NUMBER_ID = "1112223334";
const WABA_ID = "5556667778";
const CONTACT = "972503333333";

Object.assign(process.env, {
  PUBLIC_URL: "https://wa.vivonaro.test",
  META_APP_ID: "123456",
  META_APP_SECRET: APP_SECRET,
  META_CONFIG_ID: "998877",
  WEBHOOK_VERIFY_TOKEN: "verify-me",
  TOKEN_ENCRYPTION_KEY: "ab".repeat(32),
  AI_REPLIES_ENABLED: "true",
  OPENAI_API_KEY: "test-no-network",
});

const ClientApp = require("../src/models/ClientApp");
const Tenant = require("../src/models/Tenant");
const Message = require("../src/models/Message");
const ConnectSession = require("../src/models/ConnectSession");
const { sha256, randomToken, encrypt, hmac } = require("../src/secrets");
const inbound = require("../src/services/inbound");
const autoReply = require("../src/services/autoReply");

let db, server, base, swimivo, apiKey, otherKey;
const originalFetch = global.fetch;
const graphCalls = [];
const events = [];
let graphFail = {};
let contextReply = () => ({ known: true, name: "آدم", facts: { nextLesson: "Thursday 16:00", lessonsLeft: 6 } });
let aiCalls = [];
let aiAnswer = () => ({ reply: "الحصة الجاية يوم الخميس الساعة 16:00 🏊", handoff: false });
let eventsSecret;

async function makeApp(slug, eventsUrl = "", contextUrl = "") {
  const key = randomToken("vwa_", 32);
  const secret = randomToken("whsec_", 32);
  const app = new ClientApp({ slug, name: slug, keyHash: sha256(key), eventsUrl, contextUrl, eventsSecret: "x" });
  app.eventsSecret = encrypt(secret, `app:${app._id}`);
  await app.save();
  return { app, key, secret };
}

before(async () => {
  db = await MongoMemoryServer.create({ instance: { args: process.platform === "win32" ? [] : ["--nounixsocket"] } });
  await mongoose.connect(db.getUri());
  for (const model of [ClientApp, Tenant, Message, ConnectSession]) await model.init();
  const a = await makeApp("swimivo", EVENTS, CONTEXT);
  swimivo = a.app; apiKey = a.key; eventsSecret = a.secret;
  otherKey = (await makeApp("clinic")).key;

  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith("https://graph.facebook.com/")) {
      const u = new URL(href);
      const call = { method: options.method, path: u.pathname.replace(/^\/v[\d.]+\//, ""), query: Object.fromEntries(u.searchParams),
        auth: options.headers?.Authorization, body: options.body ? JSON.parse(options.body) : undefined };
      graphCalls.push(call);
      const fail = graphFail[call.path];
      if (fail) return new Response(JSON.stringify({ error: typeof fail === "object" ? { code: fail.code, error_subcode: fail.subcode } : { code: fail } }), { status: 400 });
      if (call.path.endsWith("/message_templates"))
        return new Response(JSON.stringify(call.method === "GET"
          ? { data: [{ name: "session_reminder", language: "ar", status: "APPROVED", category: "UTILITY" }] }
          : { id: "tpl-1", status: "PENDING" }));
      if (call.path === "oauth/access_token") return new Response(JSON.stringify({ access_token: "business-token-1" }));
      if (call.path === NUMBER_ID && call.method === "GET")
        return new Response(JSON.stringify({ display_phone_number: "+972 50-222-2222", verified_name: "Swimivo | كوتش رنا" }));
      if (call.path.endsWith("/messages"))
        return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${graphCalls.length}` }] }));
      return new Response(JSON.stringify({ success: true }));
    }
    if (href === EVENTS || href === CONTEXT) {
      const body = options.body;
      assert.equal(options.headers["X-Vivonaro-Signature"], hmac(eventsSecret, body), "app calls are signed");
      if (href === EVENTS) { events.push(JSON.parse(body)); return new Response("{}"); }
      return new Response(JSON.stringify(contextReply(JSON.parse(body))));
    }
    if (!href.startsWith(base)) throw new Error(`Unexpected network: ${href}`);
    return originalFetch(url, options);
  };
  autoReply.setResponder(async (input) => { aiCalls.push(input); return aiAnswer(input); });
  server = require("../src/app").createApp().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  global.fetch = originalFetch;
  autoReply.setResponder(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (db) await db.stop();
});
beforeEach(async () => {
  graphCalls.length = 0; events.length = 0; aiCalls = []; graphFail = {};
  contextReply = () => ({ known: true, name: "آدم", facts: { nextLesson: "Thursday 16:00", lessonsLeft: 6 } });
  aiAnswer = () => ({ reply: "الحصة الجاية يوم الخميس الساعة 16:00 🏊", handoff: false });
  await Promise.all([Tenant.deleteMany({}), Message.deleteMany({}), ConnectSession.deleteMany({})]);
});

async function api(method, path, body, key = apiKey) {
  const response = await originalFetch(base + path, {
    method, headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text.startsWith("{") ? JSON.parse(text) : text, headers: response.headers };
}
async function connected(extra = {}) {
  return Tenant.create({ appId: swimivo._id, externalId: "coach-1", name: "كوتش رنا", status: "connected",
    wabaId: WABA_ID, phoneNumberId: NUMBER_ID, numberMode: "coexistence", aiReplies: true,
    token: "pending", ...extra }).then(async (tenant) => {
    tenant.token = require("../src/services/tenants").sealToken(tenant._id, "business-token-1");
    await tenant.save();
    return tenant;
  });
}
async function webhook(payload, secret = APP_SECRET) {
  const raw = Buffer.from(JSON.stringify(payload));
  const response = await originalFetch(`${base}/webhook`, { method: "POST",
    headers: { "Content-Type": "application/json", "X-Hub-Signature-256": `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}` },
    body: raw });
  await inbound.idle();
  return response.status;
}
const change = (field, value, entryId = WABA_ID) => ({ object: "whatsapp_business_account",
  entry: [{ id: entryId, changes: [{ field, value: { messaging_product: "whatsapp",
    metadata: { display_phone_number: "972502222222", phone_number_id: NUMBER_ID }, ...value } }] }] });
let seq = 0;
const incoming = (text, from = CONTACT) => change("messages", {
  messages: [{ from, id: `wamid.in.${++seq}`, timestamp: "1", type: "text", text: { body: text } }] });

test("the API needs the app's key", async () => {
  assert.equal((await api("GET", "/v1/tenants/coach-1", undefined, null)).status, 401);
  assert.equal((await api("GET", "/v1/tenants/coach-1", undefined, "vwa_wrongwrongwrongwrongwrong")).status, 401);
});

test("an app creates a business and gets a one-time connect link", async () => {
  const created = await api("PUT", "/v1/tenants/coach-1", { name: "كوتش رنا", description: "دروس سباحة للأولاد", aiReplies: true });
  assert.equal(created.status, 201);
  assert.equal(created.data.tenant.status, "new");
  const link = await api("POST", "/v1/tenants/coach-1/connect-link");
  assert.equal(link.status, 200);
  assert.match(link.data.url, /^https:\/\/wa\.vivonaro\.test\/connect\/[A-Za-z0-9_-]{20,}$/);
  const page = await api("GET", new URL(link.data.url).pathname, undefined, null);
  assert.equal(page.status, 200);
  assert.match(page.data, /ربط واتساب لـ كوتش رنا/);
  assert.match(page.data, /data-config-id="998877"/);
  assert.match(page.headers.get("content-security-policy"), /script-src 'self' https:\/\/connect\.facebook\.net/);
  const gone = await api("GET", "/connect/abcdefghijklmnopqrstuvwxyz", undefined, null);
  assert.match(gone.data, /الرابط انتهى/);
});

test("a business connects its own number; the token is stored encrypted and the app is told", async () => {
  await api("PUT", "/v1/tenants/coach-1", { name: "كوتش رنا" });
  const link = await api("POST", "/v1/tenants/coach-1/connect-link");
  const path = `${new URL(link.data.url).pathname}/complete`;
  const done = await api("POST", path, { code: "code-from-facebook-login", wabaId: WABA_ID, phoneNumberId: NUMBER_ID, mode: "cloud" }, null);
  assert.equal(done.status, 200);
  assert.equal(done.data.verifiedName, "Swimivo | كوتش رنا");
  assert.deepEqual(graphCalls.map((c) => `${c.method} ${c.path}`),
    ["GET oauth/access_token", `GET ${NUMBER_ID}`, `POST ${WABA_ID}/subscribed_apps`, `POST ${NUMBER_ID}/register`]);
  assert.equal(graphCalls[0].query.client_secret, APP_SECRET);
  assert.equal(graphCalls[2].auth, "Bearer business-token-1");
  assert.match(graphCalls[3].body.pin, /^\d{6}$/);
  const tenant = await Tenant.findOne({ externalId: "coach-1" }).select("+token +pin");
  assert.equal(tenant.status, "connected");
  assert.equal(tenant.numberMode, "cloud");
  assert.ok(tenant.token && !tenant.token.includes("business-token-1"), "token is encrypted");
  assert.ok(tenant.pin && !/^\d{6}$/.test(tenant.pin), "pin is encrypted");
  assert.equal(events[0].type, "tenant.connected");
  assert.equal(events[0].tenant, "coach-1");
  const again = await api("POST", path, { code: "code-from-facebook-login", wabaId: WABA_ID, phoneNumberId: NUMBER_ID, mode: "cloud" }, null);
  assert.equal(again.status, 404);
});

test("a coexistence number is not re-registered, and a failed step leaves the link usable", async () => {
  await api("PUT", "/v1/tenants/coach-1", { name: "كوتش رنا" });
  const link = await api("POST", "/v1/tenants/coach-1/connect-link");
  const path = `${new URL(link.data.url).pathname}/complete`;
  graphFail = { [`${WABA_ID}/subscribed_apps`]: 100 };
  const failed = await api("POST", path, { code: "code-from-facebook-login", wabaId: WABA_ID, phoneNumberId: NUMBER_ID, mode: "coexistence" }, null);
  assert.equal(failed.status, 502);
  assert.equal((await Tenant.findOne({ externalId: "coach-1" })).status, "new");
  graphFail = {};
  graphCalls.length = 0;
  const ok = await api("POST", path, { code: "code-from-facebook-login", wabaId: WABA_ID, phoneNumberId: NUMBER_ID, mode: "coexistence" }, null);
  assert.equal(ok.status, 200);
  assert.ok(!graphCalls.some((c) => c.path.endsWith("/register")));
});

test("a number already used by another business is refused", async () => {
  await connected({ externalId: "coach-9" });
  await api("PUT", "/v1/tenants/coach-1", { name: "كوتش رنا" });
  const link = await api("POST", "/v1/tenants/coach-1/connect-link");
  const result = await api("POST", `${new URL(link.data.url).pathname}/complete`,
    { code: "code-from-facebook-login", wabaId: WABA_ID, phoneNumberId: NUMBER_ID, mode: "cloud" }, null);
  assert.equal(result.status, 409);
  assert.equal(result.data.code, "WA_NUMBER_IN_USE");
});

test("an app sends a reminder template from the business's number", async () => {
  await connected();
  const sent = await api("POST", "/v1/tenants/coach-1/messages",
    { to: "050-3333333", template: { name: "session_reminder", language: "ar", params: ["آدم", "17/12/2026", "16:00"] }, reference: "reminder-42" });
  assert.equal(sent.status, 202);
  const call = graphCalls.at(-1);
  assert.equal(call.path, `${NUMBER_ID}/messages`);
  assert.equal(call.auth, "Bearer business-token-1");
  assert.equal(call.body.to, CONTACT);
  assert.deepEqual(call.body.template.components[0].parameters.map((p) => p.text), ["آدم", "17/12/2026", "16:00"]);
  const stored = await Message.findOne({ wamid: sent.data.id });
  assert.equal(stored.reference, "reminder-42");
  assert.equal((await api("POST", "/v1/tenants/coach-1/messages", { to: "nope", text: "x" })).status, 400);
});

test("a business that is not connected cannot send, and apps cannot see each other's businesses", async () => {
  await api("PUT", "/v1/tenants/coach-1", { name: "كوتش رنا" });
  const result = await api("POST", "/v1/tenants/coach-1/messages", { to: CONTACT, text: "hi" });
  assert.equal(result.status, 409);
  assert.equal(result.data.code, "WA_NOT_CONNECTED");
  assert.equal((await api("GET", "/v1/tenants/coach-1", undefined, otherKey)).status, 404);
});

test("the webhook needs Meta's verify token and signature", async () => {
  const ok = await originalFetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=7`);
  assert.equal(await ok.text(), "7");
  assert.equal((await originalFetch(`${base}/webhook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=7`)).status, 403);
  await connected();
  assert.equal(await webhook(incoming("مرحبا"), "wrong-secret"), 401);
  assert.equal(await Message.countDocuments(), 0);
});

test("a message from a known contact goes to the app and gets a short answer", async () => {
  await connected();
  assert.equal(await webhook(incoming("إيمتى الحصة الجاية؟")), 200);
  assert.equal(events[0].type, "message.received");
  assert.equal(events[0].contact, CONTACT);
  assert.equal(events[0].text, "إيمتى الحصة الجاية؟");
  assert.equal(aiCalls[0].BUSINESS.name, "كوتش رنا");
  assert.deepEqual(aiCalls[0].FACTS, { nextLesson: "Thursday 16:00", lessonsLeft: 6 });
  const reply = graphCalls.at(-1);
  assert.equal(reply.body.type, "text");
  assert.equal(reply.body.text.body, "الحصة الجاية يوم الخميس الساعة 16:00 🏊");
});

test("unknown contacts get no automatic answer; repeated webhooks are handled once", async () => {
  await connected();
  contextReply = () => ({ known: false });
  const message = incoming("مين معي؟");
  await webhook(message);
  await webhook(message);
  assert.equal(await Message.countDocuments({ source: "contact" }), 1);
  assert.equal(events.filter((e) => e.type === "message.received").length, 1);
  assert.equal(graphCalls.length, 0);
});

test("hand-off is sent once; at most four automatic messages per chat per hour", async () => {
  await connected();
  aiAnswer = () => ({ reply: "", handoff: true });
  await webhook(incoming("بدي أأجل"));
  await webhook(incoming("وكم السعر؟"));
  assert.equal(graphCalls.length, 1);
  assert.match(graphCalls[0].body.text.body, /وصلت رسالتك لـ كوتش رنا/);
  aiAnswer = () => ({ reply: "أهلين 👋", handoff: false });
  for (let i = 0; i < 6; i++) await webhook(incoming(`سؤال ${i}`));
  assert.equal(graphCalls.length, autoReply.MAX_AUTO_PER_HOUR);
});

test("after the owner writes from the phone, the assistant stays quiet in that chat", async () => {
  await connected();
  await webhook(change("smb_message_echoes", { message_echoes: [{ from: "972502222222", to: CONTACT, id: "wamid.echo.1", type: "text", text: { body: "أهلين" } }] }));
  assert.equal(events[0].type, "message.owner_reply");
  await webhook(incoming("تمام"));
  assert.equal(aiCalls.length, 0);
  assert.equal(graphCalls.length, 0);
});

test("receipts reach the app with its reference and never go backwards", async () => {
  await connected();
  const sent = await api("POST", "/v1/tenants/coach-1/messages", { to: CONTACT, text: "hi", reference: "r-1" });
  events.length = 0;
  const receipt = (status, errors) => change("messages", { statuses: [{ id: sent.data.id, status, recipient_id: CONTACT, ...(errors ? { errors } : {}) }] });
  await webhook(receipt("read"));
  await webhook(receipt("delivered"));
  assert.equal((await Message.findOne({ wamid: sent.data.id })).status, "read");
  await webhook(receipt("failed", [{ code: 131026 }]));
  const failed = await Message.findOne({ wamid: sent.data.id });
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "WA_UNDELIVERABLE");
  assert.deepEqual(events.map((e) => [e.status, e.reference]), [["read", "r-1"], ["failed", "r-1"]], "a late \"delivered\" after \"read\" is not passed on");
});

test("when a business removes our access, it is disconnected and the app is told", async () => {
  await connected();
  await webhook(change("account_update", { event: "PARTNER_REMOVED" }));
  const tenant = await Tenant.findOne({ externalId: "coach-1" }).select("+token");
  assert.equal(tenant.status, "disconnected");
  assert.equal(tenant.token, "");
  assert.equal(events[0].type, "tenant.disconnected");
});

test("every answer carries the protective headers", async () => {
  const { headers } = await originalFetch(`${base}/health`);
  assert.match(headers.get("strict-transport-security") || "", /max-age=\d{8}/);
  assert.equal(headers.get("x-content-type-options"), "nosniff");
});

const REMINDER = { name: "session_reminder", language: "ar", category: "UTILITY",
  body: "مرحبا {{1}}، تذكير بموعد تدريب السباحة بتاريخ {{2}} الساعة {{3}}.", example: ["آدم", "17/12/2026", "16:00"] };
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

test("an app's templates are created in every connected account, and again on connect", async () => {
  await connected();
  assert.equal((await api("PUT", "/v1/templates", { templates: [{ ...REMINDER, name: "Bad Name" }] })).status, 400);
  const saved = await api("PUT", "/v1/templates", { templates: [REMINDER] });
  assert.deepEqual(saved.data, { success: true, templates: 1, tenants: 1 });
  await settle();
  const created = graphCalls.find((c) => c.path === `${WABA_ID}/message_templates` && c.method === "POST");
  assert.equal(created.auth, "Bearer business-token-1");
  assert.equal(created.body.name, "session_reminder");
  assert.equal(created.body.category, "UTILITY");
  assert.deepEqual(created.body.components[0].example.body_text, [["آدم", "17/12/2026", "16:00"]]);

  // A business connecting later gets them as part of connecting.
  await Tenant.deleteMany({});
  graphCalls.length = 0;
  await api("PUT", "/v1/tenants/coach-2", { name: "كوتش سامي" });
  const link = await api("POST", "/v1/tenants/coach-2/connect-link");
  await api("POST", `${new URL(link.data.url).pathname}/complete`, { code: "code-from-facebook-login", wabaId: WABA_ID, phoneNumberId: NUMBER_ID, mode: "coexistence" }, null);
  await settle();
  assert.ok(graphCalls.some((c) => c.path === `${WABA_ID}/message_templates` && c.method === "POST"));
  await api("PUT", "/v1/templates", { templates: [] });
});

test("a template that already exists is not an error; review status can be read", async () => {
  const tenant = await connected();
  await ClientApp.updateOne({ _id: swimivo._id }, { $set: { templates: [REMINDER] } });
  graphFail = { [`${WABA_ID}/message_templates`]: { code: 100, subcode: 2388024 } };
  const { ensureTemplates } = require("../src/services/templates");
  assert.deepEqual(await ensureTemplates(tenant._id), [{ name: "session_reminder", language: "ar", status: "EXISTS" }]);
  graphFail = {};
  const status = await api("GET", "/v1/tenants/coach-1/templates");
  assert.deepEqual(status.data.templates, [{ name: "session_reminder", language: "ar", status: "APPROVED", category: "UTILITY" }]);
  await ClientApp.updateOne({ _id: swimivo._id }, { $set: { templates: [] } });
});

test("Meta's review result reaches the app", async () => {
  await connected();
  await webhook({ object: "whatsapp_business_account", entry: [{ id: WABA_ID, changes: [{ field: "message_template_status_update",
    value: { event: "APPROVED", message_template_name: "session_reminder", message_template_language: "ar" } }] }] });
  assert.deepEqual(events.map((e) => [e.type, e.name, e.status]), [["template.status", "session_reminder", "APPROVED"]]);
});

test("alerts go to the owner's phone from the company number, on one line", async () => {
  const company = await ClientApp.create({ slug: "vivonaro", name: "VivonaroTech", keyHash: sha256(randomToken("vwa_", 32)), eventsSecret: "x" });
  try {
    await Tenant.create({ appId: company._id, externalId: "company", name: "VivonaroTech", status: "connected",
      wabaId: "999", phoneNumberId: "424242", token: "pending" }).then(async (t) => {
      t.token = require("../src/services/tenants").sealToken(t._id, "company-token"); await t.save(); });
    delete process.env.ALERT_PHONE;
    assert.equal((await api("POST", "/v1/alerts", { text: "x" })).status, 409);
    process.env.ALERT_PHONE = "0509999999";
    const sent = await api("POST", "/v1/alerts", { text: "قاعدة البيانات\nانقطعت    هلأ" });
    assert.equal(sent.status, 202);
    const call = graphCalls.at(-1);
    assert.equal(call.path, "424242/messages");
    assert.equal(call.auth, "Bearer company-token");
    assert.equal(call.body.to, "972509999999");
    assert.equal(call.body.template.name, "system_alert");
    assert.equal(call.body.template.components[0].parameters[0].text, "قاعدة البيانات · انقطعت هلأ");
    assert.equal((await api("POST", "/v1/alerts", {})).status, 400);
  } finally {
    delete process.env.ALERT_PHONE;
    await ClientApp.deleteOne({ _id: company._id });
  }
});
