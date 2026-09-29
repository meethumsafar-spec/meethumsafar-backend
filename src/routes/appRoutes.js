import express from "express";
import userAuth from "../middleware/userAuth.js";
import { handleGetProfiles, handleGetSingleProfile, handleNearbyProfiles } from "../controllers/appControllers.js";
import { getLocationByGeo } from "../controllers/appControllers.js";
import { messageServiceHealth } from "../controllers/appControllers.js";

const router = express.Router();

router.get("/location/geo", getLocationByGeo);
router.get("/sms/health", messageServiceHealth);

router.get("/profile/nearby", userAuth, handleNearbyProfiles);
router.get("/profile/:profileId", userAuth, handleGetSingleProfile);
router.post("/profile/discover", userAuth, handleGetProfiles);

export default router;