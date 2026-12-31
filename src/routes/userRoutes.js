import express from "express";
import { initRegistration, verifyPhoneOtp, resendPhoneOtp, cancelRegistration, completeRegistration, logout, signInUsingOtp, SignInVerifyPhoneOtp, signIn, forgotPasswordPhone, forgotPasswordPhoneVerify, forgotPasswordUpdate, handleDeleteAccount } from "../controllers/userControllers.js";
import userAuth from "../middleware/userAuth.js";
import forgotPasswordAuth from "../middleware/forgotPasswordAuth.js";
import registrationAuth from "../middleware/registrationAuth.js";
// Fix C2: bind OTP verification endpoints to their specific purpose claims.
import requirePurpose from "../middleware/requirePurpose.js";

const router = express.Router();

router.post("/init-registration", initRegistration);
router.post("/verify-phone", registrationAuth, verifyPhoneOtp);
// Resend is scoped to the temporary registration session, not a caller supplied phone alone.
router.post("/resend-phone-otp", registrationAuth, resendPhoneOtp);
router.post("/cancel-registration", registrationAuth, cancelRegistration);
router.post("/complete-registration", registrationAuth, completeRegistration);

// Password sign-in accepts email or phone as `username`.
router.post("/email/sign-in", signIn);
// Canonical password-login route; accepts either phone or email in `username`.
// Keep the old email path as a compatibility alias for existing clients.
router.post("/password/sign-in", signIn);

// sign-in with phone
router.post("/phone/sign-in", signInUsingOtp);
// Fix C2: new login OTP tokens cannot be replayed on the password-recovery verifier; legacy tokens remain accepted during rollout.
router.post("/phone/otp", requirePurpose("login_phone_verification", "phone_verification"), forgotPasswordAuth, SignInVerifyPhoneOtp);
// [DEPRECATED C2] Original route retained for backward compatibility; the guarded route above handles current requests first.
router.post("/phone/otp", forgotPasswordAuth, SignInVerifyPhoneOtp);

router.post("/forgot-password/phone", forgotPasswordPhone);
// Fix C2: new recovery OTP tokens cannot be replayed on the login verifier; legacy tokens remain accepted during rollout.
router.post("/forgot-password/otp", requirePurpose("forgot_phone_verification", "phone_verification"), forgotPasswordAuth, forgotPasswordPhoneVerify);
// [DEPRECATED C2] Original route retained for backward compatibility; the guarded route above handles current requests first.
router.post("/forgot-password/otp", forgotPasswordAuth, forgotPasswordPhoneVerify);
router.put("/forgot-password/password", forgotPasswordAuth, forgotPasswordUpdate);

router.delete("/delete/account", userAuth, handleDeleteAccount);
router.post("/logout", userAuth, logout);

export default router;
