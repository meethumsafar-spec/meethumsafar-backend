import sendRes from "../utils/sendRes.js";
import User from "../models/User.js";
import { generateOtp, verifyOtp } from "../utils/otp.js";
import { generateToken } from "../utils/jwt.js";
import {
  removeAuthCookie,
  setAuthCookie,
} from "../utils/cookie.js";
import logger from "../utils/logger.js";
import BlockedToken from "../models/BlockedToken.js";
import { isValidEmail, isValidPhoneNumber } from "../validations/phone.js";
import { hashPassword, isValidPassword, validatePassword } from "../services/password.js";
import { getIOFromReq } from "../utils/getIoFromReq.js";
import { handleOtpSend } from "../services/twilioService.js";

/*
|--------------------------------------------------------------------------
| INIT REGISTRATION
|--------------------------------------------------------------------------
|
| 1. Validate phone
| 2. Check whether user already exists
| 3. Generate OTP
| 4. Create user
| 5. Generate temporary JWT
| 6. Set authentication cookie
|
*/

export const initRegistration = async (req, res) => {
  try {
    const { phone } = req.body || {};

    if (!phone) {
      return sendRes(
        res,
        400,
        false,
        "Phone number is required"
      );
    }

    const user = await User.findOne({ phone });

    if (user && user.profileStage === "complete") {
      return sendRes(
        res,
        400,
        false,
        "User already exists"
      );
    }

    const { code, expiresAt } = generateOtp(3);
    setImmediate(async () => await handleOtpSend({ phone, otp: code }));

    const newUser = await User.findOneAndUpdate(
      { phone },
      {
        $set: {
          otp: {
            code,
            expiresAt,
            attempts: 0,
          },
          isPhoneVerified: false,
        },
      },
      {
        new: true,
        upsert: true,
        runValidators: true,
      },
    );

    /*
    |--------------------------------------------------------------------------
    | Temporary registration token
    |--------------------------------------------------------------------------
    */

    const accessToken = generateToken({
      id: newUser._id.toString(),
      role: "user",
      purpose: "account_verification",
    });

    setAuthCookie(res, accessToken);

    /*
    |--------------------------------------------------------------------------
    | TODO: Send OTP through SMS provider
    |--------------------------------------------------------------------------
    |
    | await sendSms(phone, code);
    |
    */

    logger.info(
      {
        userId: newUser._id.toString(),
        phone,
      },
      "Registration initialized"
    );

    return sendRes(
      res,
      201,
      true,
      "OTP sent successfully."
    );
  } catch (error) {
    logger.error(error);

    return sendRes(
      res,
      500,
      false,
      error.message
    );
  }
};

/*
|--------------------------------------------------------------------------
| VERIFY PHONE OTP
|--------------------------------------------------------------------------
|
| Maximum attempts: 3
|
| Wrong OTP:
|   attempts + 1
|
| Third wrong OTP:
|   invalidate OTP
|   blacklist temporary JWT
|   remove auth cookie
|
| Correct OTP:
|   mark phone verified
|   clear OTP
|
*/

export const verifyPhoneOtp = async (req, res) => {
  try {
    const {
      id,
      tokenId,
      exp,
    } = req.user || {};

    const { code } = req.body || {};

    /*
    |--------------------------------------------------------------------------
    | Authentication
    |--------------------------------------------------------------------------
    */

    if (!id) {
      return sendRes(
        res,
        401,
        false,
        "Authentication required"
      );
    }

    /*
    |--------------------------------------------------------------------------
    | Validate OTP
    |--------------------------------------------------------------------------
    */

    if (!code) {
      return sendRes(
        res,
        400,
        false,
        "OTP code is required"
      );
    }

    const otpCode = String(code).trim();

    if (!/^\d{6}$/.test(otpCode)) {
      return sendRes(
        res,
        400,
        false,
        "OTP must be a valid 6-digit code"
      );
    }

    /*
    |--------------------------------------------------------------------------
    | Find User
    |--------------------------------------------------------------------------
    */

    const user = await User.findById(id).select(
      "phone otp isPhoneVerified"
    );

    if (!user) {
      return sendRes(
        res,
        404,
        false,
        "User not found"
      );
    }

    /*
    |--------------------------------------------------------------------------
    | Already verified
    |--------------------------------------------------------------------------
    */

    if (user.isPhoneVerified) {
      return sendRes(
        res,
        400,
        false,
        "Phone number is already verified"
      );
    }

    /*
    |--------------------------------------------------------------------------
    | Check OTP existence
    |--------------------------------------------------------------------------
    */

    if (
      !user.otp?.code ||
      !user.otp?.expiresAt
    ) {
      return sendRes(
        res,
        400,
        false,
        "OTP expired or not found. Please request a new OTP."
      );
    }

    /*
    |--------------------------------------------------------------------------
    | Check OTP
    |--------------------------------------------------------------------------
    */

    const isValidOtp = verifyOtp(
      user.otp,
      otpCode
    );

    /*
    |--------------------------------------------------------------------------
    | INVALID OTP
    |--------------------------------------------------------------------------
    */

    if (!isValidOtp) {
      user.otp.attempts =
        (user.otp.attempts || 0) + 1;

      /*
      |--------------------------------------------------------------------------
      | Maximum attempts reached
      |--------------------------------------------------------------------------
      */

      if (user.otp.attempts >= 3) {
        /*
        | Invalidate OTP
        */

        user.otp.code = null;
        user.otp.expiresAt = null;

        await user.save();

        /*
        | Blacklist current JWT
        */

        if (tokenId && exp) {
          await BlockedToken.create({
            jti: tokenId,
            userId: id,
            expiresAt: new Date(exp * 1000),
          });
        }

        removeAuthCookie(res);

        logger.warn(
          {
            userId: id,
          },
          "Maximum OTP attempts exceeded"
        );

        return sendRes(
          res,
          400,
          false,
          "Maximum OTP attempts exceeded. Please request a new OTP."
        );
      }

      await user.save();

      const remainingAttempts =
        3 - user.otp.attempts;

      return sendRes(
        res,
        400,
        false,
        `Invalid OTP. ${remainingAttempts} attempt${
          remainingAttempts === 1 ? "" : "s"
        } remaining.`
      );
    }

    /*
    |--------------------------------------------------------------------------
    | OTP VERIFIED
    |--------------------------------------------------------------------------
    */

    user.isPhoneVerified = true;

    /*
    | Clear OTP after successful verification
    */

    user.profileStage = "password";
    user.otp.code = null;
    user.otp.expiresAt = null;
    user.otp.attempts = 0;

    await user.save();

    logger.info(
      {
        userId: id,
      },
      "Phone number verified successfully"
    );

    return sendRes(
      res,
      200,
      true,
      "Phone number verified successfully"
    );
  } catch (error) {
    logger.error(error);

    return sendRes(
      res,
      500,
      false,
      error.message
    );
  }
};

/*
|--------------------------------------------------------------------------
| RESEND PHONE OTP
|--------------------------------------------------------------------------
|
| 1. Authenticate using existing registration token
| 2. Make sure phone is not verified
| 3. Generate new OTP
| 4. Reset attempts
|
*/

export const resendPhoneOtp = async (req, res) => {
  try {
    const { phone } = req.body || {};

    if (!phone) {
      return sendRes(
        res,
        400,
        false,
        "Phone number is required"
      );
    }

    const user = await User.findOne({
      phone,
    });

    if (!user) {
      return sendRes(
        res,
        404,
        false,
        "User not found"
      );
    }

    if (user.isPhoneVerified) {
      return sendRes(
        res,
        400,
        false,
        "Phone number is already verified"
      );
    }

    /*
    |--------------------------------------------------------------------------
    | Generate new OTP
    |--------------------------------------------------------------------------
    */

    const { code, expiresAt } = generateOtp(3);
    setImmediate(async () => await handleOtpSend({ phone, otp: code }));

    user.otp = {
      code,
      expiresAt,
      attempts: 0,
    };

    await user.save();

    /*
    |--------------------------------------------------------------------------
    | Generate NEW temporary token
    |--------------------------------------------------------------------------
    */

    const accessToken = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "phone_verification",
    });

    setAuthCookie(res, accessToken);

    /*
    |--------------------------------------------------------------------------
    | TODO: Send OTP via SMS
    |--------------------------------------------------------------------------
    */

    logger.info(
      {
        userId: user._id.toString(),
      },
      "New phone OTP generated"
    );

    return sendRes(
      res,
      200,
      true,
      "OTP sent successfully"
    );
  } catch (error) {
    logger.error(error);

    return sendRes(
      res,
      500,
      false,
      error.message
    );
  }
};

export const signIn = async (req, res) => {
  try {
    const { username, password } = req.body || {};

    if (!username || !password) {
      return sendRes(res, 400, false, "Username and password are required");
    }

    const isValidPhone = isValidPhoneNumber(username);
    const isEmail = isValidEmail(username);

    if (!isValidPhone && !isEmail) {
      return sendRes(res, 400, false, "Invalid username");
    }

    const validPassword = isValidPassword(password);

    if (!validPassword) {
      return sendRes(res, 400, false, "Invalid password-");
    }

    const user = isValidPhone
    ? await User.findOne({ phone: username }).select("password _id")
    : await User.findOne({ email: username }).select("password _id");

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }
    const isPasswordValid = await validatePassword(password, user.password);

    if (!isPasswordValid) {
      return sendRes(res, 400, false, "Invalid password");
    }

    const accessToken = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "grant_access",
    });

    setAuthCookie(res, accessToken);

    return sendRes(res, 200, true, "Logged in successfully");

  } catch (error) {
    logger.error(error);
    sendRes(res, 500, false, "Internal server error");
  }
};

// TODO: Sign in using OTP
export const signInUsingOtp = async (req, res) => {
  try {
    const { phone } = req.body || {};

    if (!phone || !isValidPhoneNumber(phone)) {
      return sendRes(res, 400, false, "Valid phone number is required");
    }

    const user = await User.findOne({ phone });

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    if (user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }

    const { code, expiresAt } = generateOtp();
    setImmediate(async () => await handleOtpSend({ phone, otp: code }));
    user.otp = {
      code,
      expiresAt,
      attempts: 0,
    };

    await user.save();

    const token = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "phone_verification",
    });

    setAuthCookie(res, token);

    // await sendSms(phone, code);

    logger.info(
      { userId: user._id.toString() },
      "Sign in OTP generated"
    );

    return sendRes(res, 200, true, "OTP sent successfully");
  } catch (error) {
    logger.error(error);
    return sendRes(res, 500, false, "Internal server error");
  }
};

export const SignInVerifyPhoneOtp = async (req, res) => {
  try {
    const { code } = req.body || {};

    if (!code || !/^\d{6}$/.test(code)) {
      return sendRes(res, 400, false, "Valid OTP is required");
    }

    const { id, purpose } = req.user || {};

    if (!id || purpose !== "phone_verification") {
      return sendRes(res, 401, false, "Invalid verification session");
    }

    const user = await User.findById(id).select("otp status");

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    if (user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }

    if (!user.otp?.code || !user.otp?.expiresAt) {
      return sendRes(res, 400, false, "OTP not found or expired");
    }

    if (user.otp.attempts >= 3) {
      user.otp = undefined;
      await user.save();
      removeAuthCookie(res);
      return sendRes(res, 429, false, "Too many invalid OTP attempts");
    }

    const isValid = verifyOtp(user.otp, code);

    if (!isValid) {
      user.otp.attempts += 1;
      await user.save();
      return sendRes(res, 400, false, "Invalid or expired OTP");
    }

    user.isPhoneVerified = true;
    user.otp = undefined;
    await user.save();

    const accessToken = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "grant_access",
    });

    setAuthCookie(res, accessToken);

    logger.info(
      { userId: user._id.toString() },
      "Phone verification successful"
    );

    return sendRes(res, 200, true, "Phone number verified successfully");
  } catch (error) {
    logger.error(error);
    return sendRes(res, 500, false, "Internal server error");
  }
};

// TODO: Forgot password with phone
export const forgotPasswordPhone = async (req, res) => {
  try {
    const { phone } = req.body || {};

    if (!phone || !isValidPhoneNumber(phone)) {
      return sendRes(res, 400, false, "Valid phone number is required");
    }

    const user = await User.findOne({ phone });

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    if (user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }

    const { code, expiresAt } = generateOtp();
    setImmediate(async () => await handleOtpSend({ phone, otp: code }));

    user.otp = {
      code,
      expiresAt,
      attempts: 0,
    };

    await user.save();

    const token = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "phone_verification",
    })

    setAuthCookie(res, token);

    // await sendSms(phone, code);

    logger.info(
      { userId: user._id.toString() },
      "Forgot password OTP generated"
    );

    return sendRes(res, 200, true, "OTP sent successfully");

  } catch (error) {
    logger.error(error);
    return sendRes(res, 500, false, "Internal server error");
  }
};

export const forgotPasswordPhoneVerify = async (req, res) => {
  try {
    const { code } = req.body || {};

    if (!code || !/^\d{6}$/.test(code)) {
      return sendRes(res, 400, false, "Valid OTP is required");
    }

    const { id, purpose } = req.user || {};

    if (!id || purpose !== "phone_verification") {
      return sendRes(res, 401, false, "Invalid verification session");
    }

    const user = await User.findById(id).select("otp status");

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    if (user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }

    if (!user.otp?.code || !user.otp?.expiresAt) {
      return sendRes(res, 400, false, "OTP not found or expired");
    }

    if (user.otp.attempts >= 3) {
      user.otp = undefined;
      await user.save();
      removeAuthCookie(res);
      return sendRes(res, 429, false, "Too many invalid OTP attempts");
    }

    const isValid = verifyOtp(user.otp, code);

    if (!isValid) {
      user.otp.attempts += 1;
      await user.save();
      return sendRes(res, 400, false, "Invalid or expired OTP");
    }

    const accessToken = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "grant_access_password",
    });

    setAuthCookie(res, accessToken);

    logger.info(
      { userId: user._id.toString() },
      "Phone verification successful"
    );

    return sendRes(res, 200, true, "Phone number verified successfully");
  } catch (error) {
    logger.error(error);
    return sendRes(res, 500, false, "Internal server error");
  }
};

export const forgotPasswordUpdate = async (req, res) => {
  try {
    const { password, confirmPassword } = req.body || {};
    const { id, purpose } = req.user || {};

    if (!id || purpose !== "grant_access_password") {
      return sendRes(res, 401, false, "Invalid verification session");
    }

    if (password !== confirmPassword) {
      return sendRes(res, 400, false, "Passwords do not match");
    }

    const validPassword = isValidPassword(password);

    if (!validPassword) {
      return sendRes(res, 400, false, "Password must be at least 8 characters long");
    }

    const user = await User.findById(id).select("password");

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    user.password = await hashPassword(password);
    await user.save();

    logger.info(
      { userId: user._id.toString() },
      "Password updated successfully"
    );

    removeAuthCookie(res);

    return sendRes(res, 200, true, "Password updated successfully");
  } catch (error) {
    logger.error(error);
    return sendRes(res, 500, false, "Internal server error");
  }
};

export const handleDeleteAccount = async (req, res) => {
  try {
    const { id } = req.user || {};

    if (!id) {
      return sendRes(res, 401, false, "Authentication required");
    }

    const user = await User.findById(id);

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    if (user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }

    user.status = "deleted";
    await user.save();

    logger.info(
      { userId: user._id.toString() },
      "Account deleted successfully"
    );

    return sendRes(res, 200, true, "Account deleted successfully");
  } catch (error) {
    logger.error(error);
    return sendRes(res, 500, false, "Internal server error");
  }
}

/*
|--------------------------------------------------------------------------
| LOGOUT
|--------------------------------------------------------------------------
*/

export const logout = async (req, res) => {
  try {
    const { id, tokenId, exp } = req.user || {};
    const { socketId } = req.body || {};

    /*
    |--------------------------------------------------------------------------
    | No authenticated token: just clear the cookie
    |--------------------------------------------------------------------------
    */
    if (!id || !tokenId || !exp) {
      removeAuthCookie(res);
      return sendRes(res, 200, true, "Logged out successfully");
    }

    /*
    |--------------------------------------------------------------------------
    | 1. Blacklist the JWT FIRST, so a reconnect with it is rejected.
    |    Upsert makes a double logout safe (no duplicate jti error).
    |--------------------------------------------------------------------------
    */
    await BlockedToken.updateOne(
      { jti: tokenId },
      {
        $setOnInsert: {
          jti: tokenId,
          userId: id,
          expiresAt: new Date(exp * 1000),
        },
      },
      { upsert: true },
    );

    /*
    |--------------------------------------------------------------------------
    | 2. Close the live socket(s). SocketUserLeave runs on "disconnect" and
    |    handles User.socketId and the offline broadcast, so don't touch
    |    socketId here. A failure here must not fail the logout.
    |--------------------------------------------------------------------------
    */
    try {
      const io = getIOFromReq(req);

      if (io) {
        if (socketId) {
          // This device only. Verify the socket belongs to the caller.
          const socket = io.sockets.sockets.get(socketId);

          if (socket && String(socket.user?.id) === String(id)) {
            socket.disconnect(true);
          }
        } else {
          // No socket id sent: close all of this user's sockets
          io.in(String(id)).disconnectSockets(true);
        }
      }
    } catch (socketError) {
      logger.error(
        { error: socketError.message, userId: id },
        "Logout: failed to disconnect socket",
      );
    }

    /*
    |--------------------------------------------------------------------------
    | 3. Remove cookie
    |--------------------------------------------------------------------------
    */
    removeAuthCookie(res);

    logger.info({ userId: id }, "User logged out successfully");

    return sendRes(res, 200, true, "Logged out successfully");
  } catch (error) {
    logger.error(
      { error: error.message, stack: error.stack },
      "Failed to logout",
    );

    return sendRes(res, 500, false, "Internal server error");
  }
};
