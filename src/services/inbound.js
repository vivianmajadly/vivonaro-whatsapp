// Everything Meta sends to the webhook: messages, receipts, the owner's own
// replies from the phone (coexistence), and a business removing our access.
const Tenant = require("../models/Tenant");
const Message = require("../models/Message");
const { errorCode } = require("../graph");
const { sendEvent } = require("./appCalls");
const { maybeAutoReply } = require("./autoReply");
const { captureEvent } = require("../sentry");

const pending = new Set();
// The webhook answers Meta at once; the work continues here.
function enqueue(body) {
  const job = handleWebhook(body)
    .catch((error) => {
      console.warn("VIVONARO WhatsApp webhook processing failed", error?.code || error?.message);
      captureEvent({ error, code: "WEBHOOK_PROCESSING_FAILED" });
    })
    .finally(() => pending.delete(job));
  pending.add(job);
  return job;
}
async function idle() {
  while (pending.size) await Promise.allSettled([...pending]);
}

async function handleWebhook(body) {
  if (body?.object !== "whatsapp_business_account") return;
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      if (change.field === "account_update") {
        await handleAccountUpdate(String(entry.id || ""), value);
        continue;
      }
      if (change.field === "message_template_status_update") {
        await handleTemplateStatus(String(entry.id || ""), value);
        continue;
      }
      const phoneNumberId = String(value.metadata?.phone_number_id || "");
      if (!phoneNumberId) continue;
      const tenant = await Tenant.findOne({ phoneNumberId });
      if (!tenant) continue;
      if (change.field === "messages") {
        for (const status of value.statuses || []) await handleStatus(tenant, status);
        for (const message of value.messages || []) await handleMessage(tenant, message);
      } else if (change.field === "smb_message_echoes") {
        for (const echo of value.message_echoes || []) await handleEcho(tenant, echo);
      }
    }
  }
}

function messageText(message) {
  if (message.type === "text") return message.text?.body || "";
  if (message.type === "button") return message.button?.text || "";
  if (message.type === "interactive")
    return message.interactive?.button_reply?.title || message.interactive?.list_reply?.title || "";
  return "";
}
// Meta may deliver a webhook more than once: each message is handled once.
async function storeOnce(doc) {
  try {
    return await Message.create(doc);
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
}

const RANK = { submitted: 0, sent: 1, delivered: 2, read: 3 };
async function handleStatus(tenant, status) {
  if (!status?.id || !status.status) return;
  const message = await Message.findOne({ tenantId: tenant._id, wamid: status.id });
  const failed = status.status === "failed";
  const providerCode = status.errors?.[0]?.code;
  const code = failed ? (errorCode(providerCode) === "WA_PROVIDER_ERROR" && providerCode ? `WA_${providerCode}` : errorCode(providerCode)) : "";
  if (message) {
    // Receipts can arrive out of order: never go back from "read" to "delivered".
    if (message.status === "failed") return;
    if (!failed && (RANK[status.status] ?? -1) <= (RANK[message.status] ?? -1)) return;
    message.status = status.status;
    if (failed) message.error = code;
    await message.save();
  }
  await sendEvent(tenant.appId, { type: "message.status", tenant: tenant.externalId, id: status.id,
    reference: message?.reference || "", status: status.status, error: code || undefined });
}

async function handleMessage(tenant, message) {
  if (!message?.id || !message.from) return;
  const waId = String(message.from);
  const text = messageText(message);
  const stored = await storeOnce({ tenantId: tenant._id, waId, direction: "in", source: "contact",
    wamid: message.id, type: message.type || "unknown", text: text.slice(0, 4096), status: "received" });
  if (!stored) return;
  await sendEvent(tenant.appId, { type: "message.received", tenant: tenant.externalId, id: message.id,
    contact: waId, messageType: message.type || "unknown", text });
  await maybeAutoReply(tenant, waId, text);
}

async function handleEcho(tenant, echo) {
  if (!echo?.id || !echo.to) return;
  const text = messageText(echo);
  const stored = await storeOnce({ tenantId: tenant._id, waId: String(echo.to), direction: "out", source: "owner_app",
    wamid: echo.id, type: echo.type || "text", text: text.slice(0, 4096), status: "sent" });
  if (stored) await sendEvent(tenant.appId, { type: "message.owner_reply", tenant: tenant.externalId, id: echo.id,
    contact: String(echo.to), text });
}

// The business removed VivonaroTech's access in its Meta settings.
async function handleAccountUpdate(wabaId, value) {
  if (!wabaId || value?.event !== "PARTNER_REMOVED") return;
  const tenants = await Tenant.find({ wabaId, status: "connected" });
  for (const tenant of tenants) {
    await Tenant.updateOne({ _id: tenant._id }, { $set: { status: "disconnected", token: "", lastStatus: "WA_ACCESS_REMOVED", lastStatusAt: new Date() } });
    await sendEvent(tenant.appId, { type: "tenant.disconnected", tenant: tenant.externalId, reason: "access_removed" });
  }
}

// Meta approved or rejected one of a business's templates: the app is told.
async function handleTemplateStatus(wabaId, value) {
  const tenant = wabaId && await Tenant.findOne({ wabaId, status: "connected" });
  if (!tenant || !value.message_template_name) return;
  await sendEvent(tenant.appId, { type: "template.status", tenant: tenant.externalId,
    name: value.message_template_name, language: value.message_template_language || "",
    status: String(value.event || "").toUpperCase(), reason: value.reason || "" });
}

module.exports = { enqueue, idle, handleWebhook };
