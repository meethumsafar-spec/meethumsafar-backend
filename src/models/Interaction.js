import mongoose from "mongoose";

const interactionSchema = new mongoose.Schema(
    {
        fromUserId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Profile",
            required: true,
            index: true,
        },

        toUserId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Profile",
            required: true,
            index: true,
        },

        type: {
            type: String,
            enum: ["like", "reject", "superlike"],
            required: true,
        },
    },
    {
        timestamps: true,
    }
);

// One current interaction per user pair
interactionSchema.index(
    { fromUserId: 1, toUserId: 1 },
    { unique: true }
);

const Interaction = mongoose.model(
    "Interaction",
    interactionSchema
);

export default Interaction;