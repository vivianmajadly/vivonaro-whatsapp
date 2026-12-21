const mongoose = require("mongoose");

// One of VivonaroTech's apps (Swimivo, a clinic app, a shop…) that uses this service.
const clientAppSchema = new mongoose.Schema(
  {
    slug: { type: String, required: true, unique: true, match: /^[a-z0-9-]{2,40}$/ },
    name: { type: String, required: true, trim: true },
    // Only the SHA-256 of the API key is stored; the key is shown once.
    keyHash: { type: String, required: true, unique: true },
    // Where events are sent (messages received, receipts), signed with the events secret.
    eventsUrl: { type: String, default: "" },
    // Asked before an automatic answer: who is this contact, and what are the facts.
    contextUrl: { type: String, default: "" },
    eventsSecret: { type: String, required: true, select: false }, // encrypted
    active: { type: Boolean, default: true },
    // Message templates this app needs in every business account it connects
    // (e.g. Swimivo's session reminder). Created automatically on connect.
    templates: {
      type: [{
        _id: false,
        name: { type: String, match: /^[a-z0-9_]{1,512}$/ },
        language: { type: String, match: /^[a-z]{2}(_[A-Z]{2})?$/ },
        category: { type: String, enum: ["UTILITY", "MARKETING", "AUTHENTICATION"] },
        body: { type: String, maxlength: 1024 },
        example: [String],
      }],
      default: [],
    },
  },
  { timestamps: true },
);

module.exports = mongoose.models.ClientApp || mongoose.model("ClientApp", clientAppSchema);
