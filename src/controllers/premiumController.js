
import PremiumAccount from "../models/PremiumAccount.js";
import ProfileBoost from "../models/ProfileBoost.js";
import Profile from "../models/profileSchema.js";
import Interaction from "../models/Interaction.js";
import { PREMIUM_CONFIG, getPlanFeatures } from "../config/premiumConfig.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";

export const getMyPremiumData = async (req, res) => {
  try {
    const { id } = req.user || {};

    if (!id) {
      logger.warn("getMyPremiumData: Authentication required.");
      return sendRes(res, 401, false, "Authentication required.");
    }

    const profile = await Profile.findOne({ userId: id })
      .select("_id")
      .lean();

    if (!profile) {
      logger.warn(`getMyPremiumData: Profile not found for user ${id}.`);
      return sendRes(res, 404, false, "Profile not found.");
    }

    const profileId = profile._id;
    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    const month = date.slice(0, 7);

    const startOfDay = new Date(`${date}T00:00:00.000Z`);
    const startOfNextDay = new Date(startOfDay);
    startOfNextDay.setUTCDate(startOfNextDay.getUTCDate() + 1);

    const startOfMonth = new Date(`${month}-01T00:00:00.000Z`);
    const startOfNextMonth = new Date(startOfMonth);
    startOfNextMonth.setUTCMonth(startOfNextMonth.getUTCMonth() + 1);

    logger.info(
      `getMyPremiumData: Fetching premium data for profile ${profileId}.`
    );

    let account = await PremiumAccount.findOneAndUpdate(
      { profileId },
      { $setOnInsert: { profileId } },
      {
        new: true,
        upsert: true,
        setDefaultsOnInsert: true,
      }
    );

    if (
      account.planType === "premium" &&
      (!account.subscriptionExpiresAt ||
        new Date(account.subscriptionExpiresAt) <= now)
    ) {
      account.planType = "free";
      account.planId = PREMIUM_CONFIG.free.planId;
      account.subscriptionStartedAt = null;
      account.subscriptionExpiresAt = null;
      account.subscriptionPaymentId = null;
      account.autoRenew = false;
      account = await account.save();

      logger.info(
        `getMyPremiumData: Premium subscription expired for profile ${profileId}.`
      );
    }

    const expiredBoosts = await ProfileBoost.updateMany(
      {
        profileId,
        status: "active",
        expiresAt: { $lte: now },
      },
      { $set: { status: "completed" } }
    );

    if (expiredBoosts.modifiedCount > 0) {
      logger.info(
        `getMyPremiumData: Completed ${expiredBoosts.modifiedCount} expired boost(s) for profile ${profileId}.`
      );
    }

    const [likesUsed, superLikesUsed, activeBoost] = await Promise.all([
      Interaction.countDocuments({
        fromUserId: profileId,
        type: "like",
        createdAt: { $gte: startOfDay, $lt: startOfNextDay },
      }),
      Interaction.countDocuments({
        fromUserId: profileId,
        type: "superlike",
        createdAt: { $gte: startOfMonth, $lt: startOfNextMonth },
      }),
      ProfileBoost.findOne({
        profileId,
        status: "active",
        startedAt: { $lte: now },
        expiresAt: { $gt: now },
      })
        .sort({ expiresAt: -1 })
        .select("planId startedAt expiresAt status paymentId")
        .lean(),
    ]);

    const dailyUsage = { date, likesUsed };
    const monthlyUsage = { month, superLikesUsed };

    const isPremium = Boolean(
      account.planType === "premium" &&
        account.subscriptionExpiresAt &&
        new Date(account.subscriptionExpiresAt) > now
    );

    const features = getPlanFeatures(isPremium ? "premium" : "free");

    const config = {
      ...PREMIUM_CONFIG,
      currentPlan: {
        planType: isPremium ? "premium" : "free",
        planId: isPremium ? account.planId : PREMIUM_CONFIG.free.planId,
        expiresAt: isPremium ? account.subscriptionExpiresAt : null,
      },
      features,
    };

    logger.info(
      `getMyPremiumData: Successfully fetched ${config.currentPlan.planType} data for profile ${profileId}.`
    );

    return sendRes(
      res,
      200,
      true,
      "Premium data fetched successfully.",
      {
        account,
        dailyUsage,
        monthlyUsage,
        activeBoost,
        config,
      }
    );
  } catch (error) {
    logger.error(
      `getMyPremiumData: ${error?.stack || error?.message || error}`
    );

    return sendRes(
      res,
      500,
      false,
      "Unable to fetch premium data."
    );
  }
};