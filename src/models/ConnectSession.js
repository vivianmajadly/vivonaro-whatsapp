const mongoose = require("mongoose");

// A one-time link that lets a business connect its WhatsApp number.
const connectSessionSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: "Tenant", required: true },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date, default: null },
});
connectSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });

module.exports = mongoose.models.ConnectSession || mongoose.model("ConnectSession", connectSessionSchema);
