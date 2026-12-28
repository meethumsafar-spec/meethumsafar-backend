
import mongoose from "mongoose";
import crypto from "crypto";
import env from "../config/env.js";
import razorpay from "../config/razorpay.js";
import RazorpayOrder from "../models/RazorpayOrder.js";
import sendRes from "../utils/sendRes.js";
import logger from "../utils/logger.js";
import { fulfillPaidOrder } from "../services/fulfillmentService.js";

export const purchasePlans = {
  boost: {
    // BOOST_30M: { amount: 4900, durationMinutes: 30 },
    BOOST_60M: { amount: 4900, durationMinutes: 60 },
    BOOST_180M: { amount: 9900, durationMinutes: 180 },
    BOOST_1440M: { amount: 19900, durationMinutes: 1440 },
  },
  premium: {
    PRO_1M: { amount: 49900, durationDays: 30 },
    PRO_3M: { amount: 119900, durationDays: 90 },
    PRO_12M: { amount: 199900, durationDays: 365 },
  },
};

export const validPlanIds = Object.values(purchasePlans).flatMap((plans) =>
  Object.keys(plans)
);

export const createRzOrder = async (req, res) => {
  try {
    const {
      planId,
      purchaseType = "boost",
      currency = "INR",
      notes = {},
    } = req.body;

    const userId = req.user?.id;

    if (!userId) {
      return sendRes(res, 401, false, "Unauthorized");
    }

    if (!["boost", "premium"].includes(purchaseType)) {
      return sendRes(res, 400, false, "Invalid purchase type.");
    }

    const plan = purchasePlans[purchaseType]?.[planId];

    if (!plan) {
      return sendRes(res, 400, false, "Invalid plan for the selected purchase type.");
    }

    if (currency !== "INR") {
      return sendRes(res, 400, false, "Unsupported currency.");
    }

    if (!notes || typeof notes !== "object" || Array.isArray(notes)) {
      return sendRes(res, 400, false, "Invalid order notes.");
    }

    const receipt = `rcpt_${crypto.randomUUID()}`;
    const amount = plan.amount;

    const rzOrder = await razorpay.orders.create({
      amount,
      currency,
      receipt,
      notes: {
        userId: String(userId),
        planId,
        purchaseType,
      },
    });

    const order = await RazorpayOrder.create({
      userId,
      razorpayOrderId: rzOrder.id,
      amount: rzOrder.amount,
      currency: rzOrder.currency,
      receipt: rzOrder.receipt,
      planId,
      purchaseType,
      status: "created",
      notes: {
        ...notes,
        planSnapshot: plan,
      },
    });

    return sendRes(res, 201, true, "Razorpay order created successfully.", {
      orderId: order.razorpayOrderId,
      amount: order.amount,
      currency: order.currency,
      receipt: order.receipt,
      planId: order.planId,
      purchaseType: order.purchaseType,
      keyId: env.RZ_PAY.KEY_ID,
    });
  } catch (error) {
    logger.error(`createRzOrder: ${error?.message}`);
    return sendRes(res, 500, false, "Failed to create Razorpay order.");
  }
};


export const handleRzWebhook_ = async (req, res) => {
  try {
    const signature = req.headers["x-razorpay-signature"];
    const eventId = req.headers["x-razorpay-event-id"];
    const webhookSecret = env.RZ_PAY.WEBHOOK_SECRET;
    const rawBody = req.body;

    if (!signature || !webhookSecret || !Buffer.isBuffer(rawBody)) {
      return sendRes(res, 400, false, "Invalid webhook request.");
    }

    if (!/^[a-f\d]{64}$/i.test(signature)) {
      return sendRes(res, 400, false, "Invalid webhook signature.");
    }

    const expectedSignature = crypto
      .createHmac("sha256", webhookSecret)
      .update(rawBody)
      .digest("hex");

    const receivedBuffer = Buffer.from(signature, "hex");
    const expectedBuffer = Buffer.from(expectedSignature, "hex");

    if (
      receivedBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(receivedBuffer, expectedBuffer)
    ) {
      return sendRes(
        res,
        400,
        false,
        "Webhook signature verification failed."
      );
    }

    let event;

    try {
      event = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return sendRes(res, 400, false, "Invalid webhook payload.");
    }

    const payment = event.payload?.payment?.entity;
    const rzOrder = event.payload?.order?.entity;
    const razorpayOrderId = payment?.order_id || rzOrder?.id;

    if (!razorpayOrderId) {
      return res.status(200).json({ received: true });
    }

    const order = await RazorpayOrder.findOne({ razorpayOrderId });

    if (!order) {
      return res.status(200).json({ received: true });
    }

    if (
      event.event === "payment.captured" ||
      event.event === "order.paid"
    ) {
      if (
        !payment ||
        payment.order_id !== order.razorpayOrderId ||
        payment.amount !== order.amount ||
        payment.currency !== order.currency ||
        payment.status !== "captured"
      ) {
        return sendRes(
          res,
          400,
          false,
          "Payment details do not match the order."
        );
      }

      if (order.status !== "paid") {
        const paymentId = payment.id;

        if (!paymentId) {
          return res.status(500).json({ received: false });
        }

        await RazorpayOrder.updateOne(
          { _id: order._id, status: { $ne: "paid" } },
          {
            $set: {
              status: "paid",
              razorpayPaymentId: paymentId,
              paidAt: new Date(),
            },
          }
        );
      }
    } else if (
      event.event === "payment.failed" ||
      event.event === "payment.authorized"
    ) {
      if (order.status !== "paid") {
        await RazorpayOrder.updateOne(
          { _id: order._id, status: { $ne: "paid" } },
          { $set: { status: "attempted" } }
        );
      }
    } else {
      return res.status(200).json({ received: true });
    }

    return res.status(200).json({
      received: true,
      eventId: eventId || undefined,
    });
  } catch (error) {
    logger.error(`handleRzWebhook: ${error?.message}`);

    return sendRes(
      res,
      500,
      false,
      "Failed to process Razorpay webhook."
    );
  }
};

export const handleRzWebhook = async (req, res) => {
  const signature = req.headers["x-razorpay-signature"];
  const eventId = req.headers["x-razorpay-event-id"];
  const webhookSecret = env.RZ_PAY.WEBHOOK_SECRET;

  if (!signature || !webhookSecret || !Buffer.isBuffer(req.body)) {
    return sendRes(res, 400, false, "Invalid webhook request.");
  }

  if (!/^[a-f\d]{64}$/i.test(signature)) {
    return sendRes(res, 400, false, "Invalid webhook signature.");
  }

  const expectedSignature = crypto
    .createHmac("sha256", webhookSecret)
    .update(req.body)
    .digest("hex");

  const receivedBuffer = Buffer.from(signature, "hex");
  const expectedBuffer = Buffer.from(expectedSignature, "hex");

  if (
    receivedBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(receivedBuffer, expectedBuffer)
  ) {
    return sendRes(res, 400, false, "Webhook signature verification failed.");
  }

  let event;

  try {
    event = JSON.parse(req.body.toString("utf8"));
  } catch {
    return sendRes(res, 400, false, "Invalid webhook payload.");
  }

  try {
    if (event.event === "payment.failed") {
      const failedPayment = event.payload?.payment?.entity;

      if (failedPayment?.order_id) {
        await RazorpayOrder.updateOne(
          {
            razorpayOrderId: failedPayment.order_id,
            status: { $nin: ["paid"] },
          },
          { $set: { status: "attempted" } }
        );
      }

      return res.status(200).json({ received: true });
    }

    if (event.event !== "payment.captured") {
      return res.status(200).json({ received: true });
    }

    const payment = event.payload?.payment?.entity;

    if (!payment?.order_id || !payment?.id || payment.status !== "captured") {
      return sendRes(res, 400, false, "Invalid captured payment payload.");
    }

    const order = await RazorpayOrder.findOne({
      razorpayOrderId: payment.order_id,
    });

    if (!order) {
      throw new Error("Order not found for captured payment.");
    }

    if (
      payment.amount !== order.amount ||
      payment.currency !== order.currency
    ) {
      throw new Error("Captured payment does not match order amount or currency.");
    }

    if (
      order.razorpayPaymentId &&
      order.razorpayPaymentId !== payment.id
    ) {
      throw new Error("Order is already associated with another payment.");
    }

    if (order.fulfillmentStatus === "completed") {
      return res.status(200).json({ received: true, eventId: eventId || undefined });
    }

    // Atomically claim one delivery. A lease allows safe retry if a process
    // dies after claiming; unique entitlement orderIds protect side effects.
    const leaseExpiry = new Date(Date.now() - 2 * 60 * 1000);
    const claimedOrder = await RazorpayOrder.findOneAndUpdate(
      {
        _id: order._id,
        $and: [
          {
            $or: [
              { fulfillmentStatus: { $in: ["pending", "failed"] } },
              { fulfillmentStatus: { $exists: false } },
              { fulfillmentStatus: "processing", fulfillmentStartedAt: { $lte: leaseExpiry } },
            ],
          },
          {
            $or: [
              { razorpayPaymentId: null },
              { razorpayPaymentId: payment.id },
            ],
          },
        ],
      },
      {
        $set: {
          status: "paid",
          razorpayPaymentId: payment.id,
          paidAt: order.paidAt || new Date(),
          fulfillmentStatus: "processing",
          fulfillmentStartedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );

    if (!claimedOrder) {
      const latest = await RazorpayOrder.findById(order._id).select("fulfillmentStatus").lean();
      if (latest?.fulfillmentStatus === "completed" || latest?.fulfillmentStatus === "processing") {
        return res.status(200).json({ received: true, eventId: eventId || undefined });
      }
      return sendRes(res, 409, false, "Payment fulfillment is already claimed.");
    }

    try {
      await fulfillPaidOrder(claimedOrder, payment);
      await RazorpayOrder.updateOne(
        { _id: claimedOrder._id, fulfillmentStatus: "processing", razorpayPaymentId: payment.id },
        { $set: { fulfillmentStatus: "completed", fulfillmentStartedAt: null } },
      );
    } catch (fulfillmentError) {
      await RazorpayOrder.updateOne(
        { _id: claimedOrder._id, fulfillmentStatus: "processing", razorpayPaymentId: payment.id },
        { $set: { fulfillmentStatus: "failed", fulfillmentStartedAt: null } },
      );
      throw fulfillmentError;
    }

    return res.status(200).json({
      received: true,
      eventId: eventId || undefined,
    });
  } catch (error) {
    logger.error(
      `handleRzWebhook: ${error?.stack || error?.message || error}`
    );

    return sendRes(res, 500, false, "Failed to process Razorpay webhook.");
  }
};
