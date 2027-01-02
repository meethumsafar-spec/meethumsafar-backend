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

  // General business APIs accept only a completed sign-in session.
  if (payload?.purpose !== "grant_access") {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Invalid token");
  }
  
  const user = await User.findById(payload.id).select("status authVersion isPhoneVerified").lean();

  if (!user) {
    return sendRes(res, 401, false, "User not found");
  }

  // Disabled accounts must lose API access immediately, even while an older
  // signed token is still within its expiry window.
  if (user.status !== "active") {
    removeAuthCookie(res);
    return sendRes(res, 403, false, "User account is not active");
  }

  if (!user.isPhoneVerified) {
    removeAuthCookie(res);
    return sendRes(res, 403, false, "Phone verification required");
  }

  // Older JWTs omit authVersion and are treated as version 0 for compatibility.
  if ((payload.authVersion || 0) !== (user.authVersion || 0)) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Session has been revoked");
  }

  req.user = payload;

  next();
};

export default  authenticate;
