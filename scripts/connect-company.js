// Connects VivonaroTech's own WhatsApp number, the one the owner's alerts come
// from. Run on the server (Render Shell), once:
//   node scripts/connect-company.js
// It creates the company app and business if needed and prints a 30-minute link:
// open it, press "connect" and choose the company number. The alert template is
// then created in that account for Meta to review.
const mongoose = require("mongoose");
const { config } = require("../src/config");
const ClientApp = require("../src/models/ClientApp");
const Tenant = require("../src/models/Tenant");
const ConnectSession = require("../src/models/ConnectSession");
const { sha256, randomToken, encrypt } = require("../src/secrets");

async function main() {
  const { mongoUri, publicUrl, companyApp, companyTenant, alertPhone } = config();
  if (!mongoUri || !publicUrl) throw new Error("MONGODB_URI and PUBLIC_URL are required");
  await mongoose.connect(mongoUri);
  let app = await ClientApp.findOne({ slug: companyApp });
  if (!app) {
    // This app is used only for the company's own number; its key is never needed.
    app = new ClientApp({ slug: companyApp, name: "VivonaroTech", keyHash: sha256(randomToken("vwa_", 32)), eventsSecret: "pending" });
    app.eventsSecret = encrypt(randomToken("whsec_", 32), `app:${app._id}`);
    await app.save();
  }
  const tenant = await Tenant.findOneAndUpdate(
    { appId: app._id, externalId: companyTenant },
    { $setOnInsert: { name: "VivonaroTech", language: "ar", aiReplies: false } },
    { upsert: true, returnDocument: "after" },
  );
  const token = randomToken("", 24);
  await ConnectSession.create({ tokenHash: sha256(token), tenantId: tenant._id, expiresAt: new Date(Date.now() + 30 * 60 * 1000) });
  console.log(`\nStatus now: ${tenant.status}${tenant.displayPhone ? ` (${tenant.displayPhone})` : ""}`);
  console.log(`Alerts go to: ${alertPhone || "ALERT_PHONE is not set yet"}`);
  console.log(`\nOpen within 30 minutes:\n${publicUrl}/connect/${token}\n`);
  await mongoose.disconnect();
}
main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
