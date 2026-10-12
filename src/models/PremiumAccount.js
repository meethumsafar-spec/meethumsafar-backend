
import mongoose from "mongoose";
import { PREMIUM_CONFIG } from "../config/premiumConfig.js";

const { Schema, model, models } = mongoose;

const premiumAccountSchema = new Schema(
  {
    profileId: {
      type: Schema.Types.ObjectId,
      ref: "Profile",
      required: true,
      unique: true,
    },
    planType: {
      type: String,
      enum: ["free", "premium"],
      default: "free",
      index: true,
    },
    planId: {
      type: String,
      default: PREMIUM_CONFIG.free.planId,
    },
    subscriptionStartedAt: {
      type: Date,
      default: null,
    },
    subscriptionExpiresAt: {
      type: Date,
      default: null,
      index: true,
    },
    subscriptionPaymentId: {
      type: String,
      default: null,
    },
    autoRenew: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true, versionKey: false }
);

premiumAccountSchema.index({ planType: 1, subscriptionExpiresAt: 1 });

export default models.PremiumAccount ||
  model("PremiumAccount", premiumAccountSchema);