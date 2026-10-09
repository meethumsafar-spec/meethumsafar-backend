import express from "express";
import userAuth from "../middleware/userAuth.js";
import { handleBlockUser, handleUnblockUser } from "../controllers/blockControllers.js";

const router = express.Router();

router.post("/block", userAuth, handleBlockUser);
router.post("/unblock", userAuth, handleUnblockUser);

export default router;