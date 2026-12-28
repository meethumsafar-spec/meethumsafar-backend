import express from "express";
import userAuth from "../middleware/profileAuth.js";
import {
    getProfile,
    handleUpdateBasicDetails,
    handleUpdateWorkEducation,
    handleUpdateInterests,
    handleDatingPreferences,
    handleLifeStyle,
    handleUpdateLocation,
    handleUpdatePrompts,
    handleUploadProfileImages,
    handleUpdatePassword,
    handlePreferences
} from "../controllers/userProfileController.js";
import { uploadMultiple, uploadConcurrencyGuard } from "../middleware/upload.js";

const router = express.Router();

router.get("/", userAuth, getProfile);
router.patch("/basic", userAuth, handleUpdateBasicDetails);
router.patch("/work", userAuth, handleUpdateWorkEducation);
router.patch("/interests", userAuth, handleUpdateInterests);
router.patch("/preferences", userAuth, handleDatingPreferences);
router.patch("/lifestyle", userAuth, handleLifeStyle);
router.patch("/location", userAuth, handleUpdateLocation);
router.patch("/prompts", userAuth, handleUpdatePrompts);
router.patch("/password", userAuth, handleUpdatePassword);
router.patch("/preference", userAuth, handlePreferences);
router.post("/images", userAuth, uploadConcurrencyGuard, uploadMultiple("images", 6), handleUploadProfileImages);

export default router;
