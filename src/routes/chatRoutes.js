import express from "express";
import userAuth from "../middleware/userAuth.js";
import { handleSendMessage, handleGetMessages, handleMarkMessagesRead, handleReportMessage, handleGetChatThreads } from "../controllers/chatControllers.js";

const router = express.Router();

// Chat routes
router.post("/threads", userAuth, handleGetChatThreads);
router.post("/message", userAuth, handleSendMessage);
router.get("/:threadId/messages", userAuth, handleGetMessages);
router.patch("/:threadId/read", userAuth, handleMarkMessagesRead);
router.post("/:threadId/messages/:messageId/report", userAuth, handleReportMessage);

export default router;