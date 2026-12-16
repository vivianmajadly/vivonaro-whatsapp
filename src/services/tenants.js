const Tenant = require("../models/Tenant");
const Message = require("../models/Message");
const graph = require("../graph");
const { encrypt, decrypt } = require("../secrets");

const sealToken = (tenantId, token) => encrypt(token, `tenant:${tenantId}`);
const openToken = (tenant) => decrypt(tenant.token, `tenant:${tenant._id}`);

function recordStatus(tenantId, status) {
  return Tenant.updateOne({ _id: tenantId }, { $set: { lastStatus: status, lastStatusAt: new Date() } }).catch(() => {});
}
// Codes caused by the business's account, shown to the admin and the app.
const ACCOUNT_CODES = ["WA_TOKEN_INVALID", "WA_TEMPLATE_MISSING", "WA_TEMPLATE_PARAMS", "WA_PAYMENT_ISSUE", "WA_NUMBER_NOT_REGISTERED"];

// Sends one message from the business's number and records it.
async function send(tenantId, { payload, source, text = "", type, waId, reference = "" }) {
  const tenant = await Tenant.findById(tenantId).select("+token");
  if (!tenant || tenant.status !== "connected" || !tenant.enabled || !tenant.token) throw graph.waError("WA_NOT_CONNECTED");
  const record = { tenantId, waId, direction: "out", source, type, text: String(text).slice(0, 4096), reference };
  try {
    const wamid = await graph.sendMessage({ token: openToken(tenant), phoneNumberId: tenant.phoneNumberId, payload });
    await Message.create({ ...record, wamid, status: "submitted" });
    if (tenant.lastStatus !== "ok") await recordStatus(tenant._id, "ok");
    return wamid;
  } catch (error) {
    await Message.create({ ...record, status: "failed", error: error.code || "WA_PROVIDER_ERROR" }).catch(() => {});
    if (ACCOUNT_CODES.includes(error.code)) await recordStatus(tenant._id, error.code);
    throw error;
  }
}

module.exports = { sealToken, openToken, recordStatus, send };
