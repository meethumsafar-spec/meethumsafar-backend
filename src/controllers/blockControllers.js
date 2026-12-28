import mongoose from "mongoose";

import Block from "../models/Block.js";
import Profile from "../models/profileSchema.js";
import Match from "../models/Match.js";
import ChatThread from "../models/chatThread.js";
import Chat from "../models/Chat.js";
import Interaction from "../models/Interaction.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";

export const handleBlockUser = async (req, res) => {
  try {
    const { profileId } = req.params;
    const { reason } = req.body || {};
    const userId = req.user?.id;

    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return sendRes(res, 401, false, "Unauthorized");
    }

    if (!profileId || !mongoose.Types.ObjectId.isValid(profileId)) {
      return sendRes(res, 400, false, "Invalid profile id");
    }

    const myProfile = await Profile.findOne({ userId, status: "active" })
      .select("_id")
      .lean();

    if (!myProfile) {
      return sendRes(res, 404, false, "Your profile was not found");
    }

    if (String(myProfile._id) === String(profileId)) {
      return sendRes(res, 400, false, "You cannot block yourself");
    }

    const target = await Profile.exists({ _id: profileId });

    if (!target) {
      return sendRes(res, 404, false, "Profile not found");
    }

    const me = myProfile._id;
    const them = new mongoose.Types.ObjectId(profileId);
    const now = new Date();

    // 1. Create the block (idempotent, safe to tap twice)
    await Block.updateOne(
      { blockerId: me, blockedId: them },
      { $setOnInsert: { reason: reason?.trim() || null } },
      { upsert: true },
    );

    // 2. Unmatch if matched
    const match = await Match.findOneAndUpdate(
      {
        status: "active",
        $or: [
          { userOneId: me, userTwoId: them },
          { userOneId: them, userTwoId: me },
        ],
      },
      { $set: { status: "unmatched", unmatchedAt: now } },
      { returnDocument: "after" },
    );

    // 3. Block the thread and EVERY chat document (100-message chunk) under it
    if (match) {
      const thread = await ChatThread.findOneAndUpdate(
        { matchId: match._id },
        { $set: { status: "blocked", blockedBy: me, blockedAt: now } },
        { returnDocument: "after" },
      )
        .select("_id")
        .lean();

      if (thread) {
        await Chat.updateMany(
          { threadId: thread._id },
          { $set: { status: "blocked" } },
        );
      }
    }

    // 4. Clear likes/rejects both ways so nothing resurfaces after an unblock
    await Interaction.deleteMany({
      $or: [
        { fromUserId: me, toUserId: them },
        { fromUserId: them, toUserId: me },
      ],
    });

    return sendRes(res, 200, true, "User blocked successfully");
  } catch (error) {
    logger.error(
      { error: error.message, stack: error.stack },
      "Failed to block user",
    );
    return sendRes(res, 500, false, "Internal server error");
  }
};

export const handleUnblockUser = async (req, res) => {
  try {
    const { profileId } = req.params;
    const userId = req.user?.id;

    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return sendRes(res, 401, false, "Unauthorized");
    }

    if (!profileId || !mongoose.Types.ObjectId.isValid(profileId)) {
      return sendRes(res, 400, false, "Invalid profile id");
    }

    const myProfile = await Profile.findOne({ userId }).select("_id").lean();

    if (!myProfile) {
      return sendRes(res, 404, false, "Your profile was not found");
    }

    const me = myProfile._id;
    const them = new mongoose.Types.ObjectId(profileId);

    const result = await Block.deleteOne({
      blockerId: me,
      blockedId: them,
    });

    if (!result.deletedCount) {
      return sendRes(res, 404, false, "Block not found");
    }

    // Only the thread of THIS pair, not every thread I ever blocked
    const match = await Match.findOne({
      $or: [
        { userOneId: me, userTwoId: them },
        { userOneId: them, userTwoId: me },
      ],
    })
      .select("_id")
      .lean();

    if (match) {
      const thread = await ChatThread.findOneAndUpdate(
        { matchId: match._id, blockedBy: me, status: "blocked" },
        { $set: { status: "closed" } },
        { returnDocument: "after" },
      )
        .select("_id")
        .lean();

      // Close every chat chunk too. Users must match again to chat.
      if (thread) {
        await Chat.updateMany(
          { threadId: thread._id, status: "blocked" },
          { $set: { status: "closed" } },
        );
      }
    }

    return sendRes(res, 200, true, "User unblocked successfully");
  } catch (error) {
    logger.error(
      { error: error.message, stack: error.stack },
      "Failed to unblock user",
    );
    return sendRes(res, 500, false, "Internal server error");
  }
};
