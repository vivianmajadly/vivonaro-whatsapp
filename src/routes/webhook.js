// Meta calls GET once to confirm the webhook, then POST for every event.
const express = require("express");
const { config } = require("../config");
const { hmac, safeEqual } = require("../secrets");

const router = express.Router();

router.get("/", (req, res) => {
  const { webhookVerifyToken } = config();
  if (webhookVerifyToken && req.query["hub.mode"] === "subscribe" && safeEqual(req.query["hub.verify_token"], webhookVerifyToken))
    return res.type("text/plain").send(String(req.query["hub.challenge"] || ""));
  return res.sendStatus(403);
});

// Meta signs the raw body with the app secret (X-Hub-Signature-256).
router.post("/", express.raw({ type: "*/*", limit: "2mb" }), (req, res) => {
  const { metaAppSecret } = config();
  if (!metaAppSecret) return res.sendStatus(503);
  if (!Buffer.isBuffer(req.body) || !safeEqual(req.get("x-hub-signature-256"), hmac(metaAppSecret, req.body)))
    return res.sendStatus(401);
  let body;
  try {
    body = JSON.parse(req.body.toString("utf8"));
  } catch {
    return res.sendStatus(400);
  }
  res.sendStatus(200); // Meta retries slow webhooks; the work continues in the background
  require("../services/inbound").enqueue(body);
});

module.exports = router;
