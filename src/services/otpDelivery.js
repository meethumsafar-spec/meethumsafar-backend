import OutboxEvent from "../models/OutboxEvent.js";
import { enqueueOutboxEvent } from "./outbox.js";
import { handleOtpSend } from "./twilioService.js";

/**
 * Queue OTP delivery for persistent servers. Vercel request handlers do not
 * start the polling worker, so deliver those events before the request ends.
 */
export const enqueueOtpDelivery = async (phone, otp) => {
  const event = await enqueueOutboxEvent("otp.send", { phone, otp });
  if (process.env.VERCEL !== "1" && process.env.VERCEL !== "true") return event;

  const delivery = await handleOtpSend({ phone, otp, idempotencyKey: String(event._id) });
  if (!delivery.success) {
    await OutboxEvent.updateOne(
      { _id: event._id },
      { $set: { status: "failed", payload: null, payloadPurgedAt: new Date(), lastError: delivery.message || "OTP delivery failed" } },
    );
    throw new Error(delivery.message || "OTP delivery failed");
  }

  await OutboxEvent.updateOne(
    { _id: event._id },
    { $set: { status: "done", payload: null, payloadPurgedAt: new Date(), lockedAt: null, claimedBy: null, lastError: null } },
  );
  return event;
};
