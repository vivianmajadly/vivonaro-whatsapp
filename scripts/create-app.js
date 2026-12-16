// Registers an app (Swimivo, a clinic app…) and prints its API key and events
// secret ONCE. Run on the server (Render Shell):
//   node scripts/create-app.js --slug swimivo --name Swimivo \
//     --events-url https://…/api/whatsapp-events --context-url https://…/api/whatsapp-context
// Run again with --rotate to replace a lost key (the old key stops working).
const mongoose = require("mongoose");
const { config } = require("../src/config");
const ClientApp = require("../src/models/ClientApp");
const { sha256, randomToken, encrypt } = require("../src/secrets");

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) continue;
    const name = argv[i].slice(2);
    out[name] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
  }
  return out;
}
const validUrl = (value) => !value || /^https:\/\/[^\s]+$/.test(value) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(value);

async function main() {
  const { slug, name, "events-url": eventsUrl = "", "context-url": contextUrl = "", rotate } = args(process.argv.slice(2));
  if (!/^[a-z0-9-]{2,40}$/.test(slug || "") || !name || !validUrl(eventsUrl) || !validUrl(contextUrl)) {
    console.error("Usage: --slug <a-z0-9-> --name <name> [--events-url https://…] [--context-url https://…] [--rotate]");
    process.exit(1);
  }
  await mongoose.connect(config().mongoUri);
  const apiKey = randomToken("vwa_", 32);
  const eventsSecret = randomToken("whsec_", 32);
  let app = await ClientApp.findOne({ slug });
  if (app && !rotate) {
    console.error(`App "${slug}" exists. Use --rotate to replace its key and secret.`);
    process.exit(1);
  }
  if (!app) app = new ClientApp({ slug, name, keyHash: sha256(apiKey), eventsSecret: "pending" });
  Object.assign(app, { name, eventsUrl, contextUrl, keyHash: sha256(apiKey), active: true });
  app.eventsSecret = encrypt(eventsSecret, `app:${app._id}`);
  await app.save();
  console.log(`\nApp: ${slug}\n\nVIVONARO_WA_API_KEY=${apiKey}\nVIVONARO_WA_EVENTS_SECRET=${eventsSecret}\n`);
  console.log("Copy both into the app's settings on Render now. They are not shown again.\n");
  await mongoose.disconnect();
}
main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
