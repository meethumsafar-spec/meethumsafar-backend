
import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

const profileBoostSchema = new Schema(
  {
    profileId: {
      type: Schema.Types.ObjectId,
      ref: "Profile",
      required: true,
      index: true,
    },
    orderId: {
      type: Schema.Types.ObjectId,
      ref: "RazorpayOrder",
      required: true,
      unique: true,
    },
    planId: {
      type: String,
      required: true,
    },
    startedAt: {
      type: Date,
      required: true,
      index: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["active", "completed", "cancelled"],
      default: "active",
      index: true,
    },
    paymentId: {
      type: String,
      default: null,
    },
  },
  { timestamps: true, versionKey: false }
);

profileBoostSchema.index({ profileId: 1, status: 1, expiresAt: 1 });

export default models.ProfileBoost ||
  model("ProfileBoost", profileBoostSchema);