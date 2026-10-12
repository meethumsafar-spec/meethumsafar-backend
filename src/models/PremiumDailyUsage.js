
import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

const premiumDailyUsageSchema = new Schema(
  {
    profileId: {
      type: Schema.Types.ObjectId,
      ref: "Profile",
      required: true,
    },
    date: {
      type: String,
      required: true,
    },
    likesUsed: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  { timestamps: true, versionKey: false }
);

premiumDailyUsageSchema.index(
  { profileId: 1, date: 1 },
  { unique: true }
);

export default models.PremiumDailyUsage ||
  model("PremiumDailyUsage", premiumDailyUsageSchema);