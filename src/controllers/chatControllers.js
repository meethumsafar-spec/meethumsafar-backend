import mongoose from "mongoose";
import Chat from "../models/Chat.js";
import ChatMessage from "../models/ChatMessage.js";
import ChatThread from "../models/chatThread.js";
import Match from "../models/Match.js";
import Profile from "../models/profileSchema.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";
import { getPresignedUrl, getPresignedUrls, getProfileImageUrls, uploadMultipleFiles } from "../services/s3_Service.js";
import { sendChatNotification, sendEditMessageEvent } from "../sockets/sendChatNotification.js";
import { enqueueOutboxEvent } from "../services/outbox.js";

// Get authenticated user's profile
const getMyProfile = async (userId) => {
    return Profile.findOne({ userId }).select("_id").lean();
};

// Check whether profile belongs to chat thread
const isThreadParticipant = (thread, profileId) => {
    return thread.participants.some((participant) => participant.toString() === profileId.toString());
};

const getChatByThreadId = async (threadId, needMessagesCount = false) => {
    const select = needMessagesCount
        ? "_id messages"
        : "_id lastMessage lastMessageAt status";

    const chat = await Chat.findOne({ threadId })
        .sort({ createdAt: -1 }) // always the newest chat document
        .select(select)
        .lean();

    if (!chat) return null;

    if (needMessagesCount) {
        return { _id: chat._id, messagesCount: chat.messages.length };
    }

    return chat;
};

export const handleGetChatThreads = async (req, res) => {
    try {
        const { id } = req.user || {};
        if (!id) return sendRes(res, 401, false, "Authentication required");

        const profile = await getMyProfile(id);
        if (!profile) return sendRes(res, 404, false, "Profile not found");

        // Mobile sends pagination in the POST body; also accept query params
        // for older clients that used the same route through URL parameters.
        const requestParams = req.body && typeof req.body === "object" ? req.body : {};
        const requestedLimit = req.query.limit ?? requestParams.limit;
        const limit = Math.min(parseInt(requestedLimit, 10) || 10, 50);
        const cursor = req.query.cursor ?? requestParams.cursor;

        const query = { participants: profile._id };

        if (cursor) {
            query._id = { $lt: cursor };
        }

        const threads = await ChatThread.aggregate([
            { $match: query },
            {
                $lookup: {
                    from: "matches",
                    localField: "matchId",
                    foreignField: "_id",
                    as: "match",
                },
            },
            { $unwind: "$match" },
            { $match: { "match.status": "active" } },
            { $sort: { _id: -1 } },
            { $limit: limit + 1 },
            {
                $project: {
                    _id: 1,
                    participants: 1,
                    status: 1,
                    updatedAt: 1,
                    lastMessage: 1,
                    lastMessageAt: 1,
                    matchId: {
                        _id: "$match._id",
                        status: "$match.status",
                    },
                },
            },
        ]);

        const hasNextPage = threads.length > limit;
        if (hasNextPage) threads.pop();

        const nextCursor = hasNextPage
            ? threads[threads.length - 1]?._id || null
            : null;

        // Batch related profile/chat reads so query count stays constant per page.
        const opponentIds = threads
            .map((thread) => thread.participants.find((participantId) =>
                participantId.toString() !== profile._id.toString()))
            .filter(Boolean);
        const opponentProfiles = await Profile.find({ _id: { $in: opponentIds } })
                .select("_id userId fullName images imageVariants profileVerified")
                .lean();
        const profileById = new Map(opponentProfiles.map((item) => [String(item._id), item]));

        const formattedThreads = await Promise.all(threads.map(async (thread) => {
            const opponent = thread.participants.find((participantId) =>
                participantId.toString() !== profile._id.toString());
            const opponentProfile = opponent && profileById.get(String(opponent));
            let avatar = null;
            if (opponentProfile?.images?.[0]) {
                const [image] = await getProfileImageUrls({
                    keys: [opponentProfile.images[0]],
                    imageVariants: opponentProfile.imageVariants || [],
                });
                avatar = image?.cardUrl || image?.url || null;
                // Legacy original-only avatar URL retained for rollback/reference.
                // avatar = await getPresignedUrl({ key: opponentProfile.images[0] });
            }

            return {
                _id: thread._id,
                status: thread.status,
                updatedAt: thread.updatedAt,
                matchId: thread.matchId,
                user: opponentProfile ? {
                    _id: opponentProfile._id,
                    userId: opponentProfile.userId,
                    fullName: opponentProfile.fullName,
                    profileVerified: opponentProfile.profileVerified,
                    avatar,
                } : null,
                lastMessage: thread.lastMessage || null,
                lastMessageAt: thread.lastMessageAt || null,
            };
        }));

        return sendRes(res, 200, true, "Chat threads fetched successfully", {
            threads: formattedThreads,
            pagination: {
                hasNextPage,
                nextCursor,
            },
        });
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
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
        if (type === "text" && (typeof message !== "string" || !message.trim() || message.length > 5000)) {
            return sendRes(res, 400, false, "Text message must contain 1 to 5000 characters");
        }

        const profile = await getMyProfile(id);

        if (!profile) return sendRes(res, 404, false, "Profile not found");
        if (mediaUrl && (typeof mediaUrl !== "string" || !mediaUrl.startsWith(`dating/chat/media/${id}/`))) {
            return sendRes(res, 400, false, "Invalid chat media key");
        }

        const thread = await ChatThread.findById(threadId).select("_id matchId participants status");

        if (!thread) return sendRes(res, 404, false, "Chat thread not found");
        if (!isThreadParticipant(thread, profile._id)) return sendRes(res, 403, false, "You are not a participant of this chat");
        if (thread.status !== "active") return sendRes(res, 400, false, "This chat is not active");
        // Match state is authoritative too; a stale active thread must not
        // restore messaging after an unmatch.
        const activeMatch = await Match.exists({ _id: thread.matchId, status: "active" });
        if (!activeMatch) return sendRes(res, 400, false, "This chat is not active");

        const newMessage = {
            threadId,
            senderProfileId: profile._id,
            message: message || null,
            type,
            mediaUrl,
            isRead: false,
        };

        // Messages live in their own indexed collection; Chat remains a small
        // per-thread summary. This removes document growth and first-send races.
        const createdMessage = await ChatMessage.create(newMessage);
        const preview = type === "text" ? message : `Sent ${type}`;
        const summaryUpdated = await ChatThread.updateOne(
            { _id: threadId, status: "active" },
            [{ $set: {
                lastMessage: {
                    $cond: [
                        { $gte: [createdMessage.createdAt, { $ifNull: ["$lastMessageAt", createdMessage.createdAt] }] },
                        preview,
                        "$lastMessage",
                    ],
                },
                lastMessageAt: {
                    $max: [{ $ifNull: ["$lastMessageAt", createdMessage.createdAt] }, createdMessage.createdAt],
                },
            } }],
        );
        if (!summaryUpdated.matchedCount) {
            await ChatMessage.deleteOne({ _id: createdMessage._id });
            return sendRes(res, 409, false, "Chat state changed. Please retry.");
        }

        let signUrl = null;
        if (createdMessage.mediaUrl) {
            try {
                signUrl = await getPresignedUrl({ key: createdMessage.mediaUrl });
            } catch (error) {
                logger.error({ error: error.message }, "Failed to sign message media URL");
            }
        }

        await enqueueOutboxEvent("chat.new", {
            senderProfileId: profile._id,
            recipientProfileId: thread.participants.find((participantId) => participantId.toString() !== profile._id.toString()),
            chatThreadId: threadId,
            message: {...createdMessage?.toObject(), mediaUrl: signUrl},
        });

        return sendRes(res, 201, true, "Message sent successfully", {
            message: createdMessage,
        });
    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to send message");
        return sendRes(res, 500, false, "Internal server error");
    }
};

export const handleEditMessage = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { messageId, threadId } = req.params || {};
        const { message } = req.body || {};

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!threadId) return sendRes(res, 400, false, "Thread ID is required");
        if (!messageId) return sendRes(res, 400, false, "Message ID is required");
        if (!message) return sendRes(res, 400, false, "Message is required");

        const profile = await getMyProfile(id);

        if (!profile) return sendRes(res, 404, false, "Profile not found");

        const thread = await ChatThread.findById(threadId).select("_id participants status");

        if (!thread) return sendRes(res, 404, false, "Chat thread not found");
        if (!isThreadParticipant(thread, profile._id)) return sendRes(res, 403, false, "You are not a participant of this chat");
        if (thread.status !== "active") return sendRes(res, 400, false, "This chat is not active");

        const targetMessage = await ChatMessage.findOne({ threadId, _id: messageId });
        if (!targetMessage) return sendRes(res, 404, false, "Message not found");

        // Ensure only the sender can edit
        if (targetMessage.senderProfileId.toString() !== profile._id.toString()) {
            return sendRes(res, 403, false, "You are not the sender of this message");
        }

        // Prevent editing deleted messages
        if (targetMessage.isDeleted) {
            return sendRes(res, 400, false, "Cannot edit a deleted message");
        }

        targetMessage.message = message;
        targetMessage.isEdited = true;
        
        // Former undefined-model save caused every valid edit to return 500.
        // await chat.save();
        await targetMessage.save();
        const editedPreview = targetMessage.type === "text"
            ? targetMessage.message
            : `Sent ${targetMessage.type}`;
        await ChatThread.updateOne(
            { _id: threadId, lastMessageAt: targetMessage.createdAt },
            { $set: { lastMessage: editedPreview } },
        );

        await enqueueOutboxEvent("chat.edit", {
            senderProfileId: profile._id,
            recipientProfileId: thread.participants.find((participantId) => participantId.toString() !== profile._id.toString()),
            chatThreadId: threadId,
            message: {...targetMessage?.toObject()},
        });

        return sendRes(res, 200, true, "Message edited successfully");

    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to edit message");
        return sendRes(res, 500, false, "Internal server error");
    }
};

export const handleDeleteMessage = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { threadId, messageId } = req.params || {};

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!threadId) return sendRes(res, 400, false, "Thread ID is required");
        if (!messageId) return sendRes(res, 400, false, "Message ID is required");

        const profile = await getMyProfile(id);

        if (!profile) return sendRes(res, 404, false, "Profile not found");

        const thread = await ChatThread.findById(threadId).select("_id participants status");

        if (!thread) return sendRes(res, 404, false, "Chat thread not found");
        if (!isThreadParticipant(thread, profile._id)) {
            return sendRes(res, 403, false, "You are not a participant of this chat");
        }
        if (thread.status !== "active") {
            return sendRes(res, 400, false, "This chat is not active");
        }

        const targetMessage = await ChatMessage.findOne({ threadId, _id: messageId });
        if (!targetMessage) return sendRes(res, 404, false, "Message not found");

        // Ensure only the sender can delete the message
        if (targetMessage.senderProfileId.toString() !== profile._id.toString()) {
            return sendRes(res, 403, false, "You are not the sender of this message");
        }

        // Check if already deleted
        if (targetMessage.isDeleted) {
            return sendRes(res, 400, false, "Message is already deleted");
        }

        // Soft delete the message and clear sensitive fields
        targetMessage.isDeleted = true;
        targetMessage.message = "This message was deleted";
        targetMessage.mediaUrl = null;
        // targetMessage.type = "text";

        // Former undefined-model save caused every valid delete to return 500.
        // await chat.save();
        await targetMessage.save();
        await ChatThread.updateOne(
            { _id: threadId, lastMessageAt: targetMessage.createdAt },
            { $set: { lastMessage: "This message was deleted" } },
        );

        await enqueueOutboxEvent("chat.edit", {
            senderProfileId: profile._id,
            recipientProfileId: thread.participants.find((participantId) => participantId.toString() !== profile._id.toString()),
            chatThreadId: threadId,
            message: {...targetMessage?.toObject()},
        });

        return sendRes(res, 200, true, "Message deleted successfully");

    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to delete message");
        return sendRes(res, 500, false, "Internal server error");
    }
};

// Get chat messages
export const handleGetMessages = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { threadId } = req.params;
        const { cursor, limit = 30 } = req.query;

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!threadId) return sendRes(res, 400, false, "Thread ID is required");

        const parsedLimit = Math.min(Math.max(Number(limit) || 30, 1), 50);

        const profile = await getMyProfile(id);

        if (!profile) return sendRes(res, 404, false, "Profile not found");

        const thread = await ChatThread.findById(threadId)
            .select("_id participants status");

        if (!thread) return sendRes(res, 404, false, "Chat thread not found");

        if (!isThreadParticipant(thread, profile._id)) {
            return sendRes(res, 403, false, "You are not a participant of this chat");
        }

        let cursorDate = null;
        let cursorId = null;
        if (cursor) {
            try {
                const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
                if (decoded?.createdAt && mongoose.Types.ObjectId.isValid(decoded.id)) {
                    cursorDate = new Date(decoded.createdAt);
                    cursorId = new mongoose.Types.ObjectId(decoded.id);
                }
            } catch {
                // Backward compatibility: older clients send an ISO timestamp.
            }
            if (!cursorDate) cursorDate = new Date(cursor);
            if (!Number.isFinite(cursorDate.getTime())) {
                return sendRes(res, 400, false, "Invalid cursor");
            }
        }
        const messageQuery = { threadId };
        if (cursorDate) {
            messageQuery.$or = cursorId
                ? [
                    { createdAt: { $lt: cursorDate } },
                    { createdAt: cursorDate, _id: { $lt: cursorId } },
                ]
                : [{ createdAt: { $lt: cursorDate } }];
        }
        const [descendingMessages, chat] = await Promise.all([
            ChatMessage.find(messageQuery).sort({ createdAt: -1, _id: -1 }).limit(parsedLimit + 1).lean(),
            // Current writes update ChatThread; the legacy Chat summary may be stale or absent.
            ChatThread.findById(threadId).select("lastMessage lastMessageAt").lean(),
        ]);
        const hasMore = descendingMessages.length > parsedLimit;
        const pageMessages = hasMore ? descendingMessages.slice(0, parsedLimit) : descendingMessages;
        const orderedMessages = pageMessages.reverse();

        // Process messages (handle deleted messages & sign active media URLs)
        const processedMessages = await Promise.all(
            orderedMessages.map(async (msg) => {
                const message = { ...msg };

                // If message is deleted, clear text and mediaUrl
                if (message.isDeleted) {
                    message.message = "";
                    message.mediaUrl = null;
                    message.type = "text";
                } 
                // Otherwise, sign media URL if it's not text
                else if (message.type !== "text" && message.mediaUrl) {
                    try {
                        message.mediaUrl = await getPresignedUrl({ key: message.mediaUrl });
                    } catch (err) {
                        logger.error({ error: err.message }, "Failed to sign media URL");
                    }
                }

                return message;
            })
        );

        const oldest = descendingMessages.length > parsedLimit ? descendingMessages[parsedLimit - 1] : null;
        const nextCursor = hasMore && oldest
            ? Buffer.from(JSON.stringify({ createdAt: oldest.createdAt, id: oldest._id.toString() })).toString("base64url")
            : null;

        return sendRes(res, 200, true, "Messages fetched successfully", {
            messages: processedMessages,
            nextCursor,
            hasMore,
            lastMessage: chat?.lastMessage || null,
            lastMessageAt: chat?.lastMessageAt || null,
        });
    } catch (error) {
        logger.error(
            { error: error.message, stack: error.stack },
            "Failed to get messages"
        );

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

        const readAt = new Date();
        await ChatMessage.updateMany(
            { threadId, senderProfileId: { $ne: profile._id }, isRead: false },
            { $set: { isRead: true, readAt } },
        );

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

        const message = await ChatMessage.findOne({ threadId, _id: messageId });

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

        await message.save();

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

export const handleUploadMediaImage = async (req, res) => {
    try {
        const { id } = req.user || {};
        const newFiles = req.files || [];

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!newFiles.length) return sendRes(res, 400, false, "Image is required");

        // Max 1-2 images can be uploaded
        if (newFiles.length > 2) return sendRes(res, 400, false, "Maximum 2 images can be uploaded");

        // The upload middleware caps each buffered image at 5 MiB.
        const allowedMimeTypes = ['image/jpeg', 'image/jpg', 'image/png'];
        const maxFileSize = 5 * 1024 * 1024;

        for (const file of newFiles) {
            if (!allowedMimeTypes.includes(file.mimetype)) {
                return sendRes(res, 400, false, "Only PNG, JPG, and JPEG images are allowed");
            }
            if (file.size > maxFileSize) {
                return sendRes(res, 400, false, "Image size must not exceed 20MB");
            }
        }

        const newKeys = await uploadMultipleFiles({
            files: newFiles,
            folder: `dating/chat/media/${id}`,
        });

        const signUrls = await getPresignedUrls({ keys: newKeys });

        return sendRes(res, 200, true, "Image uploaded successfully", { signUrls });

    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to upload media image");
        return sendRes(res, 500, false, "Internal server error");
    }
};

export const handleUploadMediaAudio = async (req, res) => {
    try {
        const { id } = req.user || {};
        const newFiles = req.files || [];

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!newFiles.length) return sendRes(res, 400, false, "Audio file is required");

        // Max 1 audio file can be uploaded at a time (adjust limit if needed)
        if (newFiles.length > 1) return sendRes(res, 400, false, "Maximum 1 audio file can be uploaded");

        // The upload middleware caps each buffered audio file at 10 MiB.
        const allowedMimeTypes = [
            'audio/mpeg',     // .mp3
            'audio/mp4',      // .m4a
            'audio/aac',      // .aac
            'audio/wav',      // .wav
            'audio/ogg',      // .ogg
            'audio/webm',     // .webm
            'audio/x-m4a'     // alternative m4a
        ];
        const maxFileSize = 10 * 1024 * 1024;

        for (const file of newFiles) {
            if (!allowedMimeTypes.includes(file.mimetype)) {
                return sendRes(res, 400, false, "Only MP3, M4A, AAC, WAV, OGG, and WEBM audio files are allowed");
            }
            if (file.size > maxFileSize) {
                return sendRes(res, 400, false, "Audio file size must not exceed 50MB");
            }
        }

        const newKeys = await uploadMultipleFiles({
            files: newFiles,
            folder: `dating/chat/media/${id}`,
        });

        const signUrls = await getPresignedUrls({ keys: newKeys });

        return sendRes(res, 200, true, "Audio uploaded successfully", { signUrls });

    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to upload media audio");
        return sendRes(res, 500, false, "Internal server error");
    }
};
