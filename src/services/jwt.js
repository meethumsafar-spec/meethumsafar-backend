import crypto from "crypto";
import User from "../models/User.js";

// Fix F1: issue a random opaque refresh token and persist only its SHA-256 digest; this helper is dormant until a route opts in.
export const issueRefreshToken = async (user) => {
  if (!user?._id || typeof user.save !== "function") throw new Error("A saved User document is required");
  const token = crypto.randomBytes(48).toString("base64url");
  user.refreshTokenHash = crypto.createHash("sha256").update(token).digest("hex");
  await user.save();
  return token;
};

// Fix F1: verify an opaque refresh token by looking up its digest on active users; no existing controller calls this helper.
export const verifyRefreshToken = async (token) => {
  if (typeof token !== "string" || token.length < 32) return false;
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  return Boolean(await User.exists({ refreshTokenHash: tokenHash, status: "active" }));
};
