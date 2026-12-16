const mongoose = require("mongoose");

// Every message on a business's number: received, sent by an app, sent by the
// assistant, or typed by the owner in the WhatsApp Business app.
const messageSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: "Tenant", required: true },
    waId: { type: String, required: true }, // the contact, e.g. "972501234567"
    direction: { type: String, enum: ["in", "out"], required: true },
    // contact · app (sent by an app through the API) · ai · handoff · owner_app
    source: { type: String, enum: ["contact", "app", "ai", "handoff", "owner_app"], required: true },
    wamid: { type: String, default: undefined },
    type: { type: String, default: "text" },
    text: { type: String, default: "", maxlength: 4096 },
    // An app's own reference (e.g. the reminder id), returned in receipts.
    reference: { type: String, default: "", maxlength: 200 },
    status: { type: String, default: "" },
    error: { type: String, default: "" },
  },
  { timestamps: true },
);
messageSchema.index({ wamid: 1 }, { unique: true, partialFilterExpression: { wamid: { $type: "string" } } });
messageSchema.index({ tenantId: 1, waId: 1, createdAt: -1 });

module.exports = mongoose.models.Message || mongoose.model("Message", messageSchema);
