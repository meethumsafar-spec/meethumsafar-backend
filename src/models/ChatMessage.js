import mongoose from "mongoose";

const { Schema, model, models } = mongoose;

const messageReportSchema = new Schema({
  reportedByProfileId: { type: Schema.Types.ObjectId, ref: "Profile", required: true },
  title: { type: String, required: true, trim: true, maxlength: 100 },
  description: { type: String, required: true, trim: true, maxlength: 500 },
  status: { type: String, enum: ["pending", "reviewed", "resolved", "rejected"], default: "pending" },
  action: { type: String, enum: ["none", "warning", "message_deleted", "user_blocked", "user_suspended"], default: "none" },
  actionByProfileId: { type: Schema.Types.ObjectId, ref: "Profile", default: null },
  actionAt: { type: Date, default: null },
  adminNote: { type: String, trim: true, maxlength: 500, default: null },
}, { timestamps: true });

const chatMessageSchema = new Schema({
  threadId: { type: Schema.Types.ObjectId, ref: "ChatThread", required: true },
  senderProfileId: { type: Schema.Types.ObjectId, ref: "Profile", required: true },
  message: { type: String, trim: true, maxlength: 5000, default: null },
  type: { type: String, enum: ["text", "image", "video", "audio", "file"], default: "text" },
  mediaUrl: { type: String, default: null },
  isEdited: { type: Boolean, default: false },
  isDeleted: { type: Boolean, default: false },
  isRead: { type: Boolean, default: false },
  readAt: { type: Date, default: null },
  reports: { type: [messageReportSchema], default: [] },
}, { timestamps: true });

// This compound index supports bounded descending keyset reads per thread.
chatMessageSchema.index({ threadId: 1, createdAt: -1, _id: -1 });
chatMessageSchema.index({ threadId: 1, senderProfileId: 1, isRead: 1 });

export default models.ChatMessage || model("ChatMessage", chatMessageSchema);
