import mongoose from "mongoose";

export const NotificationTypes = {
  LIKE: "LIKE",
  SUPER_LIKE: "SUPER_LIKE",
  MATCH: "MATCH",
  MESSAGE: "MESSAGE",
}

const NotificationSchema = new mongoose.Schema(
  {
    // The user receiving the notification
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Profile", // Update to your Profile or User model name if different
      required: true,
      index: true,
    },
    // The user who triggered/sent the notification (e.g., who liked or messaged)
    sender: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Profile",
      required: true,
    },
    // Category of notification
    type: {
      type: String,
      enum: Object.values(NotificationTypes),
      required: true,
    },
    // Optional descriptive message or preview text (e.g., "Sent you a message")
    title: {
      type: String,
      required: true,
    },
    body: {
      type: String,
      required: true,
    },
    // Track read status
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
    // Optional reference to related documents (like a Chat room ID or Match ID)
    referenceId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    // Stable outbox key prevents duplicate persisted notifications on retries.
    outboxEventId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "OutboxEvent",
      default: undefined,
    },
  },
  {
    timestamps: true, // Automatically creates `createdAt` and `updatedAt` for showing exact time
  }
);

// Compound index for fast querying of a user's unread or recent notifications
NotificationSchema.index({ recipient: 1, createdAt: -1 });
NotificationSchema.index(
  { outboxEventId: 1 },
  { unique: true, partialFilterExpression: { outboxEventId: { $type: "objectId" } } },
);

export default mongoose.model("Notification", NotificationSchema);
