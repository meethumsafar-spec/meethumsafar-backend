import mongoose from "mongoose";

// Fix E1: keep a phone tombstone outside users so retention can expire before a fresh identity is created.
const deletedPhoneSchema = new mongoose.Schema({
  // Fix E1: keep tombstone fields optional so the additive schema remains backward-compatible.
  phone: { type: String },
  deletedAt: { type: Date },
  originalUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
}, { timestamps: true });

// Fix E1: enforce one tombstone per canonical phone using an additive sparse background index.
deletedPhoneSchema.index({ phone: 1 }, { unique: true, sparse: true, background: true });

export default mongoose.models.DeletedPhone || mongoose.model("DeletedPhone", deletedPhoneSchema);
