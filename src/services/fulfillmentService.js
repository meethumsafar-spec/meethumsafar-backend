
import Profile from "../models/profileSchema.js";
import ProfileBoost from "../models/ProfileBoost.js";
import PremiumAccount from "../models/PremiumAccount.js";
import PremiumSubscription from "../models/PremiumSubscription.js";
import { PREMIUM_CONFIG } from "../config/premiumConfig.js";
import { purchasePlans } from "../controllers/razorpayController.js";

const addDays = (date, days) =>
  new Date(date.getTime() + days * 24 * 60 * 60 * 1000);

const addMinutes = (date, minutes) =>
  new Date(date.getTime() + minutes * 60 * 1000);

export const fulfillPaidOrder = async (order, payment, session) => {
  const existingOrder = await order.constructor
    .findById(order._id)
    .session(session);

  if (!existingOrder) {
    throw new Error("Order not found during fulfillment.");
  }

  if (existingOrder.fulfillmentStatus === "completed") {
    return;
  }

  const profile = await Profile.findOne({ userId: order.userId })
    .select("_id")
    .session(session)
    .lean();

  if (!profile) {
    throw new Error("Profile not found for paid order.");
  }

  const profileId = profile._id;
  const now = new Date();

  if (order.purchaseType === "boost") {
    const plan = purchasePlans.boost[order.planId];

    if (!plan) {
      throw new Error(`Unknown boost plan: ${order.planId}`);
    }

    const duplicate = await ProfileBoost.findOne({ orderId: order._id })
      .session(session)
      .lean();

    if (!duplicate) {
      await ProfileBoost.updateMany(
        {
          profileId,
          status: "active",
          expiresAt: { $lte: now },
        },
        { $set: { status: "completed" } },
        { session }
      );

      const latestBoost = await ProfileBoost.findOne({
        profileId,
        status: "active",
        expiresAt: { $gt: now },
      })
        .sort({ expiresAt: -1 })
        .select("expiresAt")
        .session(session)
        .lean();

      const startedAt =
        latestBoost && latestBoost.expiresAt > now
          ? new Date(latestBoost.expiresAt)
          : now;

      await ProfileBoost.create(
        [
          {
            profileId,
            orderId: order._id,
            planId: order.planId,
            paymentId: payment.id,
            startedAt,
            expiresAt: addMinutes(startedAt, plan.durationMinutes),
            status: "active",
          },
        ],
        { session }
      );
    }

    return;
  }

  if (order.purchaseType === "premium") {
    const plan = purchasePlans.premium[order.planId];

    if (!plan) {
      throw new Error(`Unknown Premium plan: ${order.planId}`);
    }

    const duplicate = await PremiumSubscription.findOne({
      orderId: order._id,
    })
      .session(session)
      .lean();

    if (!duplicate) {
      let account = await PremiumAccount.findOne({ profileId }).session(
        session
      );

      if (!account) {
        [account] = await PremiumAccount.create(
          [{ profileId }],
          { session }
        );
      }

      await PremiumSubscription.updateMany(
        {
          profileId,
          status: { $in: ["active", "upcoming"] },
          expiresAt: { $lte: now },
        },
        { $set: { status: "completed" } },
        { session }
      );

      const latestSubscription = await PremiumSubscription.findOne({
        profileId,
        status: { $in: ["active", "upcoming"] },
        expiresAt: { $gt: now },
      })
        .sort({ expiresAt: -1 })
        .select("expiresAt")
        .session(session)
        .lean();

      const currentExpiry =
        account.planType === "premium" &&
        account.subscriptionExpiresAt > now
          ? account.subscriptionExpiresAt
          : null;

      const startedAt = [
        latestSubscription?.expiresAt,
        currentExpiry,
      ].reduce(
        (latest, date) => (date && date > latest ? date : latest),
        now
      );

      const expiresAt = addDays(startedAt, plan.durationDays);

      await PremiumSubscription.create(
        [
          {
            profileId,
            orderId: order._id,
            planId: order.planId,
            paymentId: payment.id,
            startedAt,
            expiresAt,
            status: startedAt.getTime() <= now.getTime() ? "active" : "upcoming",
          },
        ],
        { session }
      );

      const activeSegment =
        startedAt.getTime() <= now.getTime();

      account.planType = "premium";
      account.planId = activeSegment
        ? order.planId
        : account.planId || PREMIUM_CONFIG.free.planId;
      account.subscriptionStartedAt =
        currentExpiry && account.subscriptionStartedAt
          ? account.subscriptionStartedAt
          : activeSegment
            ? startedAt
            : account.subscriptionStartedAt;
      account.subscriptionExpiresAt = expiresAt;
      account.subscriptionPaymentId = activeSegment
        ? payment.id
        : account.subscriptionPaymentId;
      account.autoRenew = false;

      await account.save({ session });
    }

    return;
  }

  throw new Error(`Unsupported purchase type: ${order.purchaseType}`);
};