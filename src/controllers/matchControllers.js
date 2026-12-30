import Profile from "../models/profileSchema.js";
import ChatThread from "../models/chatThread.js";
import Chat from "../models/Chat.js";
import Match from "../models/Match.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";
import { getPresignedUrl, getProfileImageUrls } from "../services/s3_Service.js";

const getLatestChatThreadId = async (matchId) => {
    const chatThread = await ChatThread.findOne({ matchId }).sort({ createdAt: -1 }).lean();
    return chatThread?._id;
}

export const getMatches = async (req, res) => {
    try {
        const { id } = req.user || {};
        if (!id) return sendRes(res, 401, false, "Authentication required");

        const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 50);
        const { cursor } = req.query;
        const profile = await Profile.findOne({ userId: id }).select("_id").lean();
        if (!profile) return sendRes(res, 404, false, "Profile not found");

        const matchQuery = {
            status: "active",
            $or: [{ userOneId: profile._id }, { userTwoId: profile._id }],
        };

        if (cursor) {
            if (!/^[0-9a-fA-F]{24}$/.test(cursor)) return sendRes(res, 400, false, "Invalid cursor");
            matchQuery._id = { $lt: cursor };
        }

        const matches = await Match.find(matchQuery).sort({ _id: -1 }).limit(limit + 1).populate("userOneId", "_id userId fullName images imageVariants profileVerified gender dob").populate("userTwoId", "_id userId fullName images imageVariants profileVerified gender dob").lean();
        const hasMore = matches.length > limit;
        const results = hasMore ? matches.slice(0, limit) : matches;

        // One query retrieves thread IDs for the entire page rather than one per match.
        const threads = await ChatThread.find({ matchId: { $in: results.map((match) => match._id) } })
            .select("_id matchId")
            .lean();
        const threadByMatch = new Map(threads.map((thread) => [String(thread.matchId), thread._id]));

        const formattedMatches = await Promise.all(results.map(async (match) => {
            const userOne = match.userOneId;
            const userTwo = match.userTwoId;
            const [userOneImage] = userOne?.images?.[0]
                ? await getProfileImageUrls({ keys: [userOne.images[0]], imageVariants: userOne.imageVariants || [] })
                : [];
            const [userTwoImage] = userTwo?.images?.[0]
                ? await getProfileImageUrls({ keys: [userTwo.images[0]], imageVariants: userTwo.imageVariants || [] })
                : [];
            const userOneAvatar = userOneImage?.cardUrl || userOneImage?.url || null;
            const userTwoAvatar = userTwoImage?.cardUrl || userTwoImage?.url || null;
            // Legacy original-only avatar lookup retained for rollback/reference.
            // const userOneAvatar = userOne?.images?.[0] ? await getPresignedUrl({ key: userOne.images[0] }) : null;
            // const userTwoAvatar = userTwo?.images?.[0] ? await getPresignedUrl({ key: userTwo.images[0] }) : null;

            return {
                ...match,
                chatThreadId: threadByMatch.get(String(match._id)) || null,
                userOneId: { ...userOne, images: null, avatar: userOneAvatar },
                userTwoId: { ...userTwo, images: null, avatar: userTwoAvatar },
            };
        }));

        const nextCursor = hasMore ? results[results.length - 1]._id.toString() : null;

        return sendRes(res, 200, true, "Matches fetched successfully", { matches: formattedMatches, matchesCount: formattedMatches.length, nextCursor, hasMore });
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

export const unmatch = async (req, res) => {
    try {
        const { id } = req.user || {};
        const { matchId } = req.params;
        if (!id) return sendRes(res, 401, false, "Authentication required");
        if (!matchId) return sendRes(res, 400, false, "Match ID is required");

        const profile = await Profile.findOne({ userId: id }).select("_id").lean();
        if (!profile) return sendRes(res, 404, false, "Profile not found");

        const match = await Match.findOne({ _id: matchId, status: "active", $or: [{ userOneId: profile._id }, { userTwoId: profile._id }] });
        if (!match) return sendRes(res, 404, false, "Active match not found");

        match.status = "unmatched";
        match.unmatchedAt = new Date();
        await match.save();

        // Close the conversation when its match is ended so old thread IDs
        // cannot continue to authorize message mutations.
        const thread = await ChatThread.findOneAndUpdate(
            { matchId: match._id, status: "active" },
            { $set: { status: "closed" } },
            { returnDocument: "after" },
        ).select("_id").lean();
        if (thread) {
            await Chat.updateMany(
                { threadId: thread._id, status: "active" },
                { $set: { status: "closed" } },
            );
        }

        return sendRes(res, 200, true, "Unmatched successfully", { matchId: match._id, status: match.status, unmatchedAt: match.unmatchedAt });
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};
