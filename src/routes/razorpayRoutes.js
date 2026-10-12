
import express from "express";
import { createRzOrder, handleRzWebhook } from "../controllers/razorpayController.js";
import Auth from "../middleware/userAuth.js";

const router = express.Router();

router.post("/create-order", Auth, createRzOrder);

export default router;