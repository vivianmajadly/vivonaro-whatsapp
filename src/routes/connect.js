// The page a business opens (one-time link) to connect its own WhatsApp number
// with Meta's Embedded Signup, and the step that saves the result.
const express = require("express");
const crypto = require("node:crypto");
const path = require("node:path");
const Tenant = require("../models/Tenant");
const ConnectSession = require("../models/ConnectSession");
const { config } = require("../config");
const { sha256, encrypt } = require("../secrets");
const graph = require("../graph");
const { sealToken } = require("../services/tenants");
const { sendEvent } = require("../services/appCalls");

const router = express.Router();
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const escape = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function openSession(token) {
  if (!TOKEN.test(token || "")) return null;
  return ConnectSession.findOne({ tokenHash: sha256(token), usedAt: null, expiresAt: { $gt: new Date() } });
}

router.use("/assets", express.static(path.join(__dirname, "..", "public"), { index: false, maxAge: "1h" }));

router.get("/:token", async (req, res, next) => {
  try {
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": [
        "default-src 'self'",
        "script-src 'self' https://connect.facebook.net",
        "frame-src https://www.facebook.com https://web.facebook.com https://business.facebook.com",
        "connect-src 'self' https://*.facebook.com",
        "img-src 'self' data: https://*.facebook.com https://*.fbcdn.net",
        "style-src 'self'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
    });
    const session = await openSession(req.params.token);
    const tenant = session && (await Tenant.findById(session.tenantId).lean());
    const cfg = config();
    const body = !tenant
      ? `<h1>الرابط انتهى</h1><p>اطلب رابط جديد من التطبيق.</p>`
      : `<h1>ربط واتساب لـ ${escape(tenant.name)}</h1>
<p>رح تفتح نافذة من Meta. بتفوت بحساب الفيسبوك تبعك، وبتختار رقم الواتساب واسم المصلحة اللي بيظهر للزباين.</p>
<p class="muted">الرقم والحساب بيضلوا إلك. إحنا بس بنبعت التذكيرات والردود من رقمك.</p>
<button id="coexist" class="primary">📱 عندي واتساب بيزنس على تلفوني</button>
<button id="cloud" class="ghost">➕ رقم جديد للتطبيق</button>
<p id="status" class="muted" role="status"></p>`;
    res.type("html").send(`<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ربط واتساب</title><link rel="stylesheet" href="/connect/assets/connect.css"></head>
<body><main id="app" data-app-id="${escape(cfg.metaAppId)}" data-config-id="${escape(cfg.metaConfigId)}" data-version="${escape(cfg.graphVersion)}">
${body}
</main>${tenant ? `<script src="/connect/assets/connect.js" defer></script>
<script async defer crossorigin="anonymous" src="https://connect.facebook.net/en_US/sdk.js"></script>` : ""}</body></html>`);
  } catch (error) {
    next(error);
  }
});

// After Embedded Signup: { code, wabaId, phoneNumberId, mode: "cloud" | "coexistence" }.
router.post("/:token/complete", express.json({ limit: "10kb" }), async (req, res, next) => {
  try {
    const { code, wabaId, phoneNumberId, mode } = req.body || {};
    if (typeof code !== "string" || code.length < 10 || code.length > 2048 || !/^\d{5,25}$/.test(String(wabaId))
      || !/^\d{5,25}$/.test(String(phoneNumberId)) || !["cloud", "coexistence"].includes(mode))
      return res.status(400).json({ success: false, code: "SIGNUP_INVALID" });
    if (!TOKEN.test(req.params.token || "")) return res.status(404).json({ success: false, code: "SIGNUP_LINK_EXPIRED" });
    // Claim the link so a double click cannot connect twice; released if a step fails.
    const session = await ConnectSession.findOneAndUpdate(
      { tokenHash: sha256(req.params.token), usedAt: null, expiresAt: { $gt: new Date() } },
      { $set: { usedAt: new Date() } }, { returnDocument: "after" });
    if (!session) return res.status(404).json({ success: false, code: "SIGNUP_LINK_EXPIRED" });
    const release = () => ConnectSession.updateOne({ _id: session._id }, { $set: { usedAt: null } });
    const other = await Tenant.exists({ _id: { $ne: session.tenantId }, phoneNumberId: String(phoneNumberId) });
    if (other) {
      await release();
      return res.status(409).json({ success: false, code: "WA_NUMBER_IN_USE" });
    }
    let token, details;
    try {
      token = await graph.exchangeCode(code);
      details = await graph.phoneDetails(token, String(phoneNumberId));
      await graph.subscribeApp(token, String(wabaId));
    } catch (error) {
      await release();
      return res.status(502).json({ success: false, code: error.code === "WA_PROVIDER_ERROR" ? "SIGNUP_FAILED" : error.code || "SIGNUP_FAILED" });
    }
    let lastStatus = "";
    let sealedPin = "";
    if (mode === "cloud") {
      // A number used only through the API is registered once, with a new 6-digit PIN.
      const pin = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
      try {
        await graph.registerNumber(token, String(phoneNumberId), pin);
        sealedPin = encrypt(pin, `pin:${session.tenantId}`);
      } catch {
        lastStatus = "WA_REGISTER_FAILED";
      }
    }
    const tenant = await Tenant.findByIdAndUpdate(session.tenantId, { $set: {
      status: "connected", wabaId: String(wabaId), phoneNumberId: String(phoneNumberId), numberMode: mode,
      displayPhone: details.display_phone_number || "", verifiedName: details.verified_name || "",
      token: sealToken(session.tenantId, token), pin: sealedPin, lastStatus, lastStatusAt: lastStatus ? new Date() : null,
      connectedAt: new Date(),
    } }, { returnDocument: "after" });
    await sendEvent(tenant.appId, { type: "tenant.connected", tenant: tenant.externalId,
      displayPhone: tenant.displayPhone, verifiedName: tenant.verifiedName, numberMode: mode });
    // The app's templates are created in the new account (Meta then reviews them).
    require("../services/templates").ensureLater(tenant._id);
    res.json({ success: true, displayPhone: tenant.displayPhone, verifiedName: tenant.verifiedName, warning: lastStatus || undefined });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
