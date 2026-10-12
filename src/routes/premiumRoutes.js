
import { Router } from "express";
import { getMyPremiumData } from "../controllers/premiumController.js";
import authMiddleware from "../middleware/userAuth.js";

const router = Router();

router.get("/me", authMiddleware, getMyPremiumData);

export default router;