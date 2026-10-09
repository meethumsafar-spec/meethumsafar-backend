import mongoose from "mongoose";

const blockSchema = new mongoose.Schema(
  {
    blockerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Profile",
      required: true,
    },
    blockedId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Profile",
      required: true,
      index: true, // reverse lookup: "who blocked me"
    },
    reason: {
      type: String,
      trim: true,
      maxlength: 300,
      default: null,
    },
  },
  { timestamps: true },
);

// A user can block another user only once
blockSchema.index({ blockerId: 1, blockedId: 1 }, { unique: true });

const Block = mongoose.model("Block", blockSchema);

export default Block;