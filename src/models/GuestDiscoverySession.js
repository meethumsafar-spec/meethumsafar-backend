import mongoose from "mongoose";

const guestDiscoverySessionSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  seenProfileIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Profile" }],
  presentedProfileIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Profile" }],
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
}, { timestamps: true });

export default mongoose.models.GuestDiscoverySession
  || mongoose.model("GuestDiscoverySession", guestDiscoverySessionSchema);
