// Fix G2: assign a stable process identity to each worker for atomic event claims.
import { randomUUID } from "crypto";
import { waitUntil } from "@vercel/functions";
import mongoose from "mongoose";
import OutboxEvent from "../models/OutboxEvent.js";
import Notification from "../models/Notification.js";
import Profile from "../models/profileSchema.js";
import User from "../models/User.js";
import { deleteMultipleFiles } from "../services/s3_Service.js";
import { handleOtpSend } from "../services/twilioService.js";
import { getPresignedUrl, getProfileImageUrls } from "../services/s3_Service.js";
import { calculateAge } from "../utils/helper.js";
import logger from "../utils/logger.js";
// Fix A1: validate pending OTP events against the stored digest, with legacy plaintext compatibility.
import { verifyOtp } from "../utils/otp.js";

let polling = false;
// Fix G2: tag claims so operators can identify the instance that owns an in-flight event.
const workerId = `${process.env.HOSTNAME || "love-dating"}:${process.pid}:${randomUUID()}`;

const deliver = async (event, io) => {
  const { payload } = event;
  if (event.type === "otp.send") {
    // Fix A1: fetch hidden hash/plaintext fields and suppress stale or expired events before provider delivery.
    const currentUser = await User.findOne({ phone: payload.phone }).select("+otp.code +otp.codeHash +otp.expiresAt").lean();
    // Resends rotate the stored OTP and expired OTPs fail verifyOtp; never send expired/stale OTPs.
    if (!currentUser || !verifyOtp(currentUser.otp, payload.otp)) return;
    // Fix G2: use the durable outbox id as the provider request idempotency key.
    const result = await handleOtpSend({ ...payload, idempotencyKey: String(event._id) });
    if (!result.success) throw new Error(result.message || "OTP provider rejected delivery");
    return;
  }

  if (event.type === "s3.delete") {
    await deleteMultipleFiles({ keys: payload.keys });
    return;
  }

  if (!io) throw new Error("Socket.IO is unavailable to the outbox worker");

  if (event.type === "notification.create") {
    const notification = await Notification.findOneAndUpdate(
      { outboxEventId: event._id },
      { $setOnInsert: { ...payload, outboxEventId: event._id } },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
    );
    io.to(String(payload.recipient)).emit("notification", {
      type: notification.type,
      title: notification.title,
      body: notification.body,
      referenceId: notification.referenceId,
      data: {},
    });
    return;
  }

  if (["chat.new", "chat.edit", "match.new"].includes(event.type)) {
    const sender = await Profile.findById(payload.senderProfileId)
      .select("_id fullName images imageVariants dob profileVerified")
      .lean();
    if (!sender) throw new Error("Outbox sender profile not found");
    const [avatarImage] = sender.images?.[0]
      ? await getProfileImageUrls({ keys: [sender.images[0]], imageVariants: sender.imageVariants || [] })
      : [];
    const avatar = avatarImage?.cardUrl || avatarImage?.url || null;
    // Legacy original-only avatar URL retained for rollback/reference.
    // const avatar = sender.images?.[0] ? await getPresignedUrl({ key: sender.images[0] }) : null;
    const common = {
      id: String(sender._id),
      fullName: sender.fullName || "",
      avatar,
      age: calculateAge(sender.dob),
      profileVerified: sender.profileVerified,
      chatThreadId: payload.chatThreadId,
      message: payload.message,
    };
    if (event.type === "match.new") {
      io.to(String(payload.recipientProfileId)).emit("newMatch", {
        ...common,
        matchId: payload.matchId,
      });
    } else {
      io.to(String(payload.recipientProfileId)).emit(event.type === "chat.new" ? "newChat" : "editMessage", common);
    }
    return;
  }

  throw new Error(`Unknown outbox event type: ${event.type}`);
};

const finalizeClaimedEvent = async (event, io) => {
  try {
    await deliver(event, io);
    const completedFields = { status: "done", lockedAt: null, claimedBy: null, lastError: null };
    if (event.type === "otp.send") {
      completedFields.payload = null;
      completedFields.payloadPurgedAt = new Date();
    }
    await OutboxEvent.updateOne({ _id: event._id, status: "processing", claimedBy: workerId }, {
      $set: completedFields,
    });
    return { status: "done" };
  } catch (error) {
    const delayMs = Math.min(60_000, 1_000 * (2 ** Math.min(event.attempts, 6)));
    const exhaustedOtpFields = event.type === "otp.send" && event.attempts >= 10
      ? { payload: null, payloadPurgedAt: new Date() }
      : {};
    await OutboxEvent.updateOne({ _id: event._id, status: "processing", claimedBy: workerId }, {
      $set: {
        status: event.attempts >= 10 ? "failed" : "pending",
        lockedAt: null,
        claimedBy: null,
        availableAt: new Date(Date.now() + delayMs),
        lastError: String(error.message).slice(0, 500),
        ...exhaustedOtpFields,
      },
    });
    if (event.attempts >= 10) {
      let alertUserId = event.payload?.userId || null;
      if (!alertUserId && event.type === "otp.send" && event.payload?.phone) {
        const owner = await User.findOne({ phone: event.payload.phone }).select("_id").lean().catch(() => null);
        alertUserId = owner?._id ? String(owner._id) : null;
      }
      if (!alertUserId && event.payload?.senderProfileId) {
        const sender = await Profile.findById(event.payload.senderProfileId).select("userId").lean().catch(() => null);
        alertUserId = sender?.userId ? String(sender.userId) : null;
      }
      console.error("[ALERT G3] Outbox retries exhausted", { eventId: String(event._id), userId: alertUserId, attempts: event.attempts });
    }
    logger.error({ eventId: String(event._id), type: event.type, error: error.message }, "Outbox delivery failed");
    return { status: "error" };
  }
};

// Vercel waitUntil & retry endpoint must ONLY ever claim pending/stale-processing otp.send events.
export const processOtpOutboxEventById = async (eventId) => {
  if (!eventId || !mongoose.Types.ObjectId.isValid(eventId)) return null;
  const now = new Date();
  const event = await OutboxEvent.findOneAndUpdate(
    {
      _id: new mongoose.Types.ObjectId(eventId),
      type: "otp.send",
      availableAt: { $lte: now },
      $or: [
        { status: "pending" },
        { status: "processing", lockedAt: { $lte: new Date(now.getTime() - 60_000) } },
      ],
    },
    { $set: { status: "processing", lockedAt: now, claimedBy: workerId }, $inc: { attempts: 1 } },
    { returnDocument: "after" },
  ).lean();

  if (!event) return null;
  return finalizeClaimedEvent(event, null);
};

export const processPendingOtpOutboxBatch = async (batchSize = 25) => {
  let processed = 0;
  for (let count = 0; count < batchSize; count += 1) {
    const now = new Date();
    const event = await OutboxEvent.findOneAndUpdate(
      {
        type: "otp.send",
        availableAt: { $lte: now },
        $or: [
          { status: "pending" },
          { status: "processing", lockedAt: { $lte: new Date(now.getTime() - 60_000) } },
        ],
      },
      { $set: { status: "processing", lockedAt: now, claimedBy: workerId }, $inc: { attempts: 1 } },
      { returnDocument: "after", sort: { availableAt: 1, createdAt: 1 } },
    ).lean();
    if (!event) break;
    await finalizeClaimedEvent(event, null);
    processed += 1;
  }
  return processed;
};

export const triggerOtpOutboxDelivery = (eventId) => {
  if (!eventId) return;
  const task = processOtpOutboxEventById(eventId).catch((error) => {
    logger.error({ eventId: String(eventId), error: error.message }, "Immediate OTP outbox delivery failed");
  });
  try {
    waitUntil(task);
  } catch {
    void task;
  }
};

export const processOutboxBatch = async (io, batchSize = 25) => {
  if (polling) return;
  polling = true;
  try {
    for (let count = 0; count < batchSize; count += 1) {
      const now = new Date();
      // Fix G2: atomically claim one eligible event and persist the claiming worker identity.
      const event = await OutboxEvent.findOneAndUpdate(
        {
          availableAt: { $lte: now },
          $or: [
            { status: "pending" },
            { status: "processing", lockedAt: { $lte: new Date(now.getTime() - 60_000) } },
          ],
        },
        { $set: { status: "processing", lockedAt: now, claimedBy: workerId }, $inc: { attempts: 1 } },
        { returnDocument: "after", sort: { availableAt: 1, createdAt: 1 } },
      ).lean();
      if (!event) break;

      await finalizeClaimedEvent(event, io);
    }
  } finally {
    polling = false;
  }
};

export const startOutboxWorker = (getIo, intervalMs = 1000) => {
  // Fix A2: scrub plaintext OTP payloads left by completed/failed legacy events without deleting their audit records.
  OutboxEvent.updateMany(
    { type: "otp.send", status: { $in: ["done", "failed"] }, payload: { $ne: null } },
    { $set: { payload: null, payloadPurgedAt: new Date() } },
  ).catch((error) => logger.error({ error: error.message }, "Failed to purge completed OTP outbox payloads"));
  const timer = setInterval(() => {
    processOutboxBatch(getIo()).catch((error) => logger.error(error, "Outbox poll failed"));
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
};
