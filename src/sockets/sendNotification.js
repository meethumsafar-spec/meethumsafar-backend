import { getIOFromReq } from "../utils/getIoFromReq.js";
import logger from "../utils/logger.js";
import Profile from "../models/profileSchema.js";
import { getPresignedUrl, getProfileImageUrls } from "../services/s3_Service.js";
import { calculateAge } from "../utils/helper.js";

const NOTIFICATION_TYPES = {
    LIKE: "LIKE",
    MATCH: "MATCH",
    SUPER_LIKE: "SUPER_LIKE",
    PROFILE_VIEW: "PROFILE_VIEW",
    MESSAGE: "MESSAGE",
    COMMENT: "COMMENT",
    FOLLOW: "FOLLOW",
    UNFOLLOW: "UNFOLLOW",
    BOOST: "BOOST",
    SYSTEM: "SYSTEM",
};
const sendNotification = async ({
    req,
    userId,
    type,
    title,
    body,
    referenceId = null,
    data = {},
}) => {
    try {
        if (!req) {
            logger.warn("sendNotification: Request object is required");
            return false;
        }
        if (!userId) {
            logger.warn("sendNotification: User ID is required");
            return false;
        }
        if (!type) {
            logger.warn("sendNotification: Notification type is required");
            return false;
        }
        const io = getIOFromReq(req);
        if (!io) {
            logger.warn("sendNotification: Socket.IO instance not found");
            return false;
        }
        const notification = {
            type,
            title: title || null,
            body: body || null,
            referenceId: referenceId || null,
            data,
        };
        io.to(userId.toString()).emit("notification", notification);
        return true;
    } catch (error) {
        logger.error(`sendNotification: ${error?.message}`);
        return false;
    }
};
export const sendMatchNotification = async ({
    req,
    userId,
    title = "It's a Match! 🎉",
    body = "You have a new match.",
    referenceId = null,
    data = {},
}) => {
    return sendNotification({
        req,
        userId,
        type: NOTIFICATION_TYPES.MATCH,
        title,
        body,
        referenceId,
        data,
    });
};
export const sendLikeNotification = async ({
    req,
    userId,
    title = "New Like!",
    body = "Someone liked your profile.",
    referenceId = null,
    data = {},
}) => {
    return sendNotification({
        req,
        userId,
        type: NOTIFICATION_TYPES.LIKE,
        title,
        body,
        referenceId,
        data,
    });
};
export const sendSuperLikeNotification = async ({
    req,
    userId,
    title = "Someone Super Liked You ⭐",
    body = "Someone sent you a Super Like.",
    referenceId = null,
    data = {},
}) => {
    return sendNotification({
        req,
        userId,
        type: NOTIFICATION_TYPES.SUPER_LIKE,
        title,
        body,
        referenceId,
        data,
    });
};
export const sendProfileViewNotification = async ({
    req,
    userId,
    title = "Someone Viewed Your Profile",
    body = "Someone viewed your profile.",
    referenceId = null,
    data = {},
}) => {
    return sendNotification({
        req,
        userId,
        type: NOTIFICATION_TYPES.PROFILE_VIEW,
        title,
        body,
        referenceId,
        data,
    });
};
export const sendMessageNotification = async ({
    req,
    userId,
    title = "New Message",
    body = "You received a new message.",
    referenceId = null,
    data = {},
}) => {
    return sendNotification({
        req,
        userId,
        type: NOTIFICATION_TYPES.MESSAGE,
        title,
        body,
        referenceId,
        data,
    });
};
export const sendCommentNotification = async ({
    req,
    userId,
    title = "New Comment",
    body = "Someone commented on your profile.",
    referenceId = null,
    data = {},
}) => {
    return sendNotification({
        req,
        userId,
        type: NOTIFICATION_TYPES.COMMENT,
        title,
        body,
        referenceId,
        data,
    });
};
export const sendFollowNotification = async ({
    req,
    userId,
    title = "New Follower",
    body = "Someone started following you.",
    referenceId = null,
    data = {},
}) => {
    return sendNotification({
        req,
        userId,
        type: NOTIFICATION_TYPES.FOLLOW,
        title,
        body,
        referenceId,
        data,
    });
};
export const sendUnfollowNotification = async ({
    req,
    userId,
    title = "Unfollowed",
    body = "Someone unfollowed you.",
    referenceId = null,
    data = {},
}) => {
    return sendNotification({
        req,
        userId,
        type: NOTIFICATION_TYPES.UNFOLLOW,
        title,
        body,
        referenceId,
        data,
    });
};
export const sendBoostNotification = async ({
    req,
    userId,
    title = "Profile Boosted 🚀",
    body = "Your profile boost is now active.",
    referenceId = null,
    data = {},
}) => {
    return sendNotification({
        req,
        userId,
        type: NOTIFICATION_TYPES.BOOST,
        title,
        body,
        referenceId,
        data,
    });
};
export const sendSystemNotification = async ({
    req,
    userId,
    title = "New Notification",
    body = "",
    referenceId = null,
    data = {},
}) => {
    return sendNotification({
        req,
        userId,
        type: NOTIFICATION_TYPES.SYSTEM,
        title,
        body,
        referenceId,
        data,
    });
};

export const sendNewMatch_Event = async ({ req = null, userId = null, matchId = null, chatThreadId = null }) => {
    try {
        if (!req || !req?.user?.id) {
            logger.warn("sendNotification: Request object is required");
            return false;
        }
        if (!userId || !matchId || !chatThreadId) {
            logger.warn("sendNotification: User ID and Match ID and Chat Thread ID are required");
            return false;
        }

        const profile = await Profile.findOne({ userId: req?.user?.id });
        if (!profile) {
            logger.warn("sendNotification: Profile not found");
            return false;
        }

        const [avatarImage] = profile.images?.[0]
            ? await getProfileImageUrls({ keys: [profile.images[0]], imageVariants: profile.imageVariants || [] })
            : [];
        const avatar = avatarImage?.cardUrl || avatarImage?.url || null;
        // Legacy original-only avatar URL retained for rollback/reference.
        // const avatar = await getPresignedUrl({ key: profile.images[0] });

        const io = getIOFromReq(req);
        if (!io) {
            logger.warn("sendNotification: Socket.IO instance not found");
            return false;
        }
        io.to(userId).emit("newMatch", {
            id: profile._id.toString(),
            fullName: profile?.fullName || "",
            avatar,
            age: calculateAge(profile.dob),
            profileVerified: profile.profileVerified,
            matchId,
            chatThreadId
        });
        return true;
    } catch (error) {
        logger.error(`sendNewMatch: ${error?.message}`);
        return false;
    }
};

export { NOTIFICATION_TYPES, sendNotification };
