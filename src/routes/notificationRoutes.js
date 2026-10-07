import express from "express";
import {
    handleGetNotifications,
    handleMarkAsReadById,
    handleMarkAllAsRead
} from "../controllers/notificationController.js"; // Update path to your controller file
import userAuth from "../middleware/userAuth.js"; // Update path to your auth middleware

const router = express.Router();

router.get("/", userAuth, handleGetNotifications);
router.patch("/read-all", userAuth, handleMarkAllAsRead);
router.patch("/:id/read", userAuth, handleMarkAsReadById);

export default router;