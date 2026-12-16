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
