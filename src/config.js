// All settings come from the environment (Render). Secrets never go in code.
function config(env = process.env) {
  return {
    mongoUri: env.MONGODB_URI || "",
    publicUrl: (env.PUBLIC_URL || "").replace(/\/+$/, ""),
    graphVersion: env.GRAPH_VERSION?.trim() || "v23.0",
    // The VivonaroTech app on Meta for Developers (Tech Provider).
    metaAppId: env.META_APP_ID?.trim() || "",
    metaAppSecret: env.META_APP_SECRET?.trim() || "",
    // Embedded Signup configuration id (Facebook Login for Business).
    metaConfigId: env.META_CONFIG_ID?.trim() || "",
    webhookVerifyToken: env.WEBHOOK_VERIFY_TOKEN?.trim() || "",
    // 64 hex characters: encrypts each client's WhatsApp token at rest.
    tokenKey: env.TOKEN_ENCRYPTION_KEY?.trim() || "",
    aiReplies: env.AI_REPLIES_ENABLED === "true",
    openAiKey: env.OPENAI_API_KEY?.trim() || "",
    openAiModel: env.OPENAI_MODEL?.trim() || "gpt-5.6-luna",
    // Alerts to the owner (break-in attempts, errors…) from VivonaroTech's own number:
    // the tenant COMPANY_TENANT of the app COMPANY_APP, to ALERT_PHONE.
    companyApp: env.COMPANY_APP?.trim() || "vivonaro",
    companyTenant: env.COMPANY_TENANT?.trim() || "company",
    alertPhone: env.ALERT_PHONE?.trim() || "",
  };
}

function requireProductionConfig(cfg = config()) {
  const missing = [];
  if (!cfg.mongoUri) missing.push("MONGODB_URI");
  if (!cfg.publicUrl) missing.push("PUBLIC_URL");
  if (!cfg.metaAppId) missing.push("META_APP_ID");
  if (!cfg.metaAppSecret) missing.push("META_APP_SECRET");
  if (!cfg.metaConfigId) missing.push("META_CONFIG_ID");
  if (!cfg.webhookVerifyToken) missing.push("WEBHOOK_VERIFY_TOKEN");
  if (!/^[0-9a-f]{64}$/i.test(cfg.tokenKey)) missing.push("TOKEN_ENCRYPTION_KEY (64 hex)");
  if (missing.length) throw new Error(`Missing settings: ${missing.join(", ")}`);
}

module.exports = { config, requireProductionConfig };
