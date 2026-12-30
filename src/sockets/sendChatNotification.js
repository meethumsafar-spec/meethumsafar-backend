import { getIOFromReq } from "../utils/getIoFromReq.js";
import logger from "../utils/logger.js";
import Profile from "../models/profileSchema.js";
import { getPresignedUrl, getProfileImageUrls } from "../services/s3_Service.js";
import { calculateAge } from "../utils/helper.js";

export const sendChatNotification = async ({ req = null, userId = null, chatThreadId = null, message = null }) => {
    try {
        if (!req || !req?.user?.id) {
            logger.warn("sendChatNotification: Request object is required");
            return false;
        }
        if (!userId || !chatThreadId) {
            logger.warn("sendChatNotification: User ID and Chat Thread ID are required");
            return false;
        }

        const profile = await Profile.findOne({ userId: req?.user?.id });
        if (!profile) {
            logger.warn("sendChatNotification: Profile not found");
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
            logger.warn("sendChatNotification: Socket.IO instance not found");
            return false;
        }
        io.to(userId?.toString()).emit("newChat", {
            id: profile._id.toString(),
            fullName: profile?.fullName || "",
            avatar,
            age: calculateAge(profile.dob),
            profileVerified: profile.profileVerified,
            chatThreadId,
            message: message,
        });
        console.log("Chat notification sent successfully", userId, chatThreadId);
        return true;
    } catch (error) {
        logger.error("sendChatNotification: Error sending chat notification", error);
        return false;
    }
};

export const sendEditMessageEvent = async ({ req = null, userId = null, chatThreadId = null, message = null }) => {
    try {
        if (!req || !req?.user?.id) {
            logger.warn("sendEditMessageEvent: Request object is required");
            return false;
        }
        if (!userId || !chatThreadId) {
            logger.warn("sendEditMessageEvent: User ID and Chat Thread ID are required");
            return false;
        }

        const profile = await Profile.findOne({ userId: req?.user?.id });
        if (!profile) {
            logger.warn("sendEditMessageEvent: Profile not found");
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
            logger.warn("sendEditMessageEvent: Socket.IO instance not found");
            return false;
        }
        io.to(userId?.toString()).emit("editMessage", {
            id: profile._id.toString(),
            fullName: profile?.fullName || "",
            avatar,
            age: calculateAge(profile.dob),
            profileVerified: profile.profileVerified,
            chatThreadId,
            message: message,
        });
        console.log("Chat notification sent successfully", userId, chatThreadId);
        return true;
    } catch (error) {
        logger.error("sendEditMessageEvent: Error sending chat notification", error);
        return false;
    }
};
