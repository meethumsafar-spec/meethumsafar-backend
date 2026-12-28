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
      lowercase: true,
      trim: true,
      sparse: true,
      unique: true,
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

    // Incremented on account deletion so sessions issued before deletion stay
    // invalid even if the owner later reactivates the same account by OTP.
    authVersion: {
      type: Number,
      default: 0,
      min: 0,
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
      // Fix A1: keep a one-way OTP digest for all newly issued verification codes.
      codeHash: {
        type: String,
        select: false,
      },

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

    // Fix F1: optional hashed opaque refresh-token storage for future rotation; current access-token flow remains unchanged.
    refreshTokenHash: {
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
