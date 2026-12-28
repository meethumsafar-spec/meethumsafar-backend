import mongoose from "mongoose";

const messageReportSchema = new mongoose.Schema(
    {
        reportedByProfileId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Profile",
            required: true,
        },

        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 100,
        },

        description: {
            type: String,
            required: true,
            trim: true,
            maxlength: 500,
        },

        status: {
            type: String,
            enum: ["pending", "reviewed", "resolved", "rejected"],
            default: "pending",
        },

        action: {
            type: String,
            enum: ["none", "warning", "message_deleted", "user_blocked", "user_suspended"],
            default: "none",
        },

        actionByProfileId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Profile",
            default: null,
        },

        actionAt: {
            type: Date,
            default: null,
        },

        adminNote: {
            type: String,
            trim: true,
            maxlength: 500,
            default: null,
        },
    },
    {
        timestamps: true,
        _id: true,
    }
);

const messageSchema = new mongoose.Schema(
    {
        senderProfileId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Profile",
            required: true,
        },

        message: {
            type: String,
            trim: true,
            maxlength: 5000,
            default: null,
        },

        type: {
            type: String,
            enum: ["text", "image", "video", "audio", "file"],
            default: "text",
        },

        mediaUrl: {
            type: String,
            default: null,
        },

        isEdited: {
            type: Boolean,
            default: false,
        },

        isDeleted: {
            type: Boolean,
            default: false,
        },

        isRead: {
            type: Boolean,
            default: false,
        },

        readAt: {
            type: Date,
            default: null,
        },

        reports: {
            type: [messageReportSchema],
            default: [],
        },
    },
    {
        timestamps: true,
        _id: true,
    }
);

const chatSchema = new mongoose.Schema(
    {
        threadId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "ChatThread",
            required: true,
            unique: true,
            index: true,
        },

        messages: {
            type: [messageSchema],
            default: [],
        },

        lastMessage: {
            type: String,
            default: null,
        },

        lastMessageAt: {
            type: Date,
            default: null,
        },

        status: {
            type: String,
            enum: ["active", "blocked", "closed"],
            default: "active",
        },
    },
    {
        timestamps: true,
    }
);

const Chat = mongoose.model("Chat", chatSchema);

export default Chat;
