"use strict";
// Meta Embedded Signup: Facebook Login for Business returns a code, and a
// message event from facebook.com tells which WhatsApp account and number
// the business chose. Both go to our server, which finishes the connection.
(function () {
  const app = document.getElementById("app");
  const status = document.getElementById("status");
  const token = location.pathname.split("/").pop();
  let session = null, code = null, mode = "cloud", sent = false;
  const say = (text) => { status.textContent = text; };

  window.fbAsyncInit = function () {
    FB.init({ appId: app.dataset.appId, autoLogAppEvents: true, xfbml: false, version: app.dataset.version });
  };

  window.addEventListener("message", (event) => {
    if (!/^https:\/\/([a-z0-9-]+\.)*facebook\.com$/.test(event.origin)) return;
    let data;
    try { data = typeof event.data === "string" ? JSON.parse(event.data) : event.data; } catch { return; }
    if (data?.type !== "WA_EMBEDDED_SIGNUP") return;
    if (/^FINISH/.test(data.event || "") && data.data?.waba_id && data.data?.phone_number_id) {
      session = { wabaId: String(data.data.waba_id), phoneNumberId: String(data.data.phone_number_id) };
      finish();
    } else if (data.event === "CANCEL") {
      say("الربط ما كمل. فيك تجرب كمان مرة.");
    } else if (data.event === "ERROR") {
      say("صار خطأ عند Meta. جرب كمان مرة.");
    }
  });

  async function finish() {
    if (sent || !session || !code) return;
    sent = true;
    say("لحظة، عم نكمّل الربط…");
    try {
      const response = await fetch(`/connect/${token}/complete`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, mode, ...session }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.code || "SIGNUP_FAILED");
      app.replaceChildren();
      const done = document.createElement("h1");
      done.textContent = "✅ الواتساب انربط";
      const info = document.createElement("p");
      info.textContent = `${result.verifiedName || ""} ${result.displayPhone || ""}`.trim();
      const back = document.createElement("p");
      back.className = "muted";
      back.textContent = "فيك تسكّر هاي الصفحة وترجع للتطبيق.";
      app.append(done, info, back);
    } catch (error) {
      sent = false;
      say(error.message === "SIGNUP_LINK_EXPIRED" ? "الرابط انتهى. اطلب رابط جديد من التطبيق."
        : error.message === "WA_NUMBER_IN_USE" ? "هاد الرقم مربوط بحساب تاني."
          : "ما زبط الربط. جرب كمان مرة.");
    }
  }

  function start(chosen) {
    if (!window.FB) { say("لحظة، الصفحة لسا عم تحمّل…"); return; }
    mode = chosen;
    say("");
    FB.login((response) => {
      if (response.authResponse?.code) { code = response.authResponse.code; finish(); }
      else say("الربط ما كمل. فيك تجرب كمان مرة.");
    }, {
      config_id: app.dataset.configId,
      response_type: "code",
      override_default_response_type: true,
      extras: chosen === "coexistence"
        ? { setup: {}, featureType: "whatsapp_business_app_onboarding", sessionInfoVersion: "3" }
        : { setup: {}, sessionInfoVersion: "3" },
    });
  }
  document.getElementById("coexist").addEventListener("click", () => start("coexistence"));
  document.getElementById("cloud").addEventListener("click", () => start("cloud"));
})();
