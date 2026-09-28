import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    // ==============================
    // Basic Information
    // ==============================

    fullName: {
      type: String,
      required: false,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },

    email: {
      type: String,
      required: false,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },

    phone: {
      type: String,
      trim: true,
      sparse: true,
      unique: true,
      minlength: 10,
      maxlength: 10,
    },

    // ==============================
    // Authentication
    // ==============================

    password: {
      type: String,
      required: false,
      minlength: 8,
      select: false,
    },

    // ==============================
    // Profile Stage
    // ==============================

    profileStage: {
      type: String,
      enum: ["init", "password", "gallery", "personal-info", "prompts", "complete"],
      default: "init",
    },

    // ==============================
    // Account Status
    // ==============================

    status: {
      type: String,
      enum: ["active", "blocked", "deleted"],
      default: "active",
      index: true,
    },

    // ==============================
    // Verification
    // ==============================

    isEmailVerified: {
      type: Boolean,
      default: false,
    },

    isPhoneVerified: {
      type: Boolean,
      default: false,
    },

    // ==============================
    // Authentication / Security
    // ==============================

    otp: {
      code: {
        type: String,
        select: false,
      },

      expiresAt: {
        type: Date,
        select: false,
      },

      attempts: {
        type: Number,
        default: 0,
      },
    },

    refreshToken: {
      type: String,
      select: false,
    },

    lastLoginAt: {
      type: Date,
    },

    // ==============================
    // Device / Push Notifications
    // ==============================

    fcmTokens: [
      {
        type: String,
      },
    ],

    // ==============================
    // Socket.IO
    // ==============================

    socketId: {
      type: String,
      default: null,
      index: true,
    },

    // ==============================
    // Subscription
    // ==============================

    subscription: {
      plan: {
        type: String,
        enum: ["free", "premium"],
        default: "free",
      },

      startDate: {
        type: Date,
      },

      endDate: {
        type: Date,
      },

      isActive: {
        type: Boolean,
        default: false,
      },
    },

    // ==============================
    // Activity
    // ==============================

    lastActiveAt: {
      type: Date,
      default: Date.now,
      index: true,
    },

    // ==============================
    // Account Deletion
    // ==============================

    deletedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

const User = mongoose.model("User", userSchema);

export default User;