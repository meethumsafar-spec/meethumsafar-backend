import sendRes from "../utils/sendRes.js";
import User from "../models/User.js";
// Fix E1: retain deleted phone ownership metadata outside the active users collection.
import DeletedPhone from "../models/DeletedPhone.js";
// [DEPRECATED A7] TTL constants were considered for call-site replacement, but existing generateOtp arguments remain unchanged.
/* import { generateOtp, verifyOtp, hashOtp, REGISTRATION_OTP_MINUTES, LOGIN_OTP_MINUTES, FORGOT_OTP_MINUTES } from "../utils/otp.js"; */
// Fix A1/A7: use OTP digest helpers while keeping the existing OTP generator call signatures unchanged.
import { generateOtp, verifyOtp, hashOtp } from "../utils/otp.js";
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
// Former direct outbox import retained for reference; OTP callers now use the deployment-aware delivery helper.
// import { enqueueOutboxEvent } from "../services/outbox.js";
import { enqueueOtpDelivery } from "../services/otpDelivery.js";
import Profile from "../models/profileSchema.js";
// Fix B3: track per-user password failures without adding a Redis dependency.
import { isLocked, recordFailure, reset as resetLoginFailures } from "../services/lockout.js";

// Fix E1: retain the documented 30-day default while allowing deployment-specific policy.
const getDeletedAccountRetentionDays = () => {
  const value = Number.parseInt(process.env.RETENTION_DAYS || "30", 10);
  return Number.isFinite(value) && value >= 0 ? value : 30;
};

// Fix E1/C1: avoid placing a full phone number in debug logs.
const maskPhoneForAuthLog = (phone) => `${phone.slice(0, 2)}******${phone.slice(-2)}`;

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
    // [DEPRECATED E1] Original input destructuring retained here as a comment after adding canonicalization.
    /* const { phone } = req.body || {}; */
    const { phone: submittedPhone } = req.body || {};

    // [DEPRECATED E1] Original presence-only validation did not validate the phone format.
    /* if (!phone) return sendRes(res, 400, false, "Phone number is required"); */
    if (!submittedPhone || !isValidPhoneNumber(submittedPhone)) {
      return sendRes(
        res,
        400,
        false,
        "Valid phone number is required"
      );
    }

    // Store and query one canonical Indian mobile format so spaces/hyphens do
    // not create lookup mismatches against the unique phone index.
    const phone = submittedPhone.replace(/[\s-]/g, "");

    // [DEPRECATED E1] Original lookup had no tombstone/retention migration path; retained for rollback reference.
    /* const user = await User.findOne({ phone }); */
    // Fix E1: identify existing users before applying lifecycle-specific branches.
    let user = await User.findOne({ phone });

    // Fix E1: record the actual decision inputs without logging the complete phone number.
    console.log({ phone: maskPhoneForAuthLog(phone), found: !!user, status: user?.status, stage: user?.profileStage, branch: "E1-debug" });

    // Fix E1: migrate legacy soft-deleted rows into the phone-retention registry and release the sparse unique phone key.
    if (user?.status === "deleted") {
      const deletedAt = user.deletedAt || user.updatedAt || new Date();
      await DeletedPhone.updateOne(
        { phone },
        { $setOnInsert: { phone, deletedAt, originalUserId: user._id } },
        { upsert: true, runValidators: true, setDefaultsOnInsert: true },
      );
      // [DEPRECATED E1] Setting an optional phone field to null can occupy the sparse unique key; keep this forbidden form documented.
      /* user.phone = null; */
      user.phone = undefined;
      await user.save();
      user = null;
    }

    // Fix E1: enforce the retention window before creating a fresh user identity for a tombstoned phone.
    const deletedPhone = await DeletedPhone.findOne({ phone }).lean();
    const retentionDays = getDeletedAccountRetentionDays();
    const retentionCutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    // Fix E1: apply tombstone retention only when no live User document owns this normalized phone.
    if (!user && deletedPhone && new Date(deletedPhone.deletedAt) > retentionCutoff) {
      return sendRes(res, 409, false, "ACCOUNT_DELETION_RETENTION_ACTIVE", {
        availableAt: new Date(new Date(deletedPhone.deletedAt).getTime() + retentionDays * 24 * 60 * 60 * 1000),
      });
    }

    if (user?.status === "blocked") {
      return sendRes(res, 403, false, "User account is not active");
    }

    // [DEPRECATED E1] Old duplicate check did not distinguish deleted records.
    /* if (user && user.profileStage === "complete") return sendRes(res, 400, false, "User already exists"); */
    // Fix E1: only active completed accounts are duplicates; the response follows sendRes's fixed envelope.
    if (user && user.status === "active" && user.profileStage === "complete") {
      return sendRes(res, 409, false, "ACCOUNT_EXISTS", { hint: "use_login" });
    }

    // Fix A7: document the three-minute registration TTL while preserving the existing generateOtp(3) call.
    const { code, expiresAt } = generateOtp(3);
    // [DEPRECATED E1] Phone-only update could race with a concurrent delete and return no matching user.
    /* User.findOneAndUpdate({ phone }, update, { upsert: !user, runValidators: true }); */
    // Fix E1: bind an existing-user OTP update to its observed status so delete/signup races fail cleanly.
    const registrationFilter = user
      ? { _id: user._id, phone, status: user.status }
      : { phone };
    const newUser = await User.findOneAndUpdate(
      registrationFilter,
      {
        $set: {
          // [DEPRECATED A1] New registrations no longer persist OTP plaintext in the User document.
          /* otp: { code, expiresAt, attempts: 0 }, */
          // Fix A1: persist only the one-way digest while keeping the plaintext in the short-lived outbox task for delivery.
          otp: { codeHash: hashOtp(code), expiresAt, attempts: 0 },
          isPhoneVerified: false,
        },
      },
      {
        // Mongoose 9: return the upserted/current document without deprecated `new: true`.
        returnDocument: "after",
        // Existing deleted records are reused only after the OTP is verified;
        // this avoids violating the unique phone index and preserves related
        // documents keyed by the existing user ID.
        upsert: !user,
        runValidators: true,
      },
    );
    // Fix E1: report a concurrent account-state transition instead of dereferencing a null update result.
    if (!newUser) return sendRes(res, 409, false, "ACCOUNT_STATE_CHANGED", { hint: "retry_registration" });
    // Former queue-only Vercel delivery retained for persistent-server rollback:
    // await enqueueOutboxEvent("otp.send", { phone, otp: code });
    await enqueueOtpDelivery(phone, code);

    /*
    |--------------------------------------------------------------------------
    | Temporary registration token
    |--------------------------------------------------------------------------
    */

    const accessToken = generateToken({
      id: newUser._id.toString(),
      role: "user",
      purpose: "account_verification",
      authVersion: newUser.authVersion || 0,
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

    // [DEPRECATED E1] Registration logs previously included the complete phone number.
    /* logger.info({ userId: newUser._id.toString(), phone }, "Registration initialized"); */
    // Fix E1: retain registration observability without writing a full phone number to logs.
    logger.info(
      {
        userId: newUser._id.toString(),
        phone: maskPhoneForAuthLog(phone),
      },
      "Registration initialized"
    );

    return sendRes(
      res,
      201,
      true,
      "OTP request queued for delivery."
    );
  } catch (error) {
    logger.error(error);

    // A concurrent registration can win the unique-phone upsert race.
    if (error?.code === 11000) {
      return sendRes(res, 409, false, "An account already exists for this phone number");
    }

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

    // Fix A1: explicitly load hidden OTP digest fields for new verification and legacy plaintext fallback.
    const user = await User.findById(id).select(
      "phone otp isPhoneVerified status deletedAt profileStage authVersion +otp.codeHash +otp.code +otp.expiresAt"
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

    if (user.status === "blocked") {
      return sendRes(res, 403, false, "User account is not active");
    }

    if (user.isPhoneVerified && user.status !== "deleted") {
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

    // [DEPRECATED A1] Legacy OTP existence check assumes every code is plaintext.
    /* if (!user.otp?.code || !user.otp?.expiresAt) return sendRes(res, 400, false, "OTP expired or not found. Please request a new OTP."); */
    // Fix A1: new rows validate their digest; old rows may still use the plaintext fallback.
    if ((!user.otp?.codeHash && !user.otp?.code) || !user.otp?.expiresAt) {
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

        // Fix A1: invalidate both digest and legacy plaintext after the attempt limit.
        user.otp.codeHash = undefined;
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

    const isReactivation = user.status === "deleted";
    if (isReactivation) {
      // Phone ownership is re-proven before restoring the existing identity.
      // Keep its profile stage and linked records; do not create a duplicate
      // User document with the same unique phone.
      user.status = "active";
      user.deletedAt = null;
    } else {
      user.profileStage = "password";
    }
    // Fix A1: clear the one-time digest after successful verification.
    user.otp.codeHash = undefined;
    user.otp.code = null;
    user.otp.expiresAt = null;
    user.otp.attempts = 0;

    await user.save();

    if (isReactivation && user.profileStage === "complete") {
      const accessToken = generateToken({
        id: user._id.toString(),
        role: "user",
        purpose: "grant_access",
        authVersion: user.authVersion || 0,
      });
      setAuthCookie(res, accessToken);
    }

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
    const { phone: submittedPhone } = req.body || {};
    const { id, purpose } = req.user || {};

    // A resend must prove possession of the account-verification session and
    // may only rotate the OTP for the phone number already bound to that user.
    if (!id || purpose !== "account_verification") {
      return sendRes(res, 401, false, "Valid registration session required");
    }

    if (!submittedPhone || !isValidPhoneNumber(submittedPhone)) {
      return sendRes(
        res,
        400,
        false,
        "Valid phone number is required"
      );
    }

    const phone = submittedPhone.replace(/[\s-]/g, "");

    // Fix A1: explicitly select OTP fields only where legacy retry logic needs them; new OTP writes use codeHash.
    const user = await User.findOne({ _id: id, phone }).select("phone otp isPhoneVerified authVersion");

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

    // [DEPRECATED A1] Old resend path stored OTP plaintext in users.otp.code.
    /*
    const { code, expiresAt } = generateOtp(3);
    user.otp = {
      code,
      expiresAt,
      attempts: 0,
    };
    */
    // Fix A7: keep the existing three-minute resend call; A1 changes only how the code is stored.
    const { code, expiresAt } = generateOtp(3);
    user.otp = { codeHash: hashOtp(code), expiresAt, attempts: 0 };

    await user.save();
    // Former queue-only Vercel delivery retained for persistent-server rollback:
    // await enqueueOutboxEvent("otp.send", { phone, otp: code });
    await enqueueOtpDelivery(phone, code);

    /*
    |--------------------------------------------------------------------------
    | Generate NEW temporary token
    |--------------------------------------------------------------------------
    */

    const accessToken = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "account_verification",
      authVersion: user.authVersion || 0,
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
      "OTP request queued for delivery."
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

// Clear the temporary verification cookie when the user chooses another phone.
// Keep the unverified account row so a later retry can reuse it safely.
export const cancelRegistration = async (req, res) => {
  const { id, purpose } = req.user || {};
  if (!id || purpose !== "account_verification") {
    return sendRes(res, 401, false, "Valid registration session required");
  }
  removeAuthCookie(res);
  return sendRes(res, 200, true, "Registration session cleared");
};

// Exchange the temporary registration token for a normal app session only
// after all required signup fields and photos are present.
export const completeRegistration = async (req, res) => {
  try {
    const { id, purpose } = req.user || {};
    if (!id || purpose !== "account_verification") {
      return sendRes(res, 401, false, "Valid registration session required");
    }

    const user = await User.findById(id).select("status isPhoneVerified profileStage authVersion +password");
    if (!user || user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }
    if (!user.isPhoneVerified) {
      return sendRes(res, 403, false, "Verify your phone number before completing signup");
    }
    if (!user.password) {
      return sendRes(res, 409, false, "Set a password before completing signup");
    }
    if (!["gallery", "personal-info", "prompts"].includes(user.profileStage)) {
      return sendRes(res, 409, false, "Finish the required signup steps before continuing");
    }

    const profile = await Profile.findOne({ userId: id }).select("fullName dob gender images").lean();
    if (!profile?.fullName || !profile?.dob || !profile?.gender || (profile.images?.length || 0) < 2) {
      return sendRes(res, 409, false, "Add your name, date of birth, two photos, and gender before continuing");
    }

    user.profileStage = "complete";
    user.lastLoginAt = new Date();
    await user.save();

    const accessToken = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "grant_access",
      authVersion: user.authVersion || 0,
    });
    setAuthCookie(res, accessToken);
    return sendRes(res, 200, true, "Signup completed");
  } catch (error) {
    logger.error(error);
    return sendRes(res, 500, false, "Unable to complete signup");
  }
};

export const signIn = async (req, res) => {
  try {
    const { username, password } = req.body || {};

    if (typeof username !== "string" || !username || typeof password !== "string" || !password) {
      return sendRes(res, 400, false, "Username and password are required");
    }

    const isValidPhone = isValidPhoneNumber(username);
    const isEmail = isValidEmail(username);

    if (!isValidPhone && !isEmail) {
      return sendRes(res, 400, false, "Invalid username");
    }

    // Strength rules apply when creating/changing a password, not at login;
    // otherwise a valid legacy password can become impossible to use.

    const normalizedUsername = isValidPhone ? username.replace(/[\s-]/g, "") : username.trim().toLowerCase();
    // [DEPRECATED B3] Prior projection requested password without the Mongoose + override and returned no hash.
    /* User.findOne({ phone: normalizedUsername }).select("password _id status isPhoneVerified authVersion"); */
    // Fix B3: explicitly select the hidden password hash needed by bcrypt verification.
    const user = isValidPhone
      ? await User.findOne({ phone: normalizedUsername }).select("+password _id status isPhoneVerified authVersion")
      : await User.findOne({ email: normalizedUsername }).select("+password _id status authVersion");

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    if (user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }

    if (isValidPhone && !user.isPhoneVerified) {
      return sendRes(res, 403, false, "Phone number is not verified");
    }

    // Fix B3: reject known accounts during the lock window before spending bcrypt CPU.
    if (isLocked(user._id)) {
      return sendRes(res, 429, false, "Too many failed login attempts. Try again later.");
    }

    // [DEPRECATED B3] Original password comparison had no per-account failure lockout.
    /* const isPasswordValid = await validatePassword(password, user.password); if (!isPasswordValid) return sendRes(res, 400, false, "Invalid password"); */
    // Fix B3: record failures and reset the in-memory lockout state after a successful password check.
    const isPasswordValid = await validatePassword(password, user.password);
    if (!isPasswordValid) {
      recordFailure(user._id);
      return sendRes(res, 400, false, "Invalid password");
    }
    resetLoginFailures(user._id);

    const accessToken = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "grant_access",
      authVersion: user.authVersion || 0,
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
    const { phone: submittedPhone } = req.body || {};

    if (!submittedPhone || !isValidPhoneNumber(submittedPhone)) {
      return sendRes(res, 400, false, "Valid phone number is required");
    }

    const phone = submittedPhone.replace(/[\s-]/g, "");

    // [DEPRECATED C1] Previous phone lookup omitted the hidden password field and could not enforce password-first login.
    /* const user = await User.findOne({ phone }); */
    // Fix C1: password is select:false, so load it explicitly before deciding whether OTP login is allowed.
    const user = await User.findOne({ phone }).select("+password");

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    if (user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }

    if (!user.isPhoneVerified) {
      return sendRes(res, 403, false, "Phone number is not verified");
    }

    // Fix C1: log a masked identifier and gate password-bearing accounts onto password login.
    const allowPasswordlessOtp = process.env.ALLOW_PASSWORDLESS_OTP_LOGIN === "true";
    console.log({ phone: maskPhoneForAuthLog(phone), hasPassword: !!user.password, branch: "C1" });
    if (user.password) {
      return sendRes(res, 400, false, "USE_PASSWORD_LOGIN", null);
    }
    // Fix C1: keep passwordless OTP opt-in so the default authentication gate is on.
    if (!allowPasswordlessOtp) {
      return sendRes(res, 403, false, "PASSWORDLESS_OTP_LOGIN_DISABLED", null);
    }

    // [DEPRECATED C1/A1] Original unconditional OTP path generated and stored plaintext without checking account credentials.
    /*
    const { code, expiresAt } = generateOtp();
    user.otp = {
      code,
      expiresAt,
      attempts: 0,
    };
    */
    // Fix A7: keep the existing default ten-minute OTP call; A1 changes only how the code is stored.
    const { code, expiresAt } = generateOtp();
    user.otp = { codeHash: hashOtp(code), expiresAt, attempts: 0 };

    await user.save();
    // Former queue-only Vercel delivery retained for persistent-server rollback:
    // await enqueueOutboxEvent("otp.send", { phone, otp: code });
    await enqueueOtpDelivery(phone, code);

    // [DEPRECATED C2] Legacy shared phone_verification purpose remains accepted for already-issued sessions.
    /* const token = generateToken({ id: user._id.toString(), role: "user", purpose: "phone_verification", authVersion: user.authVersion || 0 }); */
    // Fix C2: bind new login OTP sessions to the login-verification purpose.
    const token = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "login_phone_verification",
      authVersion: user.authVersion || 0,
    });

    setAuthCookie(res, token);

    // await sendSms(phone, code);

    logger.info(
      { userId: user._id.toString() },
      "Sign in OTP generated"
    );

    return sendRes(res, 200, true, "OTP request queued for delivery.");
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

    // [DEPRECATED C2] Old login OTP cookies used a purpose shared with password recovery.
    /* if (!id || purpose !== "phone_verification") return sendRes(res, 401, false, "Invalid verification session"); */
    // Fix C2: accept the new login scope and legacy tokens during backward-compatible rollout.
    if (!id || !["login_phone_verification", "phone_verification"].includes(purpose)) {
      return sendRes(res, 401, false, "Invalid verification session");
    }

    // Fix A1: verification needs hidden codeHash and legacy code while retaining status/version checks.
    const user = await User.findById(id).select("otp status authVersion +otp.codeHash +otp.code +otp.expiresAt");

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    if (user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }

    // [DEPRECATED A1] Legacy OTP existence check assumes every code is plaintext.
    /* if (!user.otp?.code || !user.otp?.expiresAt) return sendRes(res, 400, false, "OTP not found or expired"); */
    // Fix A1: verify new OTP digests first and keep a fallback for legacy user rows.
    if ((!user.otp?.codeHash && !user.otp?.code) || !user.otp?.expiresAt) {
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

    // [DEPRECATED A1] Duplicate clear/save is unnecessary; the existing clear above already consumes this OTP.
    /* user.otp = undefined; await user.save(); */

    const accessToken = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "grant_access",
      authVersion: user.authVersion || 0,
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
    const { phone: submittedPhone } = req.body || {};

    if (!submittedPhone || !isValidPhoneNumber(submittedPhone)) {
      return sendRes(res, 400, false, "Valid phone number is required");
    }

    const phone = submittedPhone.replace(/[\s-]/g, "");

    const user = await User.findOne({ phone });

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    if (user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }

    // [DEPRECATED A1] Old recovery path stored OTP plaintext in users.otp.code.
    /*
    const { code, expiresAt } = generateOtp();
    user.otp = {
      code,
      expiresAt,
      attempts: 0,
    };
    */
    // Fix A7: keep the existing default ten-minute OTP call; A1 changes only how the code is stored.
    const { code, expiresAt } = generateOtp();
    user.otp = { codeHash: hashOtp(code), expiresAt, attempts: 0 };

    await user.save();
    // Former queue-only Vercel delivery retained for persistent-server rollback:
    // await enqueueOutboxEvent("otp.send", { phone, otp: code });
    await enqueueOtpDelivery(phone, code);

    // [DEPRECATED C2] Existing forgot-password OTP sessions used the shared phone_verification purpose.
    /* const token = generateToken({ id: user._id.toString(), role: "user", purpose: "phone_verification", authVersion: user.authVersion || 0 }); */
    // Fix C2: issue a distinct purpose for password-recovery OTP verification.
    const token = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "forgot_phone_verification",
      authVersion: user.authVersion || 0,
    })

    setAuthCookie(res, token);

    // await sendSms(phone, code);

    logger.info(
      { userId: user._id.toString() },
      "Forgot password OTP generated"
    );

    return sendRes(res, 200, true, "OTP request queued for delivery.");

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

    // [DEPRECATED C2] Old forgot-password OTP cookies used the same purpose as login OTP.
    /* if (!id || purpose !== "phone_verification") return sendRes(res, 401, false, "Invalid verification session"); */
    // Fix C2: accept recovery-scoped tokens plus legacy tokens while clients migrate.
    if (!id || !["forgot_phone_verification", "phone_verification"].includes(purpose)) {
      return sendRes(res, 401, false, "Invalid verification session");
    }

    // Fix A1: explicitly load hashed OTP and legacy plaintext fields during the migration window.
    const user = await User.findById(id).select("otp status authVersion +otp.codeHash +otp.code +otp.expiresAt");

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    if (user.status !== "active") {
      return sendRes(res, 403, false, "User account is not active");
    }

    // [DEPRECATED A1] Legacy OTP existence check assumes every code is plaintext.
    /* if (!user.otp?.code || !user.otp?.expiresAt) return sendRes(res, 400, false, "OTP not found or expired"); */
    // Fix A1: verify new OTP digests first and keep a fallback for legacy user rows.
    if ((!user.otp?.codeHash && !user.otp?.code) || !user.otp?.expiresAt) {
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

    // Fix C3: consume the recovery OTP before issuing the short-purpose password-reset session.
    user.otp = undefined;
    await user.save();

    const accessToken = generateToken({
      id: user._id.toString(),
      role: "user",
      purpose: "grant_access_password",
      authVersion: user.authVersion || 0,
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

    // [DEPRECATED D4] Reset previously loaded only password and left other sessions valid.
    /* const user = await User.findById(id).select("password"); */
    // Fix D4: load hidden credential/session fields before revoking sessions on password reset.
    const user = await User.findById(id).select("+password +refreshToken authVersion");

    if (!user) {
      return sendRes(res, 404, false, "User not found");
    }

    // Fix D4: password reset invalidates all prior JWT versions and clears legacy refresh-token state.
    user.authVersion = (user.authVersion || 0) + 1;
    user.refreshToken = undefined;
    user.refreshTokenHash = undefined;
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

    // Fix E1: use one timestamp for the retention tombstone and user soft-delete metadata.
    const deletionTime = new Date();
    // Fix E1: persist phone ownership in the retention registry before releasing the User unique-index value.
    if (user.phone) {
      const phone = String(user.phone).replace(/[\s-]/g, "");
      await DeletedPhone.updateOne(
        { phone },
        { $set: { phone, deletedAt: deletionTime, originalUserId: user._id } },
        { upsert: true, runValidators: true, setDefaultsOnInsert: true },
      );
    }

    // [DEPRECATED E1] Keeping the phone on a soft-deleted User kept it reserved by the sparse unique index.
    /* user.phone = user.phone; */
    // Fix E1: unset rather than store null, because explicit null values can still occupy a sparse unique index key.
    user.phone = undefined;
    user.status = "deleted";
    user.deletedAt = deletionTime;
    user.authVersion = (user.authVersion || 0) + 1;
    user.otp = undefined;
    user.refreshToken = undefined;
    user.socketId = null;
    await user.save();

    // Terminate current sockets in addition to rejecting future session checks.
    req.app.get("io")?.in(id.toString()).disconnectSockets(true);
    removeAuthCookie(res);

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
