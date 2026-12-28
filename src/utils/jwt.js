import jwt from "jsonwebtoken";
import env from "../config/env.js";
import crypto from "crypto";

const JWT_SECRET = env.JWT_SECRET;
const JWT_EXPIRES_IN = "30d";

// Fix C2: publish route-specific OTP purpose strings while retaining legacy phone_verification compatibility.
export const TOKEN_PURPOSES = Object.freeze({
  LOGIN_PHONE_VERIFICATION: "login_phone_verification",
  FORGOT_PHONE_VERIFICATION: "forgot_phone_verification",
  LEGACY_PHONE_VERIFICATION: "phone_verification",
});

if (!JWT_SECRET) {
  throw new Error("JWT_SECRET is not configured");
}

export const generateToken = (payload) => {
  payload.tokenId = crypto.randomUUID();
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: JWT_EXPIRES_IN,
  });
};

export const verifyToken = (token) => {
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (error) {
    return null;
  }
};
