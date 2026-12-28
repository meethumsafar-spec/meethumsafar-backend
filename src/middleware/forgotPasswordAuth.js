import sendRes from "../utils/sendRes.js";
import { verifyToken } from "../utils/jwt.js";
import User from "../models/User.js";
import { removeAuthCookie } from "../utils/cookie.js";
import BlockedToken from "../models/BlockedToken.js";

export const authenticate = async (req, res, next) => {
  const token = req.cookies.accessToken;

  if (!token) {
    return sendRes(res, 401, false, "Unauthorized");
  }

  const payload = verifyToken(token);

  if (!payload) {
    return sendRes(res, 401, false, "Invalid token");
  }
  if (payload.tokenId && await BlockedToken.exists({ jti: payload.tokenId })) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Session has been revoked");
  }

  // [DEPRECATED C2] Old shared-purpose allow-list did not understand route-specific login/recovery OTP tokens.
  /* if(payload.purpose !== "grant_access_password" && payload.purpose !== "phone_verification") return sendRes(res, 401, false, "Invalid token"); */
  // Fix C2: accept distinct OTP purposes here; requirePurpose enforces the exact scope at each verification route.
  if (![
    "grant_access_password",
    "phone_verification",
    "login_phone_verification",
    "forgot_phone_verification",
  ].includes(payload.purpose)) {
    return sendRes(res, 401, false, "Invalid token");
  }
  
  const user = await User.findById(payload.id).select("status authVersion").lean();

  if (!user || user.status !== "active") {
    removeAuthCookie(res);
    return sendRes(res, 403, false, "User account is not active");
  }

  if ((payload.authVersion || 0) !== (user.authVersion || 0)) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Session has been revoked");
  }

  req.user = payload;

  next();
};

export default  authenticate;
