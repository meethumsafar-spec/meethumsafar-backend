import sendRes from "../utils/sendRes.js";
import { verifyToken } from "../utils/jwt.js";
import { removeAuthCookie } from "../utils/cookie.js";

// Fix C2: scope OTP verification middleware to the purpose minted by the initiating route.
export const requirePurpose = (...allowedPurposes) => (req, res, next) => {
  const token = req.cookies?.accessToken;
  if (!token) return sendRes(res, 401, false, "Unauthorized");

  const payload = verifyToken(token);
  if (!payload || !allowedPurposes.includes(payload.purpose)) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Invalid verification purpose");
  }

  req.user = payload;
  return next();
};

// Fix C2: preserve a default export for callers that prefer middleware factory defaults.
export default requirePurpose;
