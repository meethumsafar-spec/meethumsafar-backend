import mongoose from "mongoose";

const matchSchema = new mongoose.Schema(
    {
        userOneId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Profile",
            required: true,
        },

        userTwoId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Profile",
            required: true,
        },

        status: {
            type: String,
            enum: ["active", "unmatched"],
            default: "active",
        },

        matchedAt: {
            type: Date,
            default: Date.now,
        },

        unmatchedAt: {
            type: Date,
            default: null,
        },
    },
    {
        timestamps: true,
    }
);

matchSchema.index(
    { userOneId: 1, userTwoId: 1 },
    { unique: true }
);

const Match = mongoose.model("Match", matchSchema);

export default Match;