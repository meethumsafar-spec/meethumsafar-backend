import express from "express";
import userAuth from "../middleware/userAuth.js";
import { getReferralCode } from "../controllers/referralController.js";

const router = express.Router();

router.get("/", userAuth, getReferralCode);

export default router;