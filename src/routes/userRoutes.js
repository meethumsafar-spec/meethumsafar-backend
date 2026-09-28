import express from "express";
import { initRegistration, verifyPhoneOtp, resendPhoneOtp, logout, signInUsingOtp, SignInVerifyPhoneOtp, signIn } from "../controllers/userControllers.js";
import userAuth from "../middleware/userAuth.js";

const router = express.Router();

router.post("/init-registration", initRegistration);
router.post("/verify-phone", userAuth, verifyPhoneOtp);
router.post("/resend-phone-otp", resendPhoneOtp);

// sign-in with email
router.post("/email/sign-in", signIn);

// sign-in with phone
router.post("/phone/sign-in", userAuth, signInUsingOtp);
router.post("/phone/otp", userAuth, SignInVerifyPhoneOtp);

router.post("/logout", userAuth, logout);

export default router;
