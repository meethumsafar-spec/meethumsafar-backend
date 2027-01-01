import sendRes from "../utils/sendRes.js";
import { verifyToken } from "../utils/jwt.js";
import User from "../models/User.js";
import { removeAuthCookie } from "../utils/cookie.js";
import BlockedToken from "../models/BlockedToken.js";

// Profile onboarding accepts only a verified onboarding token or a completed
// sign-in session; unverified account_verification tokens are rejected.
export default async function profileAuth(req, res, next) {
  const token = req.cookies?.accessToken;
  if (!token) return sendRes(res, 401, false, "Unauthorized");

  const payload = verifyToken(token);
  if (!payload || !["grant_access", "onboarding"].includes(payload.purpose)) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Invalid token");
  }
  if (payload.tokenId && await BlockedToken.exists({ jti: payload.tokenId })) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Session has been revoked");
  }

  const user = await User.findById(payload.id).select("status authVersion isPhoneVerified").lean();
  if (!user || user.status !== "active") {
    removeAuthCookie(res);
    return sendRes(res, 403, false, "User account is not active");
  }
  if (!user.isPhoneVerified) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Phone verification required");
  }
  if ((payload.authVersion || 0) !== (user.authVersion || 0)) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Session has been revoked");
  }

  req.user = payload;
  return next();
}

// [DEPRECATED A5, opt-in only] Existing profile routes intentionally retain their current stage-agnostic behavior until callers opt in.
// Fix A5: expose optional per-route stage checks behind STAGE_ENFORCE without attaching them to current routes.
export const requireStage = (...allowedStages) => async (req, res, next) => {
  if (process.env.STAGE_ENFORCE !== "true") return next();
  // Fix A5: keep optional stage-query failures inside Express's standard error response flow.
  try {
    const userId = req.user?.id;
    if (!userId) return sendRes(res, 401, false, "Authentication required");
    const user = await User.findById(userId).select("profileStage").lean();
    if (!user) return sendRes(res, 404, false, "User not found");
    if (!allowedStages.includes(user.profileStage)) {
      return sendRes(res, 403, false, "Profile stage does not allow this operation");
    }
    return next();
  } catch (error) {
    return sendRes(res, 500, false, "Unable to verify profile stage");
  }
};
