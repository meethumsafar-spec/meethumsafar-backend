import express from "express";
import userAuth from "../middleware/userAuth.js";
import { handleGetDislikedProfiles, handleGetMyLikes, handleGetProfiles, handleGetSingleProfile, handleGetSuperLikes, handleNearbyProfiles } from "../controllers/appControllers.js";
import { getLocationByGeo } from "../controllers/appControllers.js";
import { messageServiceHealth } from "../controllers/appControllers.js";

const router = express.Router();

router.get("/location/geo", getLocationByGeo);
router.get("/sms/health", messageServiceHealth);

router.get("/profile/nearby", userAuth, handleNearbyProfiles);
router.get("/profile/my-likes", userAuth, handleGetMyLikes);
router.get("/profile/super-likes", userAuth, handleGetSuperLikes);
router.get("/profile/my-dislikes", userAuth, handleGetDislikedProfiles);
router.get("/profile/:profileId", userAuth, handleGetSingleProfile);
router.post("/profile/discover", userAuth, handleGetProfiles);

export default router;