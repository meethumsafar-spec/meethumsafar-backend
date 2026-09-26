import Interaction from "../models/Interaction.js";
import Match from "../models/Match.js";
import ChatThread from "../models/chatThread.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";

// Create match and chat thread
const createMatchAndChatThread = async (userId, targetUserId) => {
    const [userOneId, userTwoId] = [userId.toString(), targetUserId.toString()].sort();

    const match = await Match.findOneAndUpdate(
        { userOneId, userTwoId },
        { $setOnInsert: { userOneId, userTwoId, matchedAt: new Date() }, $set: { status: "active", unmatchedAt: null } },
        { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );

    const chatThread = await ChatThread.findOneAndUpdate(
        { matchId: match._id },
        { $setOnInsert: { matchId: match._id, participants: [userOneId, userTwoId], status: "active" } },
        { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );

    return { match, chatThread };
};

// Handle like
export const handleLike = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { targetUserId } = req.body || {};

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!targetUserId) return sendRes(res, 400, false, "Target user ID is required");
        if (id.toString() === targetUserId.toString()) return sendRes(res, 400, false, "You cannot like yourself");

        const interaction = await Interaction.findOneAndUpdate(
            { fromUserId: id, toUserId: targetUserId },
            { $set: { type: "like" } },
            { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        const reverseInteraction = await Interaction.findOne({ fromUserId: targetUserId, toUserId: id, type: { $in: ["like", "superlike"] } });

        if (!reverseInteraction) return sendRes(res, 200, true, "Like sent successfully", { interaction, matched: false });

        const { match, chatThread } = await createMatchAndChatThread(id, targetUserId);

        logger.info({ userId: id.toString(), targetUserId: targetUserId.toString(), matchId: match._id.toString(), chatThreadId: chatThread._id.toString() }, "Like created a match");

        return sendRes(res, 200, true, "It's a match!", { interaction, matched: true, match, chatThread });
    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to process like");
        return sendRes(res, 500, false, "Internal server error");
    }
};

// Handle reject
export const handleReject = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { targetUserId } = req.body || {};

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!targetUserId) return sendRes(res, 400, false, "Target user ID is required");
        if (id.toString() === targetUserId.toString()) return sendRes(res, 400, false, "You cannot reject yourself");

        const interaction = await Interaction.findOneAndUpdate(
            { fromUserId: id, toUserId: targetUserId },
            { $set: { type: "reject" } },
            { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        return sendRes(res, 200, true, "Profile rejected successfully", { interaction, matched: false });
    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to process reject");
        return sendRes(res, 500, false, "Internal server error");
    }
};

// Handle superlike
export const handleSuperlike = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { targetUserId } = req.body || {};

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!targetUserId) return sendRes(res, 400, false, "Target user ID is required");
        if (id.toString() === targetUserId.toString()) return sendRes(res, 400, false, "You cannot superlike yourself");

        const interaction = await Interaction.findOneAndUpdate(
            { fromUserId: id, toUserId: targetUserId },
            { $set: { type: "superlike" } },
            { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        const reverseInteraction = await Interaction.findOne({ fromUserId: targetUserId, toUserId: id, type: { $in: ["like", "superlike"] } });

        if (!reverseInteraction) return sendRes(res, 200, true, "Superlike sent successfully", { interaction, matched: false });

        const { match, chatThread } = await createMatchAndChatThread(id, targetUserId);

        logger.info({ userId: id.toString(), targetUserId: targetUserId.toString(), matchId: match._id.toString(), chatThreadId: chatThread._id.toString() }, "Superlike created a match");

        return sendRes(res, 200, true, "It's a match!", { interaction, matched: true, match, chatThread });
    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to process superlike");
        return sendRes(res, 500, false, "Internal server error");
    }
};