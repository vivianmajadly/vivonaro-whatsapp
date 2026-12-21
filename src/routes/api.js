// The API VivonaroTech's apps call, with their own key (Authorization: Bearer vwa_…).
const express = require("express");
const { rateLimit } = require("express-rate-limit");
const ClientApp = require("../models/ClientApp");
const Tenant = require("../models/Tenant");
const Message = require("../models/Message");
const ConnectSession = require("../models/ConnectSession");
const { config } = require("../config");
const { sha256, randomToken } = require("../secrets");
const { templatePayload, textPayload } = require("../graph");
const { normalizeWaId } = require("../phone");
const { send } = require("../services/tenants");
const { ensureLater, templateStatus, SYSTEM_ALERT } = require("../services/templates");

const router = express.Router();
router.use(rateLimit({ windowMs: 60 * 1000, limit: 600, standardHeaders: "draft-7", legacyHeaders: false }));
router.use(express.json({ limit: "100kb" }));

router.use(async (req, res, next) => {
  try {
    const key = /^Bearer (vwa_[A-Za-z0-9_-]{20,})$/.exec(req.get("authorization") || "")?.[1];
    const app = key && (await ClientApp.findOne({ keyHash: sha256(key), active: true }).lean());
    if (!app) return res.status(401).json({ success: false, code: "APP_KEY_INVALID" });
    req.clientApp = app;
    next();
  } catch (error) {
    next(error);
  }
});

const EXTERNAL_ID = /^[A-Za-z0-9_.:-]{1,100}$/;
async function findTenant(req, res) {
  if (!EXTERNAL_ID.test(req.params.externalId)) {
    res.status(400).json({ success: false, code: "TENANT_INVALID_ID" });
    return null;
  }
  const tenant = await Tenant.findOne({ appId: req.clientApp._id, externalId: req.params.externalId });
  if (!tenant) res.status(404).json({ success: false, code: "TENANT_MISSING" });
  return tenant;
}
const view = (tenant) => ({
  externalId: tenant.externalId,
  name: tenant.name,
  description: tenant.description,
  language: tenant.language,
  status: tenant.status,
  displayPhone: tenant.displayPhone,
  verifiedName: tenant.verifiedName,
  numberMode: tenant.numberMode,
  enabled: tenant.enabled,
  aiReplies: tenant.aiReplies,
  lastStatus: tenant.lastStatus,
  lastStatusAt: tenant.lastStatusAt,
  connectedAt: tenant.connectedAt,
});

// Create or update a business (the app's id for it is the externalId).
router.put("/tenants/:externalId", async (req, res, next) => {
  try {
    if (!EXTERNAL_ID.test(req.params.externalId)) return res.status(400).json({ success: false, code: "TENANT_INVALID_ID" });
    const { name, description, language, enabled, aiReplies } = req.body || {};
    const update = {};
    if (name !== undefined) {
      if (typeof name !== "string" || !name.trim() || name.length > 120) return res.status(400).json({ success: false, code: "TENANT_INVALID_NAME" });
      update.name = name.trim();
    }
    if (description !== undefined) {
      if (typeof description !== "string" || description.length > 500) return res.status(400).json({ success: false, code: "TENANT_INVALID_DESCRIPTION" });
      update.description = description.trim();
    }
    if (language !== undefined) {
      if (!["ar", "he", "en"].includes(language)) return res.status(400).json({ success: false, code: "TENANT_INVALID_LANGUAGE" });
      update.language = language;
    }
    for (const [field, value] of Object.entries({ enabled, aiReplies })) {
      if (value === undefined) continue;
      if (typeof value !== "boolean") return res.status(400).json({ success: false, code: "TENANT_INVALID_SETTINGS" });
      update[field] = value;
    }
    const exists = await Tenant.exists({ appId: req.clientApp._id, externalId: req.params.externalId });
    if (!exists && !update.name) return res.status(400).json({ success: false, code: "TENANT_INVALID_NAME" });
    const tenant = await Tenant.findOneAndUpdate(
      { appId: req.clientApp._id, externalId: req.params.externalId },
      { $set: update },
      { upsert: true, returnDocument: "after", runValidators: true },
    );
    res.status(exists ? 200 : 201).json({ success: true, tenant: view(tenant) });
  } catch (error) {
    next(error);
  }
});

router.get("/tenants/:externalId", async (req, res, next) => {
  try {
    const tenant = await findTenant(req, res);
    if (tenant) res.set("Cache-Control", "no-store").json({ success: true, tenant: view(tenant) });
  } catch (error) {
    next(error);
  }
});

// A one-time link (30 minutes) the business opens to connect its WhatsApp number.
router.post("/tenants/:externalId/connect-link", async (req, res, next) => {
  try {
    const tenant = await findTenant(req, res);
    if (!tenant) return;
    const token = randomToken("", 24);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    await ConnectSession.create({ tokenHash: sha256(token), tenantId: tenant._id, expiresAt });
    res.set("Cache-Control", "no-store").json({ success: true, url: `${config().publicUrl}/connect/${token}`, expiresAt });
  } catch (error) {
    next(error);
  }
});

// Send from the business's number: { to, template: { name, language, params } } or { to, text }.
// Free text is allowed only within 24 hours of the contact's last message.
router.post("/tenants/:externalId/messages", async (req, res, next) => {
  try {
    const tenant = await findTenant(req, res);
    if (!tenant) return;
    const { to, template, text, reference = "" } = req.body || {};
    let waId;
    try {
      waId = normalizeWaId(to);
    } catch {
      return res.status(400).json({ success: false, code: "WA_INVALID_RECIPIENT" });
    }
    if (typeof reference !== "string" || reference.length > 200) return res.status(400).json({ success: false, code: "WA_INVALID_REFERENCE" });
    let payload, shown, type;
    if (template) {
      const { name, language = tenant.language, params = [] } = template;
      if (typeof name !== "string" || !/^[a-z0-9_]{1,512}$/.test(name) || typeof language !== "string" || !/^[a-z]{2}(_[A-Z]{2})?$/.test(language)
        || !Array.isArray(params) || params.length > 10 || params.some((value) => !["string", "number"].includes(typeof value) || String(value).length > 1024))
        return res.status(400).json({ success: false, code: "WA_INVALID_TEMPLATE" });
      payload = templatePayload({ to: waId, name, language, params });
      shown = `[${name}] ${params.join(" · ")}`;
      type = "template";
    } else if (typeof text === "string" && text.trim() && text.length <= 4096) {
      payload = textPayload({ to: waId, body: text });
      shown = text;
      type = "text";
    } else return res.status(400).json({ success: false, code: "WA_INVALID_MESSAGE" });
    try {
      const id = await send(tenant._id, { payload, source: "app", text: shown, type, waId, reference });
      res.status(202).json({ success: true, id });
    } catch (error) {
      const status = error.code === "WA_NOT_CONNECTED" ? 409 : error.code === "WA_RATE_LIMIT" ? 429 : 502;
      res.status(status).json({ success: false, code: error.code || "WA_PROVIDER_ERROR" });
    }
  } catch (error) {
    next(error);
  }
});

// The templates this app needs in every connected business account.
// { templates: [{ name, language, category, body, example: [...] }] }
router.put("/templates", async (req, res, next) => {
  try {
    const list = req.body?.templates;
    const valid = Array.isArray(list) && list.length <= 20 && list.every((t) =>
      t && /^[a-z0-9_]{1,512}$/.test(t.name) && /^[a-z]{2}(_[A-Z]{2})?$/.test(t.language)
      && ["UTILITY", "MARKETING", "AUTHENTICATION"].includes(t.category)
      && typeof t.body === "string" && t.body.trim() && t.body.length <= 1024
      && (t.example === undefined || (Array.isArray(t.example) && t.example.length <= 10 && t.example.every((v) => typeof v === "string" && v.length <= 200))));
    if (!valid) return res.status(400).json({ success: false, code: "TEMPLATES_INVALID" });
    const templates = list.map(({ name, language, category, body, example = [] }) => ({ name, language, category, body: body.trim(), example }));
    await ClientApp.updateOne({ _id: req.clientApp._id }, { $set: { templates } });
    // Businesses already connected get them now; new ones when they connect.
    const tenants = await Tenant.find({ appId: req.clientApp._id, status: "connected" }).select("_id").lean();
    for (const tenant of tenants) ensureLater(tenant._id);
    res.json({ success: true, templates: templates.length, tenants: tenants.length });
  } catch (error) {
    next(error);
  }
});

// Each template's review status in the business's account (APPROVED, PENDING, REJECTED).
router.get("/tenants/:externalId/templates", async (req, res, next) => {
  try {
    const tenant = await findTenant(req, res);
    if (!tenant) return;
    try {
      res.set("Cache-Control", "no-store").json({ success: true, templates: await templateStatus(tenant._id) });
    } catch (error) {
      res.status(error.code === "WA_NOT_CONNECTED" ? 409 : 502).json({ success: false, code: error.code || "WA_PROVIDER_ERROR" });
    }
  } catch (error) {
    next(error);
  }
});

// An alert to the owner's phone (ALERT_PHONE) from VivonaroTech's own number. { text }
const alertCounts = new Map();
router.post("/alerts", async (req, res, next) => {
  try {
    const { companyApp, companyTenant, alertPhone } = config();
    const raw = req.body?.text;
    if (typeof raw !== "string" || !raw.trim()) return res.status(400).json({ success: false, code: "ALERT_INVALID" });
    // A template value may not hold line breaks, tabs or more than 4 spaces in a row.
    const text = raw.replace(/[\r\n\t]+/g, " · ").replace(/ {2,}/g, " ").trim().slice(0, 900);
    const hour = Math.floor(Date.now() / 3600000);
    const key = `${req.clientApp._id}:${hour}`;
    const count = (alertCounts.get(key) || 0) + 1;
    alertCounts.set(key, count);
    if (alertCounts.size > 500) alertCounts.clear();
    if (count > 60) return res.status(429).json({ success: false, code: "ALERT_LIMIT" });
    if (!alertPhone) return res.status(409).json({ success: false, code: "ALERT_PHONE_NOT_SET" });
    const company = await ClientApp.findOne({ slug: companyApp }).select("_id").lean();
    const tenant = company && await Tenant.findOne({ appId: company._id, externalId: companyTenant }).select("_id language");
    if (!tenant) return res.status(409).json({ success: false, code: "WA_NOT_CONNECTED" });
    const payload = templatePayload({ to: alertPhone, name: SYSTEM_ALERT.name, language: SYSTEM_ALERT.language, params: [text] });
    try {
      const id = await send(tenant._id, { payload, source: "app", text, type: "template", waId: normalizeWaId(alertPhone), reference: `alert:${req.clientApp.slug}` });
      res.status(202).json({ success: true, id });
    } catch (error) {
      res.status(error.code === "WA_NOT_CONNECTED" ? 409 : 502).json({ success: false, code: error.code || "WA_PROVIDER_ERROR" });
    }
  } catch (error) {
    next(error);
  }
});

router.get("/tenants/:externalId/messages", async (req, res, next) => {
  try {
    const tenant = await findTenant(req, res);
    if (!tenant) return;
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 30));
    const messages = await Message.find({ tenantId: tenant._id }).sort({ createdAt: -1 }).limit(limit).lean();
    res.set("Cache-Control", "no-store").json({ success: true, messages: messages.map((message) => ({
      id: message.wamid || null, contact: message.waId, direction: message.direction, source: message.source,
      type: message.type, text: message.text, reference: message.reference, status: message.status,
      error: message.error, at: message.createdAt,
    })) });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
