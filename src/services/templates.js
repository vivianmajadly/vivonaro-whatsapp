// Creates an app's message templates in a business's WhatsApp account, so the
// business never has to do it by hand in WhatsApp Manager.
const ClientApp = require("../models/ClientApp");
const Tenant = require("../models/Tenant");
const graph = require("../graph");
const { openToken, recordStatus } = require("./tenants");
const { config } = require("../config");

// The owner's alerts are sent with this template from VivonaroTech's own number.
const SYSTEM_ALERT = {
  name: "system_alert",
  language: "ar",
  category: "UTILITY",
  body: "تنبيه من نظام VivonaroTech: {{1}}",
  example: ["فحص التذكيرات وقف من أكتر من 10 دقايق."],
};

async function templatesFor(tenant) {
  const app = await ClientApp.findById(tenant.appId).select("slug templates").lean();
  const list = [...(app?.templates || [])];
  const { companyApp, companyTenant } = config();
  if (app?.slug === companyApp && tenant.externalId === companyTenant) list.push(SYSTEM_ALERT);
  return list;
}

/** Creates every template the tenant's app needs. Returns [{ name, language, status | error }]. */
async function ensureTemplates(tenantId) {
  const tenant = await Tenant.findById(tenantId).select("+token");
  if (!tenant || tenant.status !== "connected" || !tenant.token || !tenant.wabaId) return [];
  const token = openToken(tenant);
  const results = [];
  for (const template of await templatesFor(tenant)) {
    try {
      results.push(await graph.createTemplate(token, tenant.wabaId, template));
    } catch (error) {
      results.push({ name: template.name, language: template.language, error: error.code || "WA_PROVIDER_ERROR" });
      if (error.code === "WA_TOKEN_INVALID") await recordStatus(tenant._id, error.code);
    }
  }
  return results;
}

function ensureLater(tenantId) {
  ensureTemplates(tenantId).catch((error) => console.warn("VIVONARO WhatsApp templates not created", error?.code || error?.message));
}

async function templateStatus(tenantId) {
  const tenant = await Tenant.findById(tenantId).select("+token");
  if (!tenant || tenant.status !== "connected" || !tenant.token || !tenant.wabaId) throw graph.waError("WA_NOT_CONNECTED");
  return graph.listTemplates(openToken(tenant), tenant.wabaId);
}

module.exports = { ensureTemplates, ensureLater, templateStatus, SYSTEM_ALERT };
