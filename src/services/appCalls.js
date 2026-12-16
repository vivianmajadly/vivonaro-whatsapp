// Calls from this service to an app (Swimivo, …): events and context questions.
// Each body is signed with the app's events secret (X-Vivonaro-Signature),
// the same way Meta signs its webhooks, so the app can check it came from us.
const ClientApp = require("../models/ClientApp");
const { decrypt, hmac } = require("../secrets");

async function appSecret(appId) {
  const app = await ClientApp.findById(appId).select("+eventsSecret slug eventsUrl contextUrl active").lean();
  if (!app?.active) return null;
  return { ...app, secret: decrypt(app.eventsSecret, `app:${app._id}`) };
}

async function signedPost(app, url, payload, timeout = 5000) {
  const body = JSON.stringify(payload);
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Vivonaro-Signature": hmac(app.secret, body) },
    body,
    signal: AbortSignal.timeout(timeout),
  });
  return response;
}

// Events: message.received, message.status, message.owner_reply, tenant.connected, tenant.disconnected.
// Delivered at most twice (one retry); the app should treat events as "at least once".
async function sendEvent(appId, event) {
  const app = await appSecret(appId);
  if (!app?.eventsUrl) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await signedPost(app, app.eventsUrl, { ...event, app: app.slug, at: new Date().toISOString() });
      if (response.ok) return true;
    } catch {
      // network error or timeout: one retry
    }
  }
  console.warn("VIVONARO WhatsApp: event not delivered", { app: app.slug, type: event.type });
  return false;
}

// Before an automatic answer: is this a known contact, and what may the assistant say?
// The app answers { known: true, name, facts: {...} } or { known: false }.
async function askContext(appId, tenant, waId) {
  const app = await appSecret(appId);
  if (!app?.contextUrl) return { known: false };
  try {
    const response = await signedPost(app, app.contextUrl, { tenant: tenant.externalId, contact: waId });
    if (!response.ok) return { known: false };
    const data = await response.json();
    return data?.known === true
      ? { known: true, name: String(data.name || "").slice(0, 100), facts: data.facts && typeof data.facts === "object" ? data.facts : {} }
      : { known: false };
  } catch {
    return { known: false };
  }
}

module.exports = { sendEvent, askContext, signedPost };
