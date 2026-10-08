import express from "express";
import userAuth from "../middleware/userAuth.js";
import { handleSendMessage, handleGetMessages, handleMarkMessagesRead, handleReportMessage, handleGetChatThreads, handleUploadMediaImage } from "../controllers/chatControllers.js";
import { uploadMultiple } from "../middleware/upload.js";

const router = express.Router();

// Chat routes
router.post("/threads", userAuth, handleGetChatThreads);
router.post("/message", userAuth, handleSendMessage);
router.post("/media", userAuth, uploadMultiple("images", 2), handleUploadMediaImage);
router.get("/:threadId/messages", userAuth, handleGetMessages);
router.patch("/:threadId/read", userAuth, handleMarkMessagesRead);
router.post("/:threadId/messages/:messageId/report", userAuth, handleReportMessage);

export default router;