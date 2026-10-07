import express from "express";
import { getMatches, unmatch } from "../controllers/matchControllers.js";
import userAuth from "../middleware/userAuth.js";

const router = express.Router();

router.get("/", userAuth, getMatches);
router.patch("/:matchId/unmatch", userAuth, unmatch);

export default router;