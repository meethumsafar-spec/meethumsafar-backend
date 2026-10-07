import User from "../models/User.js";
import Profile from "../models/profileSchema.js";
import logger from "../utils/logger.js";

export const SocketUserJoin = async (socket) => {
    try {
        const userId = socket.user?.id;
        const socketId = socket.id;
        
        if (!userId) {
            logger.error("SocketUserJoin: User ID missing from socket");
            return;
        }

        // Efficiently update the socketId and exclude sensitive fields
        const user = await User.findByIdAndUpdate(
            userId,
            { socketId: socketId },
            { new: true }
        ).select("-password -otp -refreshToken");

        const profile = await Profile.findOne({ userId: userId }).select("_id");

        if (!user || !profile) {
            logger.error("SocketUserJoin: User not found in database");
            return;
        }

        socket.join(profile._id.toString());
        socket.join(userId.toString());

        logger.info(`SocketUserJoin: User ${userId} linked with socket ${socketId}`);

    } catch (error) {
        logger.error(`SocketUserJoin: ${error?.message}`);
    }
};

export const SocketUserLeave = async (socket) => {
    try {
        const userId = socket.user?.id;
        const socketId = socket.id;

        if (!userId) {
            logger.error("SocketUserLeave: User ID missing from socket");
            return;
        }

        // Efficiently update the socketId and exclude sensitive fields
        const user = await User.findByIdAndUpdate(
            userId,
            { socketId: null },
            { new: true }
        ).select("-password -otp -refreshToken");

        if (!user) {
            logger.error("SocketUserLeave: User not found in database");
            return;
        }

        logger.info(`SocketUserLeave: User ${userId} unlinked with socket ${socketId}`);

    } catch (error) {
        logger.error(`SocketUserLeave: ${error?.message}`);
    }
};