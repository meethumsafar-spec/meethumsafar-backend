import express from "express";
import { initRegistration, verifyPhoneOtp, resendPhoneOtp, logout, signInUsingOtp, SignInVerifyPhoneOtp, signIn, forgotPasswordPhone, forgotPasswordPhoneVerify, forgotPasswordUpdate, handleDeleteAccount } from "../controllers/userControllers.js";
import userAuth from "../middleware/userAuth.js";
import forgotPasswordAuth from "../middleware/forgotPasswordAuth.js";

const router = express.Router();

router.post("/init-registration", initRegistration);
router.post("/verify-phone", userAuth, verifyPhoneOtp);
router.post("/resend-phone-otp", resendPhoneOtp);

// sign-in with email
router.post("/email/sign-in", signIn);

// sign-in with phone
router.post("/phone/sign-in", signInUsingOtp);
router.post("/phone/otp", forgotPasswordAuth, SignInVerifyPhoneOtp);

router.post("/forgot-password/phone", forgotPasswordPhone);
router.post("/forgot-password/otp", forgotPasswordAuth, forgotPasswordPhoneVerify);
router.put("/forgot-password/password", forgotPasswordAuth, forgotPasswordUpdate);

router.delete("/delete/account", userAuth, handleDeleteAccount);
router.post("/logout", userAuth, logout);

export default router;
