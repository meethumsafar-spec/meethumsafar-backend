import express from "express";
import { handleCreateContactUs, handleCreateReportIncident, handleGetContactUs, handleGetReportIncidents } from "../controllers/helpController.js";
import userAuth from "../middleware/userAuth.js";

const router = express.Router();

router.post("/contact-us", userAuth, handleCreateContactUs);
router.get("/contact-us", userAuth, handleGetContactUs);

router.post("/report-incident", userAuth, handleCreateReportIncident);
router.get("/report-incident", userAuth, handleGetReportIncidents);

export default router;