import Chat from "../models/Chat.js";
import ChatThread from "../models/chatThread.js";
import Profile from "../models/profileSchema.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";

// Get authenticated user's profile
const getMyProfile = async (userId) => {
    return Profile.findOne({ userId }).select("_id").lean();
};

// Check whether profile belongs to chat thread
const isThreadParticipant = (thread, profileId) => {
    return thread.participants.some((participant) => participant.toString() === profileId.toString());
};

// Send message
export const handleSendMessage = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { threadId, message, type = "text", mediaUrl = null } = req.body || {};

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!threadId) return sendRes(res, 400, false, "Thread ID is required");
        if (!message && !mediaUrl) return sendRes(res, 400, false, "Message or media is required");
        if (!["text", "image", "video", "audio", "file"].includes(type)) return sendRes(res, 400, false, "Invalid message type");

        const profile = await getMyProfile(id);

        if (!profile) return sendRes(res, 404, false, "Profile not found");

        const thread = await ChatThread.findById(threadId).select("_id participants status");

        if (!thread) return sendRes(res, 404, false, "Chat thread not found");
        if (!isThreadParticipant(thread, profile._id)) return sendRes(res, 403, false, "You are not a participant of this chat");
        if (thread.status !== "active") return sendRes(res, 400, false, "This chat is not active");

        let chat = await Chat.findOne({ threadId });

        if (!chat) {
            chat = await Chat.create({
                threadId,
                messages: [],
                status: "active",
            });
        }

        const newMessage = {
            senderProfileId: profile._id,
            message: message || null,
            type,
            mediaUrl,
            isRead: false,
        };

        chat.messages.push(newMessage);

        chat.lastMessage = type === "text" ? message : `Sent ${type}`;
        chat.lastMessageAt = new Date();

        await chat.save();

        const createdMessage = chat.messages[chat.messages.length - 1];

        return sendRes(res, 201, true, "Message sent successfully", {
            message: createdMessage,
        });
    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to send message");
        return sendRes(res, 500, false, "Internal server error");
    }
};

// Get chat messages
export const handleGetMessages = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { threadId } = req.params;

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!threadId) return sendRes(res, 400, false, "Thread ID is required");

        const profile = await getMyProfile(id);

        if (!profile) return sendRes(res, 404, false, "Profile not found");

        const thread = await ChatThread.findById(threadId).select("_id participants status");

        if (!thread) return sendRes(res, 404, false, "Chat thread not found");
        if (!isThreadParticipant(thread, profile._id)) return sendRes(res, 403, false, "You are not a participant of this chat");

        const chat = await Chat.findOne({ threadId }).lean();

        if (!chat) return sendRes(res, 200, true, "Messages fetched successfully", { messages: [] });

        return sendRes(res, 200, true, "Messages fetched successfully", {
            messages: chat.messages,
            lastMessage: chat.lastMessage,
            lastMessageAt: chat.lastMessageAt,
        });
    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to get messages");
        return sendRes(res, 500, false, "Internal server error");
    }
};

// Mark messages as read
export const handleMarkMessagesRead = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { threadId } = req.params;

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!threadId) return sendRes(res, 400, false, "Thread ID is required");

        const profile = await getMyProfile(id);

        if (!profile) return sendRes(res, 404, false, "Profile not found");

        const thread = await ChatThread.findById(threadId).select("_id participants");

        if (!thread) return sendRes(res, 404, false, "Chat thread not found");
        if (!isThreadParticipant(thread, profile._id)) return sendRes(res, 403, false, "You are not a participant of this chat");

        const chat = await Chat.findOne({ threadId });

        if (!chat) return sendRes(res, 404, false, "Chat not found");

        const readAt = new Date();

        chat.messages.forEach((item) => {
            if (item.senderProfileId.toString() !== profile._id.toString() && !item.isRead) {
                item.isRead = true;
                item.readAt = readAt;
            }
        });

        await chat.save();

        return sendRes(res, 200, true, "Messages marked as read");
    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to mark messages as read");
        return sendRes(res, 500, false, "Internal server error");
    }
};

// Report message
export const handleReportMessage = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { threadId, messageId } = req.params;
        const { title, description } = req.body || {};

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!threadId) return sendRes(res, 400, false, "Thread ID is required");
        if (!messageId) return sendRes(res, 400, false, "Message ID is required");
        if (!title?.trim()) return sendRes(res, 400, false, "Report title is required");
        if (!description?.trim()) return sendRes(res, 400, false, "Report description is required");

        const profile = await getMyProfile(id);

        if (!profile) return sendRes(res, 404, false, "Profile not found");

        const thread = await ChatThread.findById(threadId).select("_id participants");

        if (!thread) return sendRes(res, 404, false, "Chat thread not found");
        if (!isThreadParticipant(thread, profile._id)) return sendRes(res, 403, false, "You are not a participant of this chat");

        const chat = await Chat.findOne({ threadId });

        if (!chat) return sendRes(res, 404, false, "Chat not found");

        const message = chat.messages.id(messageId);

        if (!message) return sendRes(res, 404, false, "Message not found");

        if (message.senderProfileId.toString() === profile._id.toString()) {
            return sendRes(res, 400, false, "You cannot report your own message");
        }

        const alreadyReported = message.reports.some((report) => report.reportedByProfileId.toString() === profile._id.toString());

        if (alreadyReported) return sendRes(res, 400, false, "You have already reported this message");

        message.reports.push({
            reportedByProfileId: profile._id,
            title: title.trim(),
            description: description.trim(),
        });

        await chat.save();

        const report = message.reports[message.reports.length - 1];

        logger.info({ profileId: profile._id.toString(), threadId, messageId, reportId: report._id.toString() }, "Message reported successfully");

        return sendRes(res, 201, true, "Message reported successfully", {
            report,
        });
    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to report message");
        return sendRes(res, 500, false, "Internal server error");
    }
};