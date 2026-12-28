
import mongoose from "mongoose";

const razorpayOrderSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    razorpayOrderId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 1,
    },
    currency: {
      type: String,
      required: true,
      default: "INR",
    },
    receipt: {
      type: String,
      required: true,
      unique: true,
    },
    status: {
      type: String,
      enum: ["created", "attempted", "paid", "failed"],
      default: "created",
      index: true,
    },
    razorpayPaymentId: {
      type: String,
      default: null,
      index: true,
    },
    razorpaySignature: {
      type: String,
      default: null,
    },
    notes: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    paidAt: {
      type: Date,
      default: null,
    },
    purchaseType: {
      type: String,
      enum: ["likes", "boost", "premium"],
      required: true,
    },
    planId: {
      type: String,
      required: true,
    },
    fulfillmentStatus: {
      type: String,
      enum: ["pending", "processing", "completed", "failed"],
      default: "pending",
      index: true,
    },
    // Timestamp acts as a lease so crashed webhook processors can be retried.
    fulfillmentStartedAt: {
      type: Date,
      default: null,
      index: true,
    },
  },
  { timestamps: true }
);

const RazorpayOrder = mongoose.model("RazorpayOrder", razorpayOrderSchema);

export default RazorpayOrder;
