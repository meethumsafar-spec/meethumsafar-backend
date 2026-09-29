import ContactUs from "../models/ContactUs.js";
import ReportIncident from "../models/ReportIncident.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";
import { isValidEmail } from "../validations/phone.js";

// User controllers
export const handleCreateContactUs = async (req, res) => {
    try {
        const { type, name, email, subject, message } = req.body || {};

        if (!type) return sendRes(res, 400, false, "Type is required");
        if (!name?.trim()) return sendRes(res, 400, false, "Name is required");
        if (!email?.trim()) return sendRes(res, 400, false, "Email is required");
        if (!isValidEmail(email.trim())) return sendRes(res, 400, false, "Invalid email");
        if (!subject?.trim()) return sendRes(res, 400, false, "Subject is required");
        if (!message?.trim()) return sendRes(res, 400, false, "Message is required");

        const contactUs = await ContactUs.create({
            userId: req.user.id,
            type,
            name: name.trim(),
            email: email.trim().toLowerCase(),
            subject: subject.trim(),
            message: message.trim(),
        });

        return sendRes(res, 201, true, "Contact request created successfully", contactUs);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

export const handleGetContactUs = async (req, res) => {
    try {
        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        const contactRequests = await ContactUs.find({
            userId: req.user.id,
            $or: [
                {
                    status: {
                        $in: ["pending", "in_progress", "closed"],
                    },
                },
                {
                    status: "resolved",
                    resolvedAt: {
                        $gte: thirtyDaysAgo,
                    },
                },
            ],
        }).sort({ createdAt: -1 });

        return sendRes(res, 200, true, "Contact requests fetched successfully", contactRequests);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

const getThirtyDaysAgo = () => {
    const date = new Date();
    date.setDate(date.getDate() - 30);
    return date;
};

export const handleCreateReportIncident = async (req, res) => {
    try {
        const { incidentType, reportedPerson, description } = req.body || {};

        if (!incidentType) return sendRes(res, 400, false, "Incident type is required");
        if (!description?.trim()) return sendRes(res, 400, false, "Description is required");

        if (!["harassment", "fake", "inappropriate", "scam", "safety", "other"].includes(incidentType)) {
            return sendRes(res, 400, false, "Invalid incident type");
        }

        if (description.trim().length < 10) {
            return sendRes(res, 400, false, "Description must be at least 10 characters");
        }

        const report = await ReportIncident.create({
            userId: req.user.id,
            incidentType,
            reportedPerson: reportedPerson?.trim() || "",
            description: description.trim(),
        });

        return sendRes(res, 201, true, "Report submitted successfully", report);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

export const handleGetReportIncidents = async (req, res) => {
    try {
        const thirtyDaysAgo = getThirtyDaysAgo();

        const reports = await ReportIncident.find({
            userId: req.user.id,
            $or: [
                { status: { $in: ["pending", "in_progress", "closed"] } },
                { status: "resolved", resolvedAt: { $gte: thirtyDaysAgo } },
            ],
        }).sort({ createdAt: -1 });

        return sendRes(res, 200, true, "Reports fetched successfully", reports);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

// Admin controllers
export const handleAdminGetContactUs = async (req, res) => {
    try {
        const contactRequests = await ContactUs.find()
            .populate("userId", "email phone")
            .sort({ createdAt: -1 });

        return sendRes(res, 200, true, "Contact requests fetched successfully", contactRequests);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

export const handleAdminGetContactUsById = async (req, res) => {
    try {
        const { id } = req.params;

        const contactRequest = await ContactUs.findById(id).populate("userId", "email phone");

        if (!contactRequest) return sendRes(res, 404, false, "Contact request not found");

        return sendRes(res, 200, true, "Contact request fetched successfully", contactRequest);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

export const handleAdminUpdateContactUs = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, adminReply } = req.body || {};

        const contactRequest = await ContactUs.findById(id);

        if (!contactRequest) return sendRes(res, 404, false, "Contact request not found");

        if (status) {
            const allowedStatuses = ["pending", "in_progress", "resolved", "closed"];

            if (!allowedStatuses.includes(status)) {
                return sendRes(res, 400, false, "Invalid status");
            }

            contactRequest.status = status;

            if (status === "resolved") {
                contactRequest.resolvedAt = new Date();
            } else {
                contactRequest.resolvedAt = null;
            }
        }

        if (adminReply !== undefined) {
            contactRequest.adminReply = adminReply.trim();
        }

        await contactRequest.save();

        return sendRes(res, 200, true, "Contact request updated successfully", contactRequest);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

export const handleAdminUpdateReportIncident = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, adminReply } = req.body || {};

        if (!status && adminReply === undefined) {
            return sendRes(res, 400, false, "Nothing to update");
        }

        const allowedStatuses = ["pending", "in_progress", "resolved", "closed"];

        if (status && !allowedStatuses.includes(status)) {
            return sendRes(res, 400, false, "Invalid status");
        }

        const report = await ReportIncident.findById(id);

        if (!report) return sendRes(res, 404, false, "Report not found");

        if (status) {
            report.status = status;
            report.resolvedAt = status === "resolved" ? new Date() : null;
        }

        if (adminReply !== undefined) {
            report.adminReply = adminReply.trim();
        }

        await report.save();

        return sendRes(res, 200, true, "Report updated successfully", report);
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};