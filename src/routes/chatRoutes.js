import express from "express";
import userAuth from "../middleware/userAuth.js";
import { handleSendMessage, handleGetMessages, handleMarkMessagesRead, handleReportMessage, handleGetChatThreads, handleUploadMediaImage, handleEditMessage, handleDeleteMessage, handleUploadMediaAudio } from "../controllers/chatControllers.js";
import { uploadMultiple, uploadMultipleAudio, uploadSingle, uploadSingleAudio, uploadConcurrencyGuard } from "../middleware/upload.js";

const router = express.Router();

// Chat routes
router.post("/threads", userAuth, handleGetChatThreads);
router.post("/message", userAuth, handleSendMessage);
router.post("/media", userAuth, uploadConcurrencyGuard, uploadMultiple("images", 2), handleUploadMediaImage);
router.post("/media/audio", userAuth, uploadConcurrencyGuard, uploadMultipleAudio("audio", 1), handleUploadMediaAudio);
router.get("/:threadId/messages", userAuth, handleGetMessages);
router.patch("/:threadId/read", userAuth, handleMarkMessagesRead);
router.post("/:threadId/messages/:messageId/report", userAuth, handleReportMessage);

router.put("/:threadId/message/:messageId", userAuth, handleEditMessage);
router.delete("/:threadId/message/:messageId", userAuth, handleDeleteMessage);

export default router;
