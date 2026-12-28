import mongoose from "mongoose";

const outboxEventSchema = new mongoose.Schema({
  type: { type: String, required: true, index: true },
  // Optional stable key prevents retryable domain actions from enqueueing the same event twice.
  dedupeKey: { type: String, default: undefined },
  payload: { type: mongoose.Schema.Types.Mixed, required: true },
  status: { type: String, enum: ["pending", "processing", "done", "failed"], default: "pending", index: true },
  attempts: { type: Number, default: 0 },
  availableAt: { type: Date, default: Date.now, index: true },
  lockedAt: { type: Date, default: null },
  // Fix A2: track when sensitive OTP payload data is scrubbed after delivery.
  payloadPurgedAt: { type: Date, default: null },
  // Fix G2: record which worker instance atomically claimed this event.
  claimedBy: { type: String, default: null },
  lastError: { type: String, default: null },
}, { timestamps: true });

outboxEventSchema.index({ status: 1, availableAt: 1, createdAt: 1 });
outboxEventSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });

export default mongoose.models.OutboxEvent || mongoose.model("OutboxEvent", outboxEventSchema);
