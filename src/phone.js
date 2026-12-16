// WhatsApp ids are international numbers without "+": "972501234567".
// Local Israeli numbers ("050-123 4567") are accepted and converted.
function normalizeWaId(value) {
  let phone = String(value || "").trim().replace(/[\s()-]/g, "");
  if (phone.startsWith("00")) phone = phone.slice(2);
  else if (phone.startsWith("+")) phone = phone.slice(1);
  else if (phone.startsWith("0")) phone = `972${phone.slice(1)}`;
  if (!/^[1-9]\d{7,14}$/.test(phone)) throw Object.assign(new Error("WA_INVALID_RECIPIENT"), { code: "WA_INVALID_RECIPIENT" });
  return phone;
}
module.exports = { normalizeWaId };
