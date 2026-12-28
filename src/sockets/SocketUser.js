import User from "../models/User.js";
import ChatThread from "../models/chatThread.js";
import Profile from "../models/profileSchema.js";
import logger from "../utils/logger.js";

// Who should see this user's status? (adjust to your real logic)
async function getContactUserIds(userId) {
    const threads = await ChatThread.find({
        participants: userId,
        status: "active",
    })
        .select("participants")
        .lean();

    const ids = new Set();
    threads.forEach((t) =>
        t.participants.forEach((p) => {
            if (String(p) !== String(userId)) ids.add(String(p));
        })
    );
    return [...ids];
}

// Tell all contacts (every device that joined their userId room) about the change
async function broadcastPresence(io, userId, profileId, isOnline) {
  const contactIds = await getContactUserIds(profileId);
  if (!contactIds.length) return;

  io.to(contactIds).emit("presenceChanged", {
    userId: String(userId),
    profileId: String(profileId),
    isOnline,
  });
}

export const SocketUserJoin = async (socket) => {
  try {
    const userId = socket.user?.id;
    const socketId = socket.id;

    if (!userId) {
      logger.error("SocketUserJoin: User ID missing from socket");
      return;
    }

    const user = await User.findByIdAndUpdate(
      userId,
      { socketId },
      { returnDocument: "after" }
    ).select("-password -otp -refreshToken");

    const profile = await Profile.findOne({ userId }).select("_id");

    if (!user || !profile) {
      logger.error("SocketUserJoin: User not found in database");
      return;
    }

    const profileId = profile._id.toString();

    socket.data.profileId = profileId; // reuse on leave, saves a DB query
    socket.join(profileId);
    socket.join(userId.toString());

    // announce online only when this is the user's FIRST active device
    const sockets = await socket.server.in(userId.toString()).fetchSockets();
    if (sockets.length === 1) {
      await broadcastPresence(socket.server, userId, profileId, true);
    }

    // announce online to all contacts
    await broadcastPresence(socket.server, userId, profileId, true);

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

    // by the time "disconnect" fires, this socket has already left its rooms
    const remaining = await socket.server.in(userId.toString()).fetchSockets();

    if (remaining.length > 0) {
      // another device is still connected: keep user online,
      // just point socketId at a live socket
      await User.updateOne({ _id: userId }, { socketId: remaining[0].id });
      logger.info(`SocketUserLeave: User ${userId} still online on ${remaining.length} device(s)`);
      return;
    }

    // last device gone: only clear if socketId is still this socket
    // (protects against reconnect races)
    const user = await User.findOneAndUpdate(
      { _id: userId, socketId },
      { socketId: null },
      { returnDocument: "after" }
    ).select("_id");

    if (!user) return; // a newer socket already took over

    const profileId =
      socket.data.profileId ||
      (await Profile.findOne({ userId }).select("_id"))?._id?.toString();

    if (profileId) {
      await broadcastPresence(socket.server, userId, profileId, false);
    }

    logger.info(`SocketUserLeave: User ${userId} unlinked with socket ${socketId}`);
  } catch (error) {
    logger.error(`SocketUserLeave: ${error?.message}`);
  }
};

// Client asks "who is online?" (on connect / reconnect)
export const SocketPresenceSync = async (socket) => {
  try {
    const userId = socket.user?.id;
    if (!userId) return;

    // 1. my profileId (thread participants are profile IDs)
    const myProfileId =
      socket.data.profileId ||
      (await Profile.findOne({ userId }).select("_id").lean())?._id?.toString();

    if (!myProfileId) {
      socket.emit("presenceSnapshot", []);
      return;
    }

    // 2. contacts as profile IDs
    const contactProfileIds = await getContactUserIds(myProfileId);
    if (!contactProfileIds.length) {
      socket.emit("presenceSnapshot", []);
      return;
    }

    // 3. profile IDs -> user IDs
    const contactProfiles = await Profile.find({ _id: { $in: contactProfileIds } })
      .select("_id userId")
      .lean();

    // 4. which of those users are online
    const onlineUsers = await User.find({
      _id: { $in: contactProfiles.map((p) => p.userId) },
      socketId: { $ne: null },
    })
      .select("_id")
      .lean();

    const onlineSet = new Set(onlineUsers.map((u) => String(u._id)));

    socket.emit(
      "presenceSnapshot",
      contactProfiles
        .filter((p) => onlineSet.has(String(p.userId)))
        .map((p) => ({ userId: String(p.userId), profileId: String(p._id) }))
    );
  } catch (error) {
    logger.error(`SocketPresenceSync: ${error?.message}`);
  }
};
