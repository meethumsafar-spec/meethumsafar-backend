
import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

const premiumSubscriptionSchema = new Schema(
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
    paymentId: {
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
      enum: ["active", "upcoming", "completed", "cancelled"],
      default: "upcoming",
      index: true,
    },
  },
  { timestamps: true, versionKey: false }
);

premiumSubscriptionSchema.index({ profileId: 1, status: 1, startedAt: 1 });

export default models.PremiumSubscription ||
  model("PremiumSubscription", premiumSubscriptionSchema);