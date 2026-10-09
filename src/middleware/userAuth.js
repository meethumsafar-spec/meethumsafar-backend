import sendRes from "../utils/sendRes.js";
import { verifyToken } from "../utils/jwt.js";
import User from "../models/User.js";
import { removeAuthCookie } from "../utils/cookie.js";

const excludedPurpose = [
  "grant_access_password",
  "phone_verification",
];

export const authenticate = async (req, res, next) => {
  const token = req.cookies.accessToken;

  if (!token) {
    return sendRes(res, 401, false, "Unauthorized");
  }

  const payload = verifyToken(token);

  if (!payload) {
    return sendRes(res, 401, false, "Invalid token");
  }

  if(payload?.purpose && excludedPurpose.includes(payload.purpose)) {
    removeAuthCookie(res);
    return sendRes(res, 401, false, "Invalid token");
  }
  
  const user = await User.findById(payload.id).lean();

  if (!user) {
    return sendRes(res, 401, false, "User not found");
  }

  req.user = payload;

  next();
};

export default  authenticate;