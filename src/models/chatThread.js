import mongoose from "mongoose";

const chatThreadSchema = new mongoose.Schema(
    {
        matchId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Profile",
            required: true,
            unique: true,
            index: true,
        },

        participants: [
            {
                type: mongoose.Schema.Types.ObjectId,
                ref: "User",
                required: true,
            },
        ],

        lastMessage: {
            type: String,
            default: null,
        },

        lastMessageAt: {
            type: Date,
            default: null,
        },

        blockedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Profile",
            default: null,
        },

        blockedAt: {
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

chatThreadSchema.index({ participants: 1 });

const ChatThread = mongoose.model(
    "ChatThread",
    chatThreadSchema
);

export default ChatThread;