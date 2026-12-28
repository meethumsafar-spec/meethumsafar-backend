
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

// Mongoose's session accessor is only called when a transaction was supplied.
const applySession = (query, session) => session ? query.session(session) : query;

export const fulfillPaidOrder = async (order, payment, session) => {
  const existingOrder = await applySession(order.constructor.findById(order._id), session);

  if (!existingOrder) {
    throw new Error("Order not found during fulfillment.");
  }

  if (existingOrder.fulfillmentStatus === "completed") {
    return;
  }

  const profile = await applySession(Profile.findOne({ userId: order.userId }).select("_id"), session).lean();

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

    const duplicate = await applySession(ProfileBoost.findOne({ orderId: order._id }), session).lean();

    if (!duplicate) {
      await ProfileBoost.updateMany(
        {
          profileId,
          status: "active",
          expiresAt: { $lte: now },
        },
        { $set: { status: "completed" } },
        { ...(session ? { session } : {}) }
      );

      const latestBoostQuery = ProfileBoost.findOne({
        profileId,
        status: "active",
        expiresAt: { $gt: now },
      })
        .sort({ expiresAt: -1 })
        .select("expiresAt");
      const latestBoost = await applySession(latestBoostQuery, session).lean();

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
        { ...(session ? { session } : {}) }
      );
    }

    return;
  }

  if (order.purchaseType === "premium") {
    const plan = purchasePlans.premium[order.planId];

    if (!plan) {
      throw new Error(`Unknown Premium plan: ${order.planId}`);
    }

    let account = await applySession(PremiumAccount.findOne({ profileId }), session);
    if (!account) {
      [account] = await PremiumAccount.create([{ profileId }], session ? { session } : {});
    }

    await PremiumSubscription.updateMany(
      {
        profileId,
        status: { $in: ["active", "upcoming"] },
        expiresAt: { $lte: now },
      },
      { $set: { status: "completed" } },
      session ? { session } : {},
    );

    const duplicate = await applySession(PremiumSubscription.findOne({
      orderId: order._id,
    }), session).lean();

    if (!duplicate) {
      const latestSubscriptionQuery = PremiumSubscription.findOne({
        profileId,
        status: { $in: ["active", "upcoming"] },
        expiresAt: { $gt: now },
      })
        .sort({ expiresAt: -1 })
        .select("expiresAt");
      const latestSubscription = await applySession(latestSubscriptionQuery, session).lean();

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
        session ? { session } : {}
      );

    }

    // Reconcile the account projection even on a retry where the entitlement
    // row already exists but a prior process failed before saving the account.
    const [latestSubscription, activeSubscription] = await Promise.all([
      applySession(PremiumSubscription.findOne({
        profileId,
        status: { $in: ["active", "upcoming"] },
        expiresAt: { $gt: now },
      }).sort({ expiresAt: -1 }), session).lean(),
      applySession(PremiumSubscription.findOne({
        profileId,
        status: "active",
        startedAt: { $lte: now },
        expiresAt: { $gt: now },
      }).sort({ startedAt: -1 }), session).lean(),
    ]);

    if (latestSubscription) {
      account.planType = "premium";
      account.subscriptionExpiresAt = latestSubscription.expiresAt;
      account.autoRenew = false;
      if (activeSubscription) {
        account.planId = activeSubscription.planId;
        account.subscriptionStartedAt = activeSubscription.startedAt;
        account.subscriptionPaymentId = activeSubscription.paymentId;
      } else {
        account.planId = PREMIUM_CONFIG.free.planId;
        account.subscriptionStartedAt = null;
        account.subscriptionPaymentId = null;
      }
    } else {
      account.planType = "free";
      account.planId = PREMIUM_CONFIG.free.planId;
      account.subscriptionStartedAt = null;
      account.subscriptionExpiresAt = null;
      account.subscriptionPaymentId = null;
      account.autoRenew = false;
    }
    await account.save(session ? { session } : {});

    return;
  }

  throw new Error(`Unsupported purchase type: ${order.purchaseType}`);
};
