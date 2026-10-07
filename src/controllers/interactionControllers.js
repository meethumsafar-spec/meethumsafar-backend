import Profile from "../models/profileSchema.js";
import Interaction from "../models/Interaction.js";
import Match from "../models/Match.js";
import ChatThread from "../models/chatThread.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";
import { handleCreateNotification } from "./notificationController.js";
import { NOTIFICATION_TYPES, sendNewMatch_Event, sendNotification } from "../sockets/sendNotification.js";

// Create match and chat thread using Profile IDs
const createMatchAndChatThread = async (profileId, targetProfileId) => {
    const [userOneId, userTwoId] = [profileId.toString(), targetProfileId.toString()].sort();

    const match = await Match.findOneAndUpdate(
        { userOneId, userTwoId },
        { 
            $setOnInsert: { userOneId, userTwoId, matchedAt: new Date() }, 
            $set: { status: "active", unmatchedAt: null } 
        },
        { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );

    const chatThread = await ChatThread.findOneAndUpdate(
        { matchId: match._id },
        { 
            $setOnInsert: { matchId: match._id, participants: [userOneId, userTwoId], status: "active" } 
        },
        { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );

    return { match, chatThread };
};

// Handle like
export const handleLike = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { targetProfileId, targetUserId } = req.body || {};
        const profileIdParam = targetProfileId || targetUserId;

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!profileIdParam) return sendRes(res, 400, false, "Target profile ID is required");

        const profile = await Profile.findOne({ userId: id }).select("_id");
        if (!profile) return sendRes(res, 404, false, "Profile not found");

        if (profile._id.toString() === profileIdParam.toString()) {
            return sendRes(res, 400, false, "You cannot like yourself");
        }

        const interaction = await Interaction.findOneAndUpdate(
            { fromUserId: profile._id, toUserId: profileIdParam },
            { $set: { type: "like" } },
            { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        const reverseInteraction = await Interaction.findOne({ 
            fromUserId: profileIdParam, 
            toUserId: profile._id, 
            type: { $in: ["like", "superlike"] } 
        });

        if (!reverseInteraction) {
            // Send notification
            setImmediate(async () => {
                const notification = await handleCreateNotification({
                    type: NOTIFICATION_TYPES.LIKE,
                    sender: profile._id,
                    recipient: profileIdParam,
                });
        
                await sendNotification({
                    req,
                    type: NOTIFICATION_TYPES.LIKE,
                    title: notification.title,
                    body: notification.body,
                    userId: profileIdParam,
                    referenceId: notification.referenceId,
                });
    
            },0);
            return sendRes(res, 200, true, "Like sent successfully", { interaction, matched: false });
        }

        const { match, chatThread } = await createMatchAndChatThread(profile._id, profileIdParam);

        // Send notification
        setImmediate(async () => {
            const notification = await handleCreateNotification({
                type: NOTIFICATION_TYPES.MATCH,
                sender: profile._id,
                recipient: profileIdParam,
                referenceId: match._id,
            });
    
            await sendNotification({
                req,
                type: NOTIFICATION_TYPES.MATCH,
                title: notification.title,
                body: notification.body,
                userId: profileIdParam,
                referenceId: notification.referenceId,
            });
            
            await sendNewMatch_Event({
                req,
                userId: profileIdParam,
                matchId: match._id.toString(),
                chatThreadId: chatThread._id.toString(),
            });

        },0);

        logger.info(
            { 
                profileId: profile._id.toString(), 
                targetProfileId: profileIdParam.toString(), 
                matchId: match._id.toString(), 
                chatThreadId: chatThread._id.toString() 
            }, 
            "Like created a match"
        );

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
        const { targetProfileId, targetUserId } = req.body || {};
        const profileIdParam = targetProfileId || targetUserId;

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!profileIdParam) return sendRes(res, 400, false, "Target profile ID is required");

        const profile = await Profile.findOne({ userId: id }).select("_id");
        if (!profile) return sendRes(res, 404, false, "Profile not found");

        if (profile._id.toString() === profileIdParam.toString()) {
            return sendRes(res, 400, false, "You cannot reject yourself");
        }

        const interaction = await Interaction.findOneAndUpdate(
            { fromUserId: profile._id, toUserId: profileIdParam },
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
        const { targetProfileId, targetUserId } = req.body || {};
        const profileIdParam = targetProfileId || targetUserId;

        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!profileIdParam) return sendRes(res, 400, false, "Target profile ID is required");

        const profile = await Profile.findOne({ userId: id }).select("_id");
        if (!profile) return sendRes(res, 404, false, "Profile not found");

        if (profile._id.toString() === profileIdParam.toString()) {
            return sendRes(res, 400, false, "You cannot superlike yourself");
        }

        const interaction = await Interaction.findOneAndUpdate(
            { fromUserId: profile._id, toUserId: profileIdParam },
            { $set: { type: "superlike" } },
            { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        const reverseInteraction = await Interaction.findOne({ 
            fromUserId: profileIdParam, 
            toUserId: profile._id, 
            type: { $in: ["like", "superlike"] } 
        });

        
        if (!reverseInteraction) {
            // Send notification
            setImmediate(async () => {
                const notification = await handleCreateNotification({
                    type: NOTIFICATION_TYPES.SUPER_LIKE,
                    sender: profile._id,
                    recipient: profileIdParam,
                });
        
                await sendNotification({
                    req,
                    type: NOTIFICATION_TYPES.SUPER_LIKE,
                    title: notification.title,
                    body: notification.body,
                    userId: profileIdParam,
                    referenceId: notification.referenceId,
                });

            },0);
            return sendRes(res, 200, true, "Superlike sent successfully", { interaction, matched: false });
        }

        const { match, chatThread } = await createMatchAndChatThread(profile._id, profileIdParam);

        // Send notification
        setImmediate(async () => {
            const notification = await handleCreateNotification({
                type: NOTIFICATION_TYPES.MATCH,
                sender: profile._id,
                recipient: profileIdParam,
                referenceId: match._id,
            });
    
            await sendNotification({
                req,
                type: NOTIFICATION_TYPES.MATCH,
                title: notification.title,
                body: notification.body,
                userId: profileIdParam,
                referenceId: notification.referenceId,
            });

            await sendNewMatch_Event({
                req,
                userId: profileIdParam,
                matchId: match._id.toString(),
                chatThreadId: chatThread._id.toString(),
            });

        },0);

        logger.info(
            { 
                profileId: profile._id.toString(), 
                targetProfileId: profileIdParam.toString(), 
                matchId: match._id.toString(), 
                chatThreadId: chatThread._id.toString() 
            }, 
            "Superlike created a match"
        );

        return sendRes(res, 200, true, "It's a match!", { interaction, matched: true, match, chatThread });
    } catch (error) {
        logger.error({ error: error.message, stack: error.stack }, "Failed to process superlike");
        return sendRes(res, 500, false, "Internal server error");
    }
};