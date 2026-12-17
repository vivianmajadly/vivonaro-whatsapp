// First: before Express and Mongoose load, so requests can be measured.
const { startSentry, captureEvent, flushSentry } = require("./sentry");
startSentry();
const mongoose = require("mongoose");
const { config, requireProductionConfig } = require("./config");
const { createApp } = require("./app");

async function start() {
  requireProductionConfig();
  await mongoose.connect(config().mongoUri);
  for (const model of ["ClientApp", "Tenant", "ConnectSession", "Message"]) await require(`./models/${model}`).init();
  const port = process.env.PORT || 5000;
  return createApp().listen(port, () => console.log(`VIVONARO WhatsApp service on port ${port}`));
}

if (require.main === module)
  start().catch((error) => {
    console.error("Startup error:", error.message);
    captureEvent({ error, code: "STARTUP_FAILED" });
    flushSentry().finally(() => process.exit(1));
  });

module.exports = { start };
