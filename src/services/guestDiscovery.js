import { createHash, randomBytes } from "crypto";
import mongoose from "mongoose";
import GuestDiscoverySession from "../models/GuestDiscoverySession.js";
import env from "../config/env.js";

export const GUEST_PROFILE_LIMIT = 15;
export const GUEST_SESSION_COOKIE = "guestDiscovery";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DAILY_COOKIE_RESET_LIMIT = Number.parseInt(process.env.GUEST_DAILY_COOKIE_CAP || "50", 10) || 50;
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: env.NODE_ENV === "production" ? "none" : "lax",
  maxAge: SESSION_TTL_MS,
  path: "/",
};

const guestIpQuotaSchema = new mongoose.Schema({
  ipDayKey: { type: String, required: true, unique: true },
  count: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
});

const GuestIpQuota = mongoose.models.GuestIpQuota
  || mongoose.model("GuestIpQuota", guestIpQuotaSchema);

const hashToken = (token) => createHash("sha256").update(token).digest("hex");

const getClientIp = (req) => {
  const forwarded = req.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "unknown";
};

const enforceDailyCookieResetCap = async (req) => {
  const ip = getClientIp(req);
  const day = new Date().toISOString().slice(0, 10);
  const ipDayKey = `${ip}:${day}`;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

  const quota = await GuestIpQuota.findOneAndUpdate(
    { ipDayKey },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
  );

  if (quota.count > DAILY_COOKIE_RESET_LIMIT) {
    const err = new Error("Too many guest sessions created from this IP today. Please sign in or try again tomorrow.");
    err.statusCode = 429;
    throw err;
  }
};

export const getOrCreateGuestSession = async (req, res) => {
  const token = req.cookies?.[GUEST_SESSION_COOKIE];
  if (token) {
    const existing = await GuestDiscoverySession.findOne({ tokenHash: hashToken(token), expiresAt: { $gt: new Date() } });
    if (existing) return existing;
  }

  await enforceDailyCookieResetCap(req);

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
