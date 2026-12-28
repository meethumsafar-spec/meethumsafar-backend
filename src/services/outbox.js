import OutboxEvent from "../models/OutboxEvent.js";

// Persist work before responding so a process restart cannot erase the task.
export const enqueueOutboxEvent = async (type, payload, dedupeKey = null) => {
  if (!dedupeKey) {
    return OutboxEvent.create({ type, payload, status: "pending", availableAt: new Date() });
  }

  try {
    return await OutboxEvent.findOneAndUpdate(
      { dedupeKey },
      { $setOnInsert: { type, payload, status: "pending", availableAt: new Date(), dedupeKey } },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
    );
  } catch (error) {
    // A simultaneous retry can win the unique dedupe-key insert. Treat that
    // as the already-queued event instead of failing the successful action.
    if (error?.code === 11000) return OutboxEvent.findOne({ dedupeKey });
    throw error;
  }
};
