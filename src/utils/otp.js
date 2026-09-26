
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
  if (!otp?.code || !otp?.expiresAt) {
    return false;
  }

  if (new Date() > new Date(otp.expiresAt)) {
    return false;
  }

  return otp.code === enteredCode;
};