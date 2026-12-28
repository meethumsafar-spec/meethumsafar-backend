// Fix A1: use Node's built-in crypto for OTP digesting and constant-time comparison.
import crypto from "crypto";

/**
 * Generate a 6-digit OTP
 * @param {number} expiresInMinutes
 * @returns {{ code: string, expiresAt: Date }}
 */
export const generateOtp = (expiresInMinutes = 10) => {
  const code = Math.floor(100000 + Math.random() * 900000).toString();

  const expiresAt = new Date(
    Date.now() + expiresInMinutes * 60 * 1000
  );

  return {
    code,
    expiresAt,
  };
};

/**
 * Verify OTP
 * @param {{ code: string, expiresAt: Date }} otp
 * @param {string} enteredCode
 * @returns {boolean}
 */
export const verifyOtp = (otp, enteredCode) => {
  // [DEPRECATED A1] The old guard required plaintext and rejected digest-only OTP rows.
  /* if (!otp?.code || !otp?.expiresAt) return false; */
  // Fix A1: accept new digest-only records while retaining plaintext fallback for legacy rows.
  if ((!otp?.codeHash && !otp?.code) || !otp?.expiresAt) {
    return false;
  }

  if (new Date() > new Date(otp.expiresAt)) {
    return false;
  }

  // Fix A1: prefer the digest for new rows; plaintext comparison remains only for legacy OTP rows.
  if (otp.codeHash) {
    const expected = Buffer.from(otp.codeHash, "hex");
    const actual = Buffer.from(hashOtp(enteredCode), "hex");
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }

  // [DEPRECATED A1] Plaintext-only comparison is retained for rows created before codeHash rollout.
  return otp.code === enteredCode;
};
// [DEPRECATED A1] Original late crypto import moved to the module header; import retained here as a comment for rollback history.
// import crypto from "crypto";

// Fix A7: expose the current flow-specific TTLs without changing existing callers.
export const REGISTRATION_OTP_MINUTES = 3;
// Fix A7: login OTP currently retains the existing 10-minute lifetime.
export const LOGIN_OTP_MINUTES = 10;
// Fix A7: forgot-password OTP currently retains the existing 10-minute lifetime.
export const FORGOT_OTP_MINUTES = 10;

// Fix A1: hash OTPs with a dedicated pepper when configured, falling back to required JWT_SECRET for backward-compatible startup.
export const hashOtp = (code) => {
  const pepper = process.env.OTP_PEPPER || process.env.JWT_SECRET;
  if (!pepper) throw new Error("OTP_PEPPER or JWT_SECRET must be configured");
  return crypto.createHash("sha256").update(`${code}${pepper}`).digest("hex");
};
