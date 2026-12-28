import PremiumAccount from "../models/PremiumAccount.js";
import PremiumSubscription from "../models/PremiumSubscription.js";
import ProfileBoost from "../models/ProfileBoost.js";
import Profile from "../models/profileSchema.js";
import Interaction from "../models/Interaction.js";
import { PREMIUM_CONFIG, getPlanFeatures } from "../config/premiumConfig.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";

const getProfileId = async (userId) => {
  const profile = await Profile.findOne({ userId }).select("_id").lean();
  return profile?._id;
};

export const getMyBoosts = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return sendRes(res, 401, false, "Authentication required.");
    }

    const profileId = await getProfileId(userId);

    if (!profileId) {
      return sendRes(res, 404, false, "Profile not found.");
    }

    const now = new Date();

    await ProfileBoost.updateMany(
      {
        profileId,
        status: "active",
        expiresAt: { $lte: now },
      },
      { $set: { status: "completed" } }
    );

    const boosts = await ProfileBoost.find({
      profileId,
      status: "active",
      expiresAt: { $gt: now },
    })
      .sort({ startedAt: 1 })
      .select("planId startedAt expiresAt status paymentId createdAt")
      .lean();

    const activeBoost =
      boosts.find(
        (boost) =>
          new Date(boost.startedAt) <= now &&
          new Date(boost.expiresAt) > now
      ) || null;

    const upcomingBoosts = boosts.filter(
      (boost) => new Date(boost.startedAt) > now
    );

    return sendRes(res, 200, true, "Boosts fetched successfully.", {
      activeBoost,
      upcomingBoosts,
      boosts,
    });
  } catch (error) {
    logger.error(`getMyBoosts: ${error?.stack || error?.message || error}`);
    return sendRes(res, 500, false, "Unable to fetch boosts.");
  }
};

export const getMyPremiumData = async (req, res) => {
  try {
    const userId = req.user?.id;

    if (!userId) {
      return sendRes(res, 401, false, "Authentication required.");
    }

    const profileId = await getProfileId(userId);

    if (!profileId) {
      return sendRes(res, 404, false, "Profile not found.");
    }

    const now = new Date();
    const date = now.toISOString().slice(0, 10);
    const month = date.slice(0, 7);

    const startOfDay = new Date(`${date}T00:00:00.000Z`);
    const startOfNextDay = new Date(startOfDay);
    startOfNextDay.setUTCDate(startOfNextDay.getUTCDate() + 1);

    const startOfMonth = new Date(`${month}-01T00:00:00.000Z`);
    const startOfNextMonth = new Date(startOfMonth);
    startOfNextMonth.setUTCMonth(startOfNextMonth.getUTCMonth() + 1);

    let account = await PremiumAccount.findOneAndUpdate(
      { profileId },
      { $setOnInsert: { profileId } },
      { returnDocument: "after", upsert: true, setDefaultsOnInsert: true }
    );

    await PremiumSubscription.updateMany(
      {
        profileId,
        status: { $in: ["active", "upcoming"] },
        expiresAt: { $lte: now },
      },
      { $set: { status: "completed" } }
    );

    await PremiumSubscription.updateMany(
      {
        profileId,
        status: "upcoming",
        startedAt: { $lte: now },
        expiresAt: { $gt: now },
      },
      { $set: { status: "active" } }
    );

    const [activeSubscription, upcomingSubscriptions, likesUsed, superLikesUsed] =
      await Promise.all([
        PremiumSubscription.findOne({
          profileId,
          status: "active",
          startedAt: { $lte: now },
          expiresAt: { $gt: now },
        })
          .sort({ startedAt: -1 })
          .lean(),

        PremiumSubscription.find({
          profileId,
          status: "upcoming",
          startedAt: { $gt: now },
        })
          .sort({ startedAt: 1 })
          .lean(),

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
      ]);

    const accountExpiry = account.subscriptionExpiresAt
      ? new Date(account.subscriptionExpiresAt)
      : null;

    const isPremium = Boolean(
      accountExpiry &&
      accountExpiry > now &&
      account.planType === "premium"
    );

    if (!isPremium) {
      account.planType = "free";
      account.planId = PREMIUM_CONFIG.free.planId;
      account.subscriptionStartedAt = null;
      account.subscriptionExpiresAt = null;
      account.subscriptionPaymentId = null;
      account.autoRenew = false;
      account = await account.save();
    } else if (activeSubscription && account.planId !== activeSubscription.planId) {
      account.planId = activeSubscription.planId;
      account.subscriptionPaymentId = activeSubscription.paymentId;
      await account.save();
    }

    const features = getPlanFeatures(isPremium ? "premium" : "free");

    return sendRes(res, 200, true, "Premium data fetched successfully.", {
      account,
      activeSubscription,
      upcomingSubscriptions,
      dailyUsage: { date, likesUsed },
      monthlyUsage: { month, superLikesUsed },
      config: {
        ...PREMIUM_CONFIG,
        currentPlan: {
          planType: isPremium ? "premium" : "free",
          planId: isPremium
            ? activeSubscription?.planId || account.planId
            : PREMIUM_CONFIG.free.planId,
          expiresAt: isPremium ? account.subscriptionExpiresAt : null,
        },
        features,
      },
    });
  } catch (error) {
    logger.error(
      `getMyPremiumData: ${error?.stack || error?.message || error}`
    );
    return sendRes(res, 500, false, "Unable to fetch premium data.");
  }
};
