import Profile from "../models/profileSchema.js";
import Notification, { NotificationTypes } from "../models/Notification.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";
import { getPresignedUrl } from "../services/s3_Service.js";
import { getTimeAgo } from "../utils/helper.js";

/**
 * Helper to get the Profile ID from req.user.id
 */
const getProfileIdFromUser = async (userId) => {
    // Adjust '{ user: userId }' if your Profile schema references the user account 
    // by a different field name, e.g., { userId: userId } or { account: userId }
    const profile = await Profile.findOne({ userId }).select("_id").lean();
    return profile ? profile._id : null;
};

/**
 * Get cursor-paginated notifications for the authenticated user
 * Route: GET /api/notifications?cursor=<timestamp_or_id>&limit=20
 */
export const handleGetNotifications = async (req, res) => {
    try {
        const userId = req.user?.id || req.user?._id;
        if (!userId) return sendRes(res, 401, false, "Unauthorized");

        // Fetch the Profile ID using the User ID
        const profileId = await getProfileIdFromUser(userId);
        if (!profileId) return sendRes(res, 404, false, "Profile not found for this user");

        const { cursor, limit = 20 } = req.query;
        const parsedLimit = parseInt(limit, 10) || 20;

        // Build query filter using the Profile ID
        const query = { recipient: profileId };

        // If a cursor is provided, fetch notifications older than the cursor item (based on createdAt)
        if (cursor) {
            query.createdAt = { $lt: new Date(cursor) };
        }

        // Fetch limit + 1 items to check if there are more pages
        const notifications = await Notification.find(query)
            .populate("sender", "fullName images profileVerified")
            .sort({ createdAt: -1 })
            .lean()
            .limit(parsedLimit + 1);

        let hasMore = false;
        let nextCursor = null;

        if (notifications.length > parsedLimit) {
            hasMore = true;
            notifications.pop(); // Remove the extra item used for checking
        }

        if (notifications.length > 0) {
            nextCursor = notifications[notifications.length - 1].createdAt;
        }

        // Process each notification to extract avatar and relative time
        const formattedNotifications = await Promise.all(
            notifications.map(async (notif) => {
                let avatarUrl = null;

                if (notif.sender && Array.isArray(notif.sender.images) && notif.sender.images.length > 0) {
                    const firstImageKey = notif.sender.images[0];
                    avatarUrl = await getPresignedUrl({ key: firstImageKey });
                }

                return {
                    ...notif,
                    timeAgo: getTimeAgo(notif.createdAt),
                    sender: notif.sender ? {
                        _id: notif.sender._id,
                        fullName: notif.sender.fullName,
                        profileVerified: notif.sender.profileVerified,
                        avatar: avatarUrl,
                    } : null,
                };
            })
        );

        const unreadCount = await Notification.countDocuments({ 
            recipient: profileId, 
            isRead: false 
        });

        return sendRes(res, 200, true, "Notifications fetched successfully", {
            notifications: formattedNotifications,
            unreadCount,
            nextCursor,
            hasMore,
        });
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

/**
 * Mark a single notification as read by ID
 * Route: PATCH /api/notifications/:id/read
 */
export const handleMarkAsReadById = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user?.id || req.user?._id;
        if (!userId) return sendRes(res, 401, false, "Unauthorized");

        const profileId = await getProfileIdFromUser(userId);
        if (!profileId) return sendRes(res, 404, false, "Profile not found for this user");

        const notification = await Notification.findOneAndUpdate(
            { _id: id, recipient: profileId },
            { isRead: true },
            { new: true }
        );

        if (!notification) {
            return sendRes(res, 404, false, "Notification not found");
        }

        return sendRes(res, 200, true, "Notification marked as read", { notification });
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

/**
 * Mark all notifications as read for the authenticated user
 * Route: PATCH /api/notifications/read-all
 */
export const handleMarkAllAsRead = async (req, res) => {
    try {
        const userId = req.user?.id || req.user?._id;
        if (!userId) return sendRes(res, 401, false, "Unauthorized");

        const profileId = await getProfileIdFromUser(userId);
        if (!profileId) return sendRes(res, 404, false, "Profile not found for this user");

        await Notification.updateMany(
            { recipient: profileId, isRead: false },
            { $set: { isRead: true } }
        );

        return sendRes(res, 200, true, "All notifications marked as read");
    } catch (error) {
        logger.error(error);
        return sendRes(res, 500, false, "Internal server error");
    }
};

// Default titles and bodies based on notification types
const DEFAULT_NOTIFICATION_DETAILS = {
    [NotificationTypes.LIKE]: {
        title: "New Like!",
        body: "Someone liked your profile.",
    },
    [NotificationTypes.SUPER_LIKE]: {
        title: "Someone Super Liked You ⭐",
        body: "Someone sent you a Super Like.",
    },
    [NotificationTypes.MATCH]: {
        title: "It's a Match! 🎉",
        body: "You have a new match.",
    },
    [NotificationTypes.MESSAGE]: {
        title: "New Message",
        body: "You received a new message.",
    },
};

export const handleCreateNotification = async ({
    type,
    sender,
    recipient,
    referenceId = null,
    title,
    body,
    req = null,
}) => {
    try {
        if (!type || !sender || !recipient) {
            logger.warn("handleCreateNotification: Missing required fields (type, sender, recipient)");
            return null;
        }

        // Verify sender exists
        const senderProfile = await Profile.findById(sender).select("_id");
        if (!senderProfile) {
            logger.warn(`handleCreateNotification: Sender profile not found for ID ${sender}`);
            return null;
        }

        // Fallback to default title/body if not provided
        const defaults = DEFAULT_NOTIFICATION_DETAILS[type] || {
            title: "New Notification",
            body: "You have a new notification.",
        };

        const notification = new Notification({
            type,
            sender,
            recipient,
            referenceId,
            title: title || defaults.title,
            body: body || defaults.body,
        });

        await notification.save();

        return notification;
    } catch (error) {
        logger.error(`handleCreateNotification error: ${error?.message}`);
        return null;
    }
};