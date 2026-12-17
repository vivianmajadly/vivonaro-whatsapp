const express = require("express");

function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.set({ "Strict-Transport-Security": "max-age=31536000", "X-Content-Type-Options": "nosniff" });
    next();
  });
  app.get("/", (_req, res) => res.json({ success: true, service: "vivonaro-whatsapp" }));
  app.get("/health", (_req, res) => {
    const up = require("mongoose").connection.readyState === 1;
    res.status(up ? 200 : 503).json({ success: up, databaseConnected: up });
  });
  // The webhook reads the raw body (signature), so no global JSON parser.
  app.use("/webhook", require("./routes/webhook"));
  app.use("/connect", require("./routes/connect"));
  app.use("/v1", require("./routes/api"));
  app.use((_req, res) => res.status(404).json({ success: false, code: "NOT_FOUND" }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status >= 400 && error.status < 500 ? error.status : 500;
    if (status === 500) {
      console.error("VIVONARO WhatsApp request failed:", req.method, req.path, error.message);
      require("./sentry").captureEvent({ error, code: "HTTP_500", path: `${req.method} ${req.originalUrl}` });
    }
    res.status(status).json({ success: false, code: status === 500 ? "SERVER_ERROR" : "INVALID_REQUEST" });
  });
  return app;
}

module.exports = { createApp };
