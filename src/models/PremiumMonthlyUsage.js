
import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

const premiumMonthlyUsageSchema = new Schema(
  {
    profileId: {
      type: Schema.Types.ObjectId,
      ref: "Profile",
      required: true,
    },
    month: {
      type: String,
      required: true,
    },
    superLikesUsed: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { timestamps: true, versionKey: false }
);

premiumMonthlyUsageSchema.index(
  { profileId: 1, month: 1 },
  { unique: true }
);

export default models.PremiumMonthlyUsage ||
  model("PremiumMonthlyUsage", premiumMonthlyUsageSchema);