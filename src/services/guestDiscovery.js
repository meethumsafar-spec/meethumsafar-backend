import { createHash, randomBytes } from "crypto";
import GuestDiscoverySession from "../models/GuestDiscoverySession.js";
import env from "../config/env.js";

// Former 15-profile session limit retained for rollback/reference.
// export const GUEST_PROFILE_LIMIT = 15;
export const GUEST_PROFILE_LIMIT = 50;
export const GUEST_SESSION_COOKIE = "guestDiscovery";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: env.NODE_ENV === "production" ? "none" : "lax",
  maxAge: SESSION_TTL_MS,
  path: "/",
};

const hashToken = (token) => createHash("sha256").update(token).digest("hex");

export const getOrCreateGuestSession = async (req, res) => {
  const token = req.cookies?.[GUEST_SESSION_COOKIE];
  if (token) {
    const existing = await GuestDiscoverySession.findOne({ tokenHash: hashToken(token), expiresAt: { $gt: new Date() } });
    if (existing) return existing;
  }

  const newToken = randomBytes(32).toString("base64url");
  const session = await GuestDiscoverySession.create({
    tokenHash: hashToken(newToken),
    seenProfileIds: [],
    presentedProfileIds: [],
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });
  res.cookie(GUEST_SESSION_COOKIE, newToken, COOKIE_OPTIONS);
  return session;
};

export const setGuestSessionCookie = (res, token) => res.cookie(GUEST_SESSION_COOKIE, token, COOKIE_OPTIONS);

export const getGuestRemaining = (session) => Math.max(0, GUEST_PROFILE_LIMIT - (session.seenProfileIds?.length || 0));
