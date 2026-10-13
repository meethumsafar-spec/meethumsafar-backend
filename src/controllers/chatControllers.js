import Chat from "../models/Chat.js";
import ChatThread from "../models/chatThread.js";
import Profile from "../models/profileSchema.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";
import { getPresignedUrl, getPresignedUrls, uploadMultipleFiles } from "../services/s3_Service.js";
import { sendChatNotification, sendEditMessageEvent } from "../sockets/sendChatNotification.js";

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

        const limit = Math.min(parseInt(req.query.limit, 10) || 10, 50);
        const { cursor } = req.query;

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

        const formattedThreads = await Promise.all(
            threads.map(async (thread) => {
                const opponent = thread.participants.find(
                    (participantId) =>
                        participantId.toString() !== profile._id.toString()
                );

                if (!opponent) {
                    return {
                        _id: thread._id,
                        status: thread.status,
                        updatedAt: thread.updatedAt,
                        user: null,
                        lastMessage: null,
                        lastMessageAt: null,
                    };
                }

                const opponentProfile = await Profile.findById(opponent)
                    .select("_id userId fullName images profileVerified")
                    .lean();

                if (!opponentProfile) {
                    return {
                        _id: thread._id,
                        status: thread.status,
                        updatedAt: thread.updatedAt,
                        user: null,
                        lastMessage: null,
                        lastMessageAt: null,
                    };
                }

                const [avatar, latestChat] = await Promise.all([
                    opponentProfile.images?.[0]
                        ? getPresignedUrl({ key: opponentProfile.images[0] })
                        : null,
                    getChatByThreadId(thread._id.toString()),
                ]);

                return {
                    _id: thread._id,
                    status: thread.status,
                    updatedAt: thread.updatedAt,
                    matchId: thread.matchId,
                    user: {
                        _id: opponentProfile._id,
                        userId: opponentProfile.userId,
                        fullName: opponentProfile.fullName,
                        profileVerified: opponentProfile.profileVerified,
                        avatar,
                    },
                    lastMessage: latestChat?.lastMessage || null,
                    lastMessageAt: latestChat?.lastMessageAt || null,
                };
            })
        );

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

        const signUrl = createdMessage.mediaUrl ? await getPresignedUrl({ key: createdMessage.mediaUrl }) : null;

        setImmediate(async () => {
            await sendChatNotification({
                req,
                userId: thread.participants.find((participantId) => participantId.toString() !== profile._id.toString()),
                chatThreadId: threadId,
                message: {...createdMessage?.toObject(), mediaUrl: signUrl},
            })
        },0);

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

        const chat = await Chat.findOne({ threadId });

        if (!chat) return sendRes(res, 404, false, "Chat not found");

        const messageIndex = chat.messages.findIndex((msg) => msg._id.toString() === messageId);

        if (messageIndex === -1) return sendRes(res, 404, false, "Message not found");

        const targetMessage = chat.messages[messageIndex];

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
        
        await chat.save();

        setImmediate(async () => {
           await sendEditMessageEvent({
               req,
               userId: thread.participants.find((participantId) => participantId.toString() !== profile._id.toString()),
               chatThreadId: threadId,
               message: {...targetMessage?.toObject()},
           }); 
        },0)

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

        const chat = await Chat.findOne({ threadId });

        if (!chat) return sendRes(res, 404, false, "Chat not found");

        const messageIndex = chat.messages.findIndex((msg) => msg._id.toString() === messageId);

        if (messageIndex === -1) return sendRes(res, 404, false, "Message not found");

        const targetMessage = chat.messages[messageIndex];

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

        await chat.save();

        setImmediate(async () => {
           await sendEditMessageEvent({
               req,
               userId: thread.participants.find((participantId) => participantId.toString() !== profile._id.toString()),
               chatThreadId: threadId,
               message: {...targetMessage?.toObject()},
           }); 
        },0)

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

        const chat = await Chat.findOne({ threadId })
            .select("messages lastMessage lastMessageAt")
            .lean();

        if (!chat) {
            return sendRes(res, 200, true, "Messages fetched successfully", {
                messages: [],
                nextCursor: null,
                hasMore: false,
                lastMessage: null,
                lastMessageAt: null,
            });
        }

        let messages = chat.messages || [];

        if (cursor) {
            const cursorDate = new Date(cursor);

            if (Number.isNaN(cursorDate.getTime())) {
                return sendRes(res, 400, false, "Invalid cursor");
            }

            messages = messages.filter(
                (message) => new Date(message.createdAt) < cursorDate
            );
        }

        const hasMore = messages.length > parsedLimit;

        const selectedMessages = hasMore
            ? messages.slice(-parsedLimit)
            : messages;

        const orderedMessages = [...selectedMessages].sort(
            (a, b) => new Date(a.createdAt) - new Date(b.createdAt)
        );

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

        const nextCursor = hasMore && processedMessages.length
            ? processedMessages[0].createdAt
            : null;

        return sendRes(res, 200, true, "Messages fetched successfully", {
            messages: processedMessages,
            nextCursor,
            hasMore,
            lastMessage: chat.lastMessage,
            lastMessageAt: chat.lastMessageAt,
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

export const handleUploadMediaImage = async (req, res) => {
    try {
        const { id } = req.user || {};
        const newFiles = req.files || [];

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!newFiles.length) return sendRes(res, 400, false, "Image is required");

        // Max 1-2 images can be uploaded
        if (newFiles.length > 2) return sendRes(res, 400, false, "Maximum 2 images can be uploaded");

        // Allowed formats and size limit (20MB in bytes)
        const allowedMimeTypes = ['image/jpeg', 'image/jpg', 'image/png'];
        const maxFileSize = 20 * 1024 * 1024; // 20MB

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

        // Allowed audio formats and size limit (e.g., 50MB in bytes)
        const allowedMimeTypes = [
            'audio/mpeg',     // .mp3
            'audio/mp4',      // .m4a
            'audio/aac',      // .aac
            'audio/wav',      // .wav
            'audio/ogg',      // .ogg
            'audio/webm',     // .webm
            'audio/x-m4a'     // alternative m4a
        ];
        const maxFileSize = 50 * 1024 * 1024; // 50MB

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