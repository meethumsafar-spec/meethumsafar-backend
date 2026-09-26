import express from "express";

import {
  initRegistration,
  verifyPhoneOtp,
  resendPhoneOtp,
  logout,
} from "../controllers/userControllers.js";

import userAuth from "../middleware/userAuth.js";

const router = express.Router();

/*
|--------------------------------------------------------------------------
| Registration
|--------------------------------------------------------------------------
*/

router.post(
  "/init-registration",
  initRegistration
);

/*
|--------------------------------------------------------------------------
| Phone Verification
|--------------------------------------------------------------------------
*/

router.post(
  "/verify-phone",
  userAuth,
  verifyPhoneOtp
);

/*
|--------------------------------------------------------------------------
| Resend OTP
|--------------------------------------------------------------------------
*/

router.post(
  "/resend-phone-otp",
  resendPhoneOtp
);

/*
|--------------------------------------------------------------------------
| Logout
|--------------------------------------------------------------------------
*/

router.post(
  "/logout",
  userAuth,
  logout
);

export default router;