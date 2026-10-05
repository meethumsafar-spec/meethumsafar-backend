import express from "express";
import userAuth from "../middleware/userAuth.js";
import { handleLike, handleReject, handleSuperlike } from "../controllers/interactionControllers.js";

const router = express.Router();

// Dating interaction routes
router.post("/like", userAuth, handleLike);
router.post("/reject", userAuth, handleReject);
router.post("/super-like", userAuth, handleSuperlike);

export default router;