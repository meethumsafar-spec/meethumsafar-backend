
import { Router } from "express";
import { getMyPremiumData, getMyBoosts } from "../controllers/premiumController.js";
import authMiddleware from "../middleware/userAuth.js";

const router = Router();

router.get("/me", authMiddleware, getMyPremiumData);
router.get("/boost", authMiddleware, getMyBoosts);

export default router;