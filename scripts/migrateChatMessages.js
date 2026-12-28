import mongoose from "mongoose";
import env from "../src/config/env.js";
import Chat from "../src/models/Chat.js";
import ChatMessage from "../src/models/ChatMessage.js";
import ChatThread from "../src/models/chatThread.js";

// Copy legacy embedded messages into the indexed message collection before
// deploying the new chat handlers. Source arrays are intentionally preserved.
const migrateChatMessages = async () => {
  await mongoose.connect(env.MONGODB_URI);
  let copied = 0;

  try {
    const chats = Chat.find({ "messages.0": { $exists: true } })
      .select("_id threadId messages")
      .lean()
      .cursor();

    for await (const chat of chats) {
      if (!chat.threadId || !chat.messages?.length) continue;

      for (let offset = 0; offset < chat.messages.length; offset += 500) {
        const batch = chat.messages.slice(offset, offset + 500);
        const operations = batch.map((message) => ({
          updateOne: {
            filter: { _id: message._id },
            update: {
              $setOnInsert: {
                _id: message._id,
                threadId: chat.threadId,
                senderProfileId: message.senderProfileId,
                message: message.message,
                type: message.type,
                mediaUrl: message.mediaUrl,
                isEdited: message.isEdited,
                isDeleted: message.isDeleted,
                isRead: message.isRead,
                readAt: message.readAt,
                reports: message.reports || [],
                createdAt: message.createdAt,
                updatedAt: message.updatedAt,
              },
            },
            upsert: true,
          },
        }));

        if (operations.length) {
          const result = await ChatMessage.bulkWrite(operations, { ordered: false });
          copied += result.upsertedCount || 0;
        }
      }

      // Move the visible preview onto ChatThread too; embedded Chat documents
      // remain untouched as a rollback/archive copy.
      if (chat.lastMessageAt) {
        await ChatThread.updateOne(
          {
            _id: chat.threadId,
            $or: [
              { lastMessageAt: null },
              { lastMessageAt: { $lt: chat.lastMessageAt } },
            ],
          },
          { $set: { lastMessage: chat.lastMessage, lastMessageAt: chat.lastMessageAt } },
        );
      }
    }

    console.log(`Legacy message migration complete; inserted ${copied} messages.`);
  } finally {
    await mongoose.disconnect();
  }
};

migrateChatMessages().catch((error) => {
  console.error("Legacy message migration failed:", error.message);
  process.exitCode = 1;
});
