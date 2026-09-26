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
import { isValidPassword, validatePassword } from "../services/password.js";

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

    if (user) {
      return sendRes(
        res,
        400,
        false,
        "User already exists"
      );
    }

    const { code, expiresAt } = generateOtp(3);

    const newUser = await User.create({
      phone,
      otp: {
        code,
        expiresAt,
        attempts: 0,
      },
      isPhoneVerified: false,
    });

    /*
    |--------------------------------------------------------------------------
    | Temporary registration token
    |--------------------------------------------------------------------------
    */

    const accessToken = generateToken({
      id: newUser._id.toString(),
      role: "user",
      purpose: "phone_verification",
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
      "Registration initialized. OTP sent successfully."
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
    const isValidEmail = isValidEmail(username);

    if (!isValidPhone && !isValidEmail) {
      return sendRes(res, 400, false, "Invalid username");
    }

    const validPassword = isValidPassword(password);

    if (!validPassword) {
      return sendRes(res, 400, false, "Invalid password");
    }

    const user = isValidPhone
      ? await User.findOne({ phone: username })
      : await User.findOne({ email: username });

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
    });

    setAuthCookie(res, accessToken);

    return sendRes(res, 200, true, "Logged in successfully");

  } catch (error) {
    logger.error(error);
    sendRes(res, 500, false, "Internal server error");
  }
};

/*
|--------------------------------------------------------------------------
| LOGOUT
|--------------------------------------------------------------------------
*/

export const logout = async (req, res) => {
  try {
    const {
      id,
      tokenId,
      exp,
    } = req.user || {};

    /*
    |--------------------------------------------------------------------------
    | No authenticated token
    |--------------------------------------------------------------------------
    */

    if (!id || !tokenId || !exp) {
      removeAuthCookie(res);

      return sendRes(
        res,
        200,
        true,
        "Logged out successfully"
      );
    }

    /*
    |--------------------------------------------------------------------------
    | Blacklist JWT until its natural expiration
    |--------------------------------------------------------------------------
    */

    await BlockedToken.create({
      jti: tokenId,
      userId: id,
      expiresAt: new Date(exp * 1000),
    });

    /*
    |--------------------------------------------------------------------------
    | Remove cookie
    |--------------------------------------------------------------------------
    */

    removeAuthCookie(res);

    logger.info(
      {
        userId: id,
      },
      "User logged out successfully"
    );

    return sendRes(
      res,
      200,
      true,
      "Logged out successfully"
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
