import jwt from "jsonwebtoken";
import env from "../config/env.js";
import crypto from "crypto";

const JWT_SECRET = env.JWT_SECRET;
const JWT_EXPIRES_IN = "30d";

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