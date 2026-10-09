import express from "express";
import userAuth from "../middleware/userAuth.js";
import { handleBlockUser, handleUnblockUser } from "../controllers/blockControllers.js";

const router = express.Router();

router.post("/:profileId/block", userAuth, handleBlockUser);
router.post("/:profileId/unblock", userAuth, handleUnblockUser);

export default router;