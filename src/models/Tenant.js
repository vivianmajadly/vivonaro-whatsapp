const mongoose = require("mongoose");

// One business (a coach, a clinic…) of one app, with its own WhatsApp number.
// The WhatsApp account belongs to the business; VivonaroTech only has the
// permission the business gave in Embedded Signup.
const tenantSchema = new mongoose.Schema(
  {
    appId: { type: mongoose.Schema.Types.ObjectId, ref: "ClientApp", required: true },
    // The business's id inside the app (e.g. the coach id in Swimivo).
    externalId: { type: String, required: true, maxlength: 100 },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    // One or two sentences the assistant may use ("Swimming lessons for kids in Haifa").
    description: { type: String, default: "", maxlength: 500 },
    language: { type: String, enum: ["ar", "he", "en"], default: "ar" },
    status: { type: String, enum: ["new", "connected", "disconnected"], default: "new" },
    wabaId: { type: String, default: "" },
    phoneNumberId: { type: String, default: undefined },
    displayPhone: { type: String, default: "" },
    verifiedName: { type: String, default: "" },
    // "cloud": a number used only through the API; "coexistence": also in the
    // WhatsApp Business app on the owner's phone.
    numberMode: { type: String, enum: ["", "cloud", "coexistence"], default: "" },
    token: { type: String, default: "", select: false }, // encrypted business token
    // Two-step verification PIN set when a cloud number is registered (encrypted).
    pin: { type: String, default: "", select: false },
    enabled: { type: Boolean, default: true },
    aiReplies: { type: Boolean, default: false },
    lastStatus: { type: String, default: "" },
    lastStatusAt: { type: Date, default: null },
    connectedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
tenantSchema.index({ appId: 1, externalId: 1 }, { unique: true });
tenantSchema.index({ phoneNumberId: 1 }, { unique: true, partialFilterExpression: { phoneNumberId: { $type: "string" } } });

module.exports = mongoose.models.Tenant || mongoose.model("Tenant", tenantSchema);
