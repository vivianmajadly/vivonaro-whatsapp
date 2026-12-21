// Meta Graph API calls for WhatsApp. Every call uses the business's own token.
const { config } = require("./config");
const { normalizeWaId } = require("./phone");

const GRAPH = "https://graph.facebook.com";

function waError(code, extra = {}) {
  return Object.assign(new Error(code), { code, ...extra });
}

// Cloud API error codes with a specific meaning for the app or the admin.
const ERROR_CODES = {
  190: "WA_TOKEN_INVALID",
  131047: "WA_WINDOW_CLOSED",
  131026: "WA_UNDELIVERABLE",
  131030: "WA_RECIPIENT_NOT_ALLOWED",
  131042: "WA_PAYMENT_ISSUE",
  131056: "WA_RATE_LIMIT",
  130429: "WA_RATE_LIMIT",
  132000: "WA_TEMPLATE_PARAMS",
  132001: "WA_TEMPLATE_MISSING",
  133010: "WA_NUMBER_NOT_REGISTERED",
};
const errorCode = (providerCode) => ERROR_CODES[providerCode] || "WA_PROVIDER_ERROR";

async function graph(method, path, { token, body, query } = {}) {
  const url = new URL(`${GRAPH}/${config().graphVersion}/${path}`);
  for (const [name, value] of Object.entries(query || {})) url.searchParams.set(name, value);
  let response, data;
  try {
    response = await fetch(url, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    data = await response.json().catch(() => ({}));
  } catch {
    throw waError("WA_NETWORK_ERROR");
  }
  if (!response.ok || data?.error) {
    const providerCode = data?.error?.code ?? null;
    throw waError(errorCode(providerCode), { providerCode, providerSubcode: data?.error?.error_subcode ?? null, status: response.status });
  }
  return data;
}

async function sendMessage({ token, phoneNumberId, payload }) {
  if (!/^\d{5,25}$/.test(String(phoneNumberId || ""))) throw waError("WA_NUMBER_NOT_SET");
  const data = await graph("POST", `${phoneNumberId}/messages`, {
    token, body: { messaging_product: "whatsapp", ...payload },
  });
  const id = data?.messages?.[0]?.id;
  if (!id) throw waError("WA_PROVIDER_ERROR");
  return id;
}

// Business-initiated messages (reminders) must be templates approved by Meta.
const templatePayload = ({ to, name, language, params = [] }) => ({
  to: normalizeWaId(to),
  type: "template",
  template: {
    name,
    language: { code: language },
    components: params.length
      ? [{ type: "body", parameters: params.map((text) => ({ type: "text", text: String(text) })) }]
      : [],
  },
});
// Free text: only within 24 hours of the contact's last message.
const textPayload = ({ to, body }) => ({
  to: normalizeWaId(to),
  type: "text",
  text: { body: String(body).slice(0, 4096), preview_url: false },
});

// ---------- Embedded Signup ----------
// The code from Facebook Login becomes a token for the business's account.
async function exchangeCode(code) {
  const { metaAppId, metaAppSecret } = config();
  const data = await graph("GET", "oauth/access_token", {
    query: { client_id: metaAppId, client_secret: metaAppSecret, code },
  });
  if (!data?.access_token) throw waError("WA_SIGNUP_FAILED");
  return data.access_token;
}
const phoneDetails = (token, phoneNumberId) =>
  graph("GET", phoneNumberId, { token, query: { fields: "display_phone_number,verified_name" } });
// Webhooks of this WhatsApp account come to our app from now on.
const subscribeApp = (token, wabaId) => graph("POST", `${wabaId}/subscribed_apps`, { token });
// A number used only through the API must be registered once (6-digit PIN).
const registerNumber = (token, phoneNumberId, pin) =>
  graph("POST", `${phoneNumberId}/register`, { token, body: { messaging_product: "whatsapp", pin } });

// ---------- Message templates (in the business's own WhatsApp account) ----------
// Meta reviews every template; until it is APPROVED it cannot be sent.
async function createTemplate(token, wabaId, { name, language, category, body, example }) {
  try {
    const data = await graph("POST", `${wabaId}/message_templates`, { token, body: {
      name, language, category,
      components: [{ type: "BODY", text: body, ...(example?.length ? { example: { body_text: [example] } } : {}) }],
    } });
    return { name, language, status: data.status || "PENDING", id: data.id || "" };
  } catch (error) {
    // The same name and language already exists in this account: nothing to do.
    if (error.providerSubcode === 2388024 || error.providerSubcode === 2388023) return { name, language, status: "EXISTS" };
    throw error;
  }
}
async function listTemplates(token, wabaId) {
  const data = await graph("GET", `${wabaId}/message_templates`, { token, query: { fields: "name,language,status,category", limit: "200" } });
  return (data.data || []).map(({ name, language, status, category }) => ({ name, language, status, category }));
}

module.exports = {
  GRAPH, waError, errorCode, graph, sendMessage, templatePayload, textPayload,
  exchangeCode, phoneDetails, subscribeApp, registerNumber, createTemplate, listTemplates,
};
