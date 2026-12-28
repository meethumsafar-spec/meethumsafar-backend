import sendRes from "../utils/sendRes.js";
import { verifyToken } from "../utils/jwt.js";
import User from "../models/User.js";
import { removeAuthCookie } from "../utils/cookie.js";
import BlockedToken from "../models/BlockedToken.js";

// This purpose-bound guard keeps registration OTP operations available without
// allowing a registration token to call ordinary business APIs.
export default async function registrationAuth(req, res, next) {
  const token = req.cookies?.accessToken;
  if (!token) return sendRes(res, 401, false, "Unauthorized");

  const payload = verifyToken(token);
  if (!payload || payload.purpose !== "account_verification") {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Invalid registration session");
  }
  if (payload.tokenId && await BlockedToken.exists({ jti: payload.tokenId })) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Registration session has been revoked");
  }

  const user = await User.findById(payload.id).select("status authVersion").lean();
  // Deleted accounts may enter this narrowly scoped flow only to prove phone
  // ownership and reactivate. Blocked accounts must never use registration OTP.
  if (!user || !["active", "deleted"].includes(user.status)) {
    removeAuthCookie(res);
    return sendRes(res, 403, false, "User account is not active");
  }
  if ((payload.authVersion || 0) !== (user.authVersion || 0)) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Registration session has been revoked");
  }

  req.user = payload;
  return next();
}
