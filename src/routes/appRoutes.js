import express from "express";
import userAuth from "../middleware/userAuth.js";
import { handleGetDislikedProfiles, handleGetMyLikes, handleGetProfiles, handleGetSingleProfile, handleGetSuperLikes, handleNearbyProfiles } from "../controllers/appControllers.js";
import { getLocationByGeo } from "../controllers/appControllers.js";
import { messageServiceHealth } from "../controllers/appControllers.js";
import { discoverGuestProfiles, getGuestDiscoverySession, markGuestProfileSeen } from "../controllers/guestDiscoveryController.js";

const router = express.Router();

router.get("/location/geo", getLocationByGeo);
router.get("/sms/health", messageServiceHealth);

// Guest browsing uses its own persistent guest cookie and never calls the
// authenticated interaction/reject endpoints. Count a card only after the
// client reports that it actually became visible.
router.get("/guest/session", getGuestDiscoverySession);
router.post("/guest/profile/discover", discoverGuestProfiles);
router.post("/guest/profile/seen", markGuestProfileSeen);

router.get("/profile/nearby", userAuth, handleNearbyProfiles);
router.get("/profile/my-likes", userAuth, handleGetMyLikes);
router.get("/profile/super-likes", userAuth, handleGetSuperLikes);
router.get("/profile/my-dislikes", userAuth, handleGetDislikedProfiles);
router.get("/profile/:profileId", userAuth, handleGetSingleProfile);
router.post("/profile/discover", userAuth, handleGetProfiles);

export default router;
