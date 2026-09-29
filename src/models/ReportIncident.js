import mongoose from "mongoose";

const reportIncidentSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },
        incidentType: {
            type: String,
            enum: ["harassment", "fake", "inappropriate", "scam", "safety", "other"],
            required: true,
            index: true,
        },
        reportedPerson: {
            type: String,
            trim: true,
            maxlength: 150,
            default: "",
        },
        description: {
            type: String,
            required: true,
            trim: true,
            maxlength: 500,
        },
        status: {
            type: String,
            enum: ["pending", "in_progress", "resolved", "closed"],
            default: "pending",
            index: true,
        },
        adminReply: {
            type: String,
            trim: true,
            maxlength: 2000,
            default: "",
        },
        resolvedAt: {
            type: Date,
            default: null,
            index: true,
        },
    },
    {
        timestamps: true,
    },
);

export default mongoose.model("ReportIncident", reportIncidentSchema);